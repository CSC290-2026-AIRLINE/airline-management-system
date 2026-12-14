import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { Prisma } from '@backend/db/generated/prisma/client'
import { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import { loadBaseContext } from '@backend/modules/crew-rostering/base-context'
import { writeRosteringAudit } from '@backend/modules/crew-rostering/rostering-audit'
import { RosteringErrorCode, rosteringError } from '@backend/modules/crew-rostering/rostering-error'
import { buildChains } from './chain-builder'
import { isRestBetween, localDay, shortName } from '@backend/modules/crew-rostering/crew-format'
import { lockDraftRun } from '@backend/modules/crew-rostering/run-lock'
import { CrewNotifier, type CrewNotice } from '@backend/modules/crew-rostering/crew-notify/crew-notifier'

/**
 * Feature 8 · Step 2 — build pairings.
 *
 * Owns `pairing`, `pairing_leg` and the handover into `roster_run` / `roster_run_pairing`.
 * It reads `flight` for the schedule and `crew_setting` / `country_legality_rule` for the
 * limits, but writes nothing outside the pairing and run tables.
 *
 * Decisions taken from the F8 migration (`20261024120000_feature8_crew_rostering`):
 *
 *  · **Leg order, duty days and validity are derived, never stored.** They come from
 *    the flights' current `dep_at` / `arr_at`, so a feature 2 delay changes them.
 *  · **A pairing is stored only when it is committed.** Generate proposes pairings without
 *    writing anything, and Commit stores the ones Ops chose and links them to the run. Deleting
 *    a stored pairing is a hard delete (its legs cascade). In a draft run it is first taken out
 *    of the run (rule breaks, assignments, run link); in a published run the answer is
 *    `PAIRING_IN_USE`.
 *  · **Only valid pairings join a run**, and only when every leg is inside the run's dates.
 *    A pairing in a run is locked: its legs cannot be edited, because nothing re-judges it once it is in
 *    (publish does not check the pairing rules). To change one, delete it and build it again.
 */

export type PairingErrorCode =
  | 'PAIRING_EMPTY'
  | 'SEQUENCE_BROKEN'
  | 'PAIRING_NOT_CLOSED'
  | 'FLIGHTS_PER_DAY_EXCEEDED'
  | 'DUTY_DAY_EXCEEDED'
  | 'PAIRING_TOO_LONG'
  | 'MIXED_AIRCRAFT'

export type CheckStatus = 'passed' | 'failed'

export interface BuildParams {
  /** `YYYY-MM-DD`, compared with `flight.service_date`. */
  dateFrom: string
  /** `YYYY-MM-DD`, inclusive. */
  dateTo: string
  /** IATA base the pairings must start and end at. */
  base: string
}

/** The limits a pairing is checked against, after any stricter destination rule is applied. */
export interface PairingLimitsRow {
  maxFlightsPerDuty: number
  maxDutyHours: number
  maxPairingDays: number
  minRestHours: number
  /** A duty starts this many minutes before its first departure. */
  reportMinutes: number
  /** A duty ends this many minutes after its last arrival. */
  releaseMinutes: number
}

export interface ScheduledFlightRow {
  id: string
  flightNumber: string
  origin: string
  destination: string
  /** ISO-8601 UTC instant, the flight's current departure time. */
  departureAt: string
  /** ISO-8601 UTC instant, the flight's current arrival time. */
  arrivalAt: string
  /** Feature 9's `aircraft_type.model`, which crew fleets are held against. */
  aircraftType: string
  /** `paired` when the flight is already a leg of a pairing (a flight is in one pairing at most). */
  status: 'available' | 'paired'
  pairingId: string | null
}

export interface FlightLegRow {
  flightId: string
  flightNumber: string
  origin: string
  destination: string
  departureAt: string
  arrivalAt: string
  /** Feature 9's `aircraft_type.model`. */
  aircraftType: string
  /** `pairing_leg.added_by = 'ops'`. */
  addedManually: boolean
}

export interface LegalityCheckRow {
  code: PairingErrorCode
  status: CheckStatus
  /** Human explanation of a failure. Absent when the check passed. */
  detail?: string
}

export interface PairingEvaluationRow {
  status: CheckStatus
  checks: LegalityCheckRow[]
}

export interface RosterRunRow {
  id: string
  base: string
  dateFrom: string
  dateTo: string
  status: 'draft' | 'published'
}

export interface PairingRow {
  id: string
  /** What Ops sees, such as `P-101`. */
  code: string
  base: string
  legs: FlightLegRow[]
  rosterRunId: string | null
  rosterRunStatus: 'draft' | 'published' | null
  /** In a published run, so it can no longer be edited or deleted here. */
  published: boolean
  limits: PairingLimitsRow
}

export interface PairingListResult {
  pairings: PairingRow[]
  /** Every flight in the window, for the Add leg picker. */
  flights: ScheduledFlightRow[]
  /** The run for exactly this base and window, if one exists yet. */
  rosterRun: RosterRunRow | null
  /** Pairings of this window already committed to a run, whatever that run's own dates are. */
  committed: CommittedPairingRow[]
}

export interface SaveLegInput {
  flightId: string
  addedManually: boolean
}

export interface SaveLegsResult {
  pairing: PairingRow
  /**
   * Always false: an edited pairing stays in its draft roster run (only the legs removed lose their crew and breaks).
   * Kept so the page's types keep working.
   */
  withdrawnFromRun: boolean
}

export interface FlightImpactRow {
  flightId: string
  flightNumber: string
  /** The pairings that use the flight; a flight is in one pairing at most, so there is none or one. */
  pairings: {
    id: string
    code: string
    rosterRunId: string | null
    rosterRunStatus: 'draft' | 'published' | null
    /** Everyone crewed on the pairing, once each. */
    crew: { id: string; name: string; role: string }[]
  }[]
  pairingCount: number
  crewCount: number
}

export interface DeletePairingResult {
  id: string
  code: string
  releasedFlightIds: string[]
  releasedFlightNumbers: string[]
}

/**
 * What happened to a pairing when Feature 2 cancelled one of its flights:
 *  · `leg-removed`: the flights left still make a legal pairing, so it keeps its crew without the cancelled leg;
 *  · `pairing-removed`: what is left cannot return to base (or breaks another pairing rule), so the pairing is taken out of
 *    its roster run and its other flights go back to Build pairings, unpaired;
 *  · `kept-flown`: what is left is not a legal pairing, but a leg has already flown, so the crew's work stays on record and
 *    the pairing keeps its other legs. Ops arranges the crew's way home.
 */
export type CancelledLegResult = 'leg-removed' | 'pairing-removed' | 'kept-flown'

export interface CancelledLegOutcome {
  pairingCode: string
  rosterRunId: string | null
  result: CancelledLegResult
  cancelledFlightNumbers: string[]
  /** The pairing's other flights, unpaired again; only for `pairing-removed`. */
  releasedFlightNumbers: string[]
}

/** A pairing in the window that was committed earlier, so Generate does not offer its flights again. */
export interface CommittedPairingRow {
  code: string
  rosterRunId: string
  runDateFrom: string
  runDateTo: string
  runStatus: 'draft' | 'published'
}

/**
 * What Generate answers. The pairings are a proposal: nothing about them is stored yet. Their ids
 * and codes are provisional (the code is the one the database will hand out next), and they only
 * become rows when Ops commit them.
 */
export interface GenerateResult extends PairingListResult {
  committed: CommittedPairingRow[]
}

/** One pairing Ops are committing, as the page holds it. `ref` is the code the proposal showed. */
export interface CommitDraft {
  ref: string
  legs: SaveLegInput[]
}

export interface CommitResult {
  rosterRun: RosterRunRow
  /** The pairings this call stored and put in the run, with the code each one was given. */
  committed: { ref: string; code: string }[]
  /** Refs of drafts that failed a legality check, and so were not stored. */
  skippedInvalid: string[]
  /** Refs of valid drafts with a leg outside the run's dates. */
  skippedOutsideWindow: string[]
  /** Refs of drafts with a flight that is already in another pairing. */
  skippedTaken: string[]
}

/** Minimum time between two legs the generator chains together. */
const MIN_CONNECTION_MINUTES = 60

/** Flights that will not be flown, or already have been, are never offered or paired. */
const UNPAIRABLE_FLIGHT_STATUSES = ['cancelled', 'departed', 'arrived']

/** Flights the crew already flew (or are flying): their work stays on the roster whatever happens to the rest of the pairing. */
const FLOWN_FLIGHT_STATUSES = ['departed', 'arrived']

/** Fallbacks for a missing `crew_setting` row; the migration seeds the same values. */
const DEFAULT_LIMITS: PairingLimitsRow = {
  maxFlightsPerDuty: 4,
  maxDutyHours: 13,
  maxPairingDays: 3,
  minRestHours: 10,
  reportMinutes: 60,
  releaseMinutes: 0,
}

const FLIGHT_SELECT = {
  id: true,
  flight_number: true,
  dep_at: true,
  arr_at: true,
  route: { select: { origin: true, destination: true } },
  aircraft: { select: { aircraft_type: { select: { model: true } } } },
} satisfies Prisma.flightSelect

const PAIRING_SELECT = {
  id: true,
  code: true,
  base_airport: true,
  pairing_leg: { select: { id: true, added_by: true, flight: { select: { ...FLIGHT_SELECT, service_date: true } } } },
  roster_run_pairing: { select: { roster_run: { select: { id: true, status: true, date_from: true, date_to: true } } } },
} satisfies Prisma.pairingSelect

type FlightDbRow = Prisma.flightGetPayload<{ select: typeof FLIGHT_SELECT }>
type PairingDbRow = Prisma.pairingGetPayload<{ select: typeof PAIRING_SELECT }>

/** Settings, stricter country rules and airport facts, loaded once per request. */
interface LimitsContext {
  defaults: PairingLimitsRow
  countryRules: Map<string, { minRestHours: number; maxDutyHours: number }>
  airportCountry: Map<string, string>
  /** Duty days are cut at local midnight in the base's timezone. */
  timeZone: string
}

/** The pairings that sit in a run, with that run's own dates and status (which may differ from the window asked for). */
function committedOf(
  rows: readonly {
    code: string
    roster_run_pairing: { roster_run: { id: string; status: string; date_from: Date; date_to: Date } } | null
  }[],
): CommittedPairingRow[] {
  return rows.flatMap((row) => {
    const run = row.roster_run_pairing?.roster_run
    if (!run) return []
    return [
      {
        code: row.code,
        rosterRunId: run.id,
        runDateFrom: run.date_from.toISOString().slice(0, 10),
        runDateTo: run.date_to.toISOString().slice(0, 10),
        runStatus: run.status === 'published' ? ('published' as const) : ('draft' as const),
      },
    ]
  })
}

@Injectable()
export class BuildPairingService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    /** Emails the crew of a published roster when a cancelled flight takes them off work (Feature 13); absent in unit tests. */
    @Optional() private readonly crewNotifier?: CrewNotifier,
  ) {}

  /** Bases pairings can be built at. Every active airport. */
  async listBases(): Promise<{ code: string; name: string }[]> {
    const rows = await this.db.airport.findMany({
      where: { is_active: true },
      select: { iata_code: true, name: true },
      orderBy: { iata_code: 'asc' },
    })
    return rows.map((row) => ({ code: row.iata_code, name: row.name }))
  }

  /** Pairings at the base with a leg in the window, every flight in the window, and the window's run. */
  async listPairings(params: BuildParams): Promise<PairingListResult> {
    const context = await this.loadContext(params.base)
    const window = this.serviceDates(params)

    const [rows, flights, rosterRun] = await Promise.all([
      this.db.pairing.findMany({
        where: { base_airport: params.base, pairing_leg: { some: { flight: { service_date: window } } } },
        select: PAIRING_SELECT,
        orderBy: { created_at: 'asc' },
      }),
      this.db.flight.findMany({
        where: { service_date: window, status: { notIn: UNPAIRABLE_FLIGHT_STATUSES } },
        select: { ...FLIGHT_SELECT, pairing_leg: { select: { pairing_id: true } } },
        orderBy: { dep_at: 'asc' },
      }),
      this.findRun(params),
    ])

    return {
      pairings: rows.map((row) => this.toPairingRow(row, context)),
      flights: flights.map((flight) => ({
        ...this.toFlightFields(flight),
        status: flight.pairing_leg ? 'paired' : 'available',
        pairingId: flight.pairing_leg?.pairing_id ?? null,
      })),
      rosterRun,
      committed: committedOf(rows),
    }
  }

  /**
   * Proposes pairings from the window's unpaired flights. Nothing is stored.
   *
   * `buildChains` looks for as many legal pairings as the free flights allow, judged by the same checks commit runs, and
   * the same input always proposes the same pairings. A flight from base that no legal pairing can use is still offered,
   * as Invalid with the check it fails, so Ops can see what is missing. Pairings committed earlier come back too, with
   * their run, and their flights are not offered again.
   *
   * Drafts stored by an earlier version of this step are removed first, since they would hold
   * flights nobody can see. From here on a pairing exists in the database only once it is committed.
   */
  async generatePairings(params: BuildParams): Promise<GenerateResult> {
    const context = await this.loadContext(params.base)
    const window = this.serviceDates(params)
    await this.discardDrafts(params)

    const [flights, rosterRun, committedRows, nextNumber] = await Promise.all([
      this.db.flight.findMany({
        where: { service_date: window, status: { notIn: UNPAIRABLE_FLIGHT_STATUSES } },
        select: { ...FLIGHT_SELECT, pairing_leg: { select: { pairing_id: true } } },
        // The id breaks ties, so two flights leaving at the same minute come in the same order every time.
        orderBy: [{ dep_at: 'asc' }, { id: 'asc' }],
      }),
      this.findRun(params),
      this.db.pairing.findMany({
        where: {
          base_airport: params.base,
          roster_run_pairing: { isNot: null },
          pairing_leg: { some: { flight: { service_date: window } } },
        },
        select: {
          ...PAIRING_SELECT,
          roster_run_pairing: { select: { roster_run: { select: { id: true, date_from: true, date_to: true, status: true } } } },
        },
        orderBy: { created_at: 'asc' },
      }),
      this.nextPairingNumber(),
    ])

    const free = flights.filter((flight) => flight.pairing_leg === null)
    // The same checks commit runs, so a proposal marked Valid is one commit accepts.
    const judge = (chain: readonly FlightDbRow[]): PairingEvaluationRow => {
      const legs = chain.map((flight): FlightLegRow => ({ ...this.toFlightFields(flight), flightId: flight.id, addedManually: false }))
      return this.evaluate(legs, params.base, this.limitsFor(legs, context), context.timeZone)
    }
    const chains = buildChains(free, {
      base: params.base,
      minConnectionMinutes: MIN_CONNECTION_MINUTES,
      withinSpan: (seed, flight) => this.spanDays(seed.dep_at, flight.arr_at, context.timeZone) <= context.defaults.maxPairingDays,
      isLegal: (chain) => judge(chain).status === 'passed',
      canGrow: (chain) => judge(chain).checks.every((check) => check.status === 'passed' || check.code === 'PAIRING_NOT_CLOSED'),
    })

    // Pairings committed earlier are listed too, first and locked, so Ops can see what is already on its way to Assign crew.
    const pairings: PairingRow[] = committedRows.map((row) => this.toPairingRow(row, context))
    const proposedIn = new Map<string, string>()
    chains.forEach((chain, index) => {
      const code = `P-${nextNumber + index}`
      const id = `draft-${code}`
      const legs = chain.map((flight): FlightLegRow => ({ ...this.toFlightFields(flight), flightId: flight.id, addedManually: false }))
      pairings.push({
        id,
        code,
        base: params.base,
        legs,
        rosterRunId: null,
        rosterRunStatus: null,
        published: false,
        limits: this.limitsFor(legs, context),
      })
      for (const flight of chain) proposedIn.set(flight.id, id)
    })

    return {
      pairings,
      flights: flights.map((flight) => ({
        ...this.toFlightFields(flight),
        status: flight.pairing_leg || proposedIn.has(flight.id) ? 'paired' : 'available',
        pairingId: proposedIn.get(flight.id) ?? flight.pairing_leg?.pairing_id ?? null,
      })),
      rosterRun,
      committed: committedOf(committedRows),
    }
  }

  /** The number the next pairing code will carry (`P-` + the sequence), so a proposal can show the code it will get. */
  private async nextPairingNumber(db: Pick<Prisma.TransactionClient, '$queryRaw'> = this.db): Promise<number> {
    const [sequence] = await db.$queryRaw<{ last_value: bigint; is_called: boolean }[]>`SELECT last_value, is_called FROM pairing_code_seq`
    return Number(sequence.last_value) + (sequence.is_called ? 1 : 0)
  }

  /**
   * Replaces a pairing's legs.
   *
   * Legs are diffed rather than rewritten so the ones that stay keep their row. A pairing
   * in a run, draft or published, is refused, the same as the page locks it: the pairing rules
   * are judged only at commit, so an edit afterwards could slip in a pairing that is not closed
   * at base or runs too long. Flights on two aircraft models are refused, because nobody could
   * be crewed on the result.
   */
  async saveLegs(pairingId: string, legs: SaveLegInput[], actorUserId?: string): Promise<SaveLegsResult> {
    const flightIds = [...new Set(legs.map((leg) => leg.flightId))]
    if (flightIds.length === 0) throw new BadRequestException('A pairing needs at least one flight. Delete the pairing instead.')

    const row = await this.findPairing(pairingId)
    const run = row.roster_run_pairing?.roster_run ?? null
    if (run?.status === 'published') throw this.inUse(row.code)
    if (run) throw this.committed(row.code)

    const flights = await this.db.flight.findMany({
      where: { id: { in: flightIds } },
      select: {
        id: true,
        flight_number: true,
        pairing_leg: { select: { pairing_id: true } },
        aircraft: { select: { aircraft_type: { select: { model: true } } } },
      },
    })
    if (flights.length !== flightIds.length) throw new NotFoundException('One or more flights were not found')
    const taken = flights.find((flight) => flight.pairing_leg !== null && flight.pairing_leg.pairing_id !== pairingId)
    if (taken) throw new ConflictException(`${taken.flight_number} is already in another pairing`)
    const models = [...new Set(flights.map((flight) => flight.aircraft.aircraft_type.model))]
    if (models.length > 1) {
      throw new BadRequestException(`A pairing must use one aircraft type, but these flights use ${models.join(' and ')}.`)
    }

    const keep = new Set(flightIds)
    const current = new Set(row.pairing_leg.map((leg) => leg.flight.id))
    const removedLegIds = row.pairing_leg.filter((leg) => !keep.has(leg.flight.id)).map((leg) => leg.id)
    const manual = new Set(legs.filter((leg) => leg.addedManually).map((leg) => leg.flightId))
    const added = flightIds.filter((flightId) => !current.has(flightId))
    const changed = removedLegIds.length > 0 || added.length > 0

    if (changed) {
      await this.mapUniqueViolation(
        () =>
          this.db.$transaction(async (tx) => {
            if (removedLegIds.length > 0) await tx.pairing_leg.deleteMany({ where: { id: { in: removedLegIds } } })
            if (added.length > 0) {
              await tx.pairing_leg.createMany({
                data: added.map((flightId) => ({
                  pairing_id: pairingId,
                  flight_id: flightId,
                  added_by: manual.has(flightId) ? 'ops' : 'auto',
                })),
              })
            }
            await tx.pairing.update({ where: { id: pairingId }, data: { updated_at: new Date() } })
            const numberOf = new Map(flights.map((flight) => [flight.id, flight.flight_number]))
            const wasLegs = this.sortedLegs(row).map((leg) => leg.flight.flight_number)
            await writeRosteringAudit(
              this.audit,
              actorUserId,
              {
                action: 'update',
                entityType: 'pairing',
                entityId: pairingId,
                summary: `Pairing ${row.code} legs edited${added.length > 0 ? `, added ${added.map((id) => numberOf.get(id)).join(', ')}` : ''}${
                  removedLegIds.length > 0
                    ? `, removed ${row.pairing_leg
                        .filter((leg) => !keep.has(leg.flight.id))
                        .map((leg) => leg.flight.flight_number)
                        .join(', ')}`
                    : ''
                }`,
                before: { flights: wasLegs },
                after: { flights: legs.map((leg) => numberOf.get(leg.flightId)) },
              },
              tx,
            )
          }),
        'One of these flights was added to another pairing at the same time.',
      )
    }

    const context = await this.loadContext(row.base_airport)
    return { pairing: this.toPairingRow(await this.findPairing(pairingId), context), withdrawnFromRun: false }
  }

  /**
   * What a change to this flight touches: the pairings that use it and the crew assigned to them.
   * Feature 2 reads it to re-check rosters after a flight changes.
   */
  async flightImpact(flightId: string): Promise<FlightImpactRow> {
    const flight = await this.db.flight.findUnique({
      where: { id: flightId },
      select: {
        id: true,
        flight_number: true,
        pairing_leg: {
          select: {
            pairing: {
              select: { id: true, code: true, roster_run_pairing: { select: { roster_run: { select: { id: true, status: true } } } } },
            },
          },
        },
      },
    })
    if (!flight) throw new NotFoundException(`Flight ${flightId} was not found`)

    const pairing = flight.pairing_leg?.pairing ?? null
    const assignments = pairing
      ? await this.db.pairing_leg_assignment.findMany({
          where: { pairing_id: pairing.id, unassigned_at: null },
          select: { role: true, crew: { select: { id: true, first_name: true, last_name: true } } },
          orderBy: { created_at: 'asc' },
        })
      : []
    const crew = [
      ...new Map(assignments.map((row) => [row.crew.id, { id: row.crew.id, name: shortName(row.crew), role: row.role }])).values(),
    ]

    const run = pairing?.roster_run_pairing?.roster_run ?? null
    return {
      flightId: flight.id,
      flightNumber: flight.flight_number,
      pairings: pairing
        ? [
            {
              id: pairing.id,
              code: pairing.code,
              rosterRunId: run?.id ?? null,
              rosterRunStatus: run ? (run.status === 'published' ? 'published' : 'draft') : null,
              crew,
            },
          ]
        : [],
      pairingCount: pairing ? 1 : 0,
      crewCount: crew.length,
    }
  }

  /** Hard-deletes a draft pairing; its flights go back to the unpaired list. */
  async deletePairing(pairingId: string, actorUserId?: string): Promise<DeletePairingResult> {
    const row = await this.findPairing(pairingId)
    const run = row.roster_run_pairing?.roster_run ?? null
    if (run?.status === 'published') throw this.inUse(row.code)

    const legs = this.sortedLegs(row)
    await this.db.$transaction(async (tx) => {
      if (run) {
        await lockDraftRun(tx, run.id, `Pairing ${row.code} was published while you were deleting it, so it can no longer be deleted`)
        await this.withdrawFromRun(tx, pairingId)
      }
      await tx.pairing.delete({ where: { id: pairingId } })
      await writeRosteringAudit(
        this.audit,
        actorUserId,
        {
          action: 'delete',
          entityType: 'pairing',
          entityId: pairingId,
          summary: `Pairing ${row.code} deleted${run ? ' from its draft roster run' : ''}; its flights are unpaired again`,
          before: { flights: legs.map((leg) => leg.flight.flight_number), rosterRunId: run?.id ?? null },
        },
        tx,
      )
    })

    return {
      id: row.id,
      code: row.code,
      releasedFlightIds: legs.map((leg) => leg.flight.id),
      releasedFlightNumbers: legs.map((leg) => leg.flight.flight_number),
    }
  }

  /**
   * Takes the flights Feature 2 cancelled off the pairings that hold them: of one flight (the flight-change listener), or of
   * every pairing in a roster run (Fix & publish, before its check, so a cancellation missed while the server was down is
   * caught too).
   *
   * A cancelled flight is no longer work: no crew sit on it, and no rule is judged on it. The pairing is then judged again
   * on the flights left, with the same checks commit runs. If they still make a legal pairing, it keeps its crew. If not
   * (most often the cancelled leg was the way home), the pairing is taken out of its roster run, published or not, and its
   * other flights go back to Build pairings to be paired and crewed again, unless one of them has already flown: that
   * work stays on the roster, and Ops arranges the crew's way home. Each pairing changes in its own transaction under its
   * run's lock, with one audit row by the system.
   */
  async releaseCancelledFlights(where: { flightId: string } | { rosterRunId: string }): Promise<CancelledLegOutcome[]> {
    const legs = await this.db.pairing_leg.findMany({
      where: {
        flight: { status: 'cancelled' },
        ...('flightId' in where
          ? { flight_id: where.flightId }
          : { pairing: { roster_run_pairing: { roster_run_id: where.rosterRunId } } }),
      },
      select: { pairing_id: true },
    })
    const outcomes: CancelledLegOutcome[] = []
    for (const pairingId of [...new Set(legs.map((leg) => leg.pairing_id))]) {
      const outcome = await this.releaseCancelledLegs(pairingId)
      if (outcome) outcomes.push(outcome)
    }
    return outcomes
  }

  private async releaseCancelledLegs(pairingId: string): Promise<CancelledLegOutcome | null> {
    const found = await this.db.pairing.findUnique({ where: { id: pairingId }, select: { base_airport: true } })
    if (!found) return null
    const context = await this.loadContext(found.base_airport)

    const done = await this.db.$transaction(async (tx): Promise<{ outcome: CancelledLegOutcome; notices: CrewNotice[] } | null> => {
      const link = await tx.roster_run_pairing.findUnique({ where: { pairing_id: pairingId }, select: { roster_run_id: true } })
      const [run] = link
        ? await tx.$queryRaw<{ status: string }[]>`SELECT status FROM roster_run WHERE id = ${link.roster_run_id}::uuid FOR UPDATE`
        : []
      const row = await tx.pairing.findUnique({
        where: { id: pairingId },
        select: {
          ...PAIRING_SELECT,
          pairing_leg: { select: { id: true, added_by: true, flight: { select: { ...FLIGHT_SELECT, service_date: true, status: true } } } },
        },
      })
      if (!row) return null
      const sorted = [...row.pairing_leg].sort((a, b) => a.flight.dep_at.getTime() - b.flight.dep_at.getTime())
      const cancelled = sorted.filter((leg) => leg.flight.status === 'cancelled')
      if (cancelled.length === 0) return null
      const rest = sorted.filter((leg) => leg.flight.status !== 'cancelled')

      const restLegs = rest.map((leg): FlightLegRow => ({
        ...this.toFlightFields(leg.flight),
        flightId: leg.flight.id,
        addedManually: leg.added_by === 'ops',
      }))
      const legal =
        restLegs.length > 0 &&
        this.evaluate(restLegs, row.base_airport, this.limitsFor(restLegs, context), context.timeZone).status === 'passed'
      const flown = rest.some((leg) => FLOWN_FLIGHT_STATUSES.includes(leg.flight.status))
      const result: CancelledLegResult = legal ? 'leg-removed' : flown ? 'kept-flown' : 'pairing-removed'

      const cancelledNumbers = cancelled.map((leg) => leg.flight.flight_number)
      const restNumbers = rest.map((leg) => leg.flight.flight_number)
      // Crew of a published roster were told about these legs, so they hear they are off them. Read before the rows go.
      const notices =
        run?.status === 'published' && this.crewNotifier
          ? result === 'pairing-removed'
            ? await this.crewNotifier.collect(tx, 'crew_pairing_cancelled', { pairing_id: pairingId })
            : await this.crewNotifier.collect(tx, 'crew_duty_removed', { pairing_leg_id: { in: cancelled.map((leg) => leg.id) } })
          : []
      if (result === 'pairing-removed') {
        await this.withdrawFromRun(tx, pairingId)
        await tx.pairing.delete({ where: { id: pairingId } })
      } else {
        const legIds = cancelled.map((leg) => leg.id)
        await tx.rule_break.deleteMany({ where: { pairing_leg_id: { in: legIds } } })
        await tx.pairing_leg_assignment.deleteMany({ where: { pairing_leg_id: { in: legIds } } })
        await tx.pairing_leg.deleteMany({ where: { id: { in: legIds } } })
        await tx.pairing.update({ where: { id: pairingId }, data: { updated_at: new Date() } })
      }

      const cancelledLabel = cancelledNumbers.join(', ')
      await writeRosteringAudit(
        this.audit,
        undefined,
        {
          action: result === 'pairing-removed' ? 'delete' : 'update',
          entityType: 'pairing',
          entityId: pairingId,
          summary:
            result === 'pairing-removed'
              ? `${cancelledLabel} cancelled by Flight Scheduling, so pairing ${row.code} could no longer return to base and was taken out of its roster run${
                  restNumbers.length > 0 ? `; ${restNumbers.join(', ')} unpaired again` : ''
                }`
              : result === 'leg-removed'
                ? `${cancelledLabel} cancelled by Flight Scheduling and taken off pairing ${row.code}, which still returns to base`
                : `${cancelledLabel} cancelled by Flight Scheduling and taken off pairing ${row.code}; a leg had already flown, so the rest stays`,
          before: { flights: sorted.map((leg) => leg.flight.flight_number), rosterRunId: link?.roster_run_id ?? null },
          after: result === 'pairing-removed' ? undefined : { flights: restNumbers },
        },
        tx,
      )

      return {
        outcome: {
          pairingCode: row.code,
          rosterRunId: link?.roster_run_id ?? null,
          result,
          cancelledFlightNumbers: cancelledNumbers,
          releasedFlightNumbers: result === 'pairing-removed' ? restNumbers : [],
        },
        notices,
      }
    })
    if (!done) return null
    this.crewNotifier?.send(done.notices)
    return done.outcome
  }

  private async discardDrafts(params: BuildParams): Promise<{ deleted: number; kept: number }> {
    const rows = await this.db.pairing.findMany({
      where: { base_airport: params.base, pairing_leg: { some: { flight: { service_date: this.serviceDates(params) } } } },
      select: { id: true, roster_run_pairing: { select: { pairing_id: true } } },
    })
    const drafts = rows.filter((row) => row.roster_run_pairing === null).map((row) => row.id)
    if (drafts.length > 0) await this.db.pairing.deleteMany({ where: { id: { in: drafts } } })
    return { deleted: drafts.length, kept: rows.length - drafts.length }
  }

  /**
   * Stores the pairings Ops chose and puts them in the draft run for exactly this base and
   * window, creating the run on the first commit.
   *
   * This is the moment a pairing becomes data. Each draft arrives as a list of flights; the
   * legality checks run again here, because the page's preview is only a preview, and a draft
   * that fails them is left out and reported by its `ref`. So are drafts with a leg outside the
   * run's dates and drafts with a flight that someone else paired in the meantime.
   */
  async commitPairings(params: BuildParams, drafts: CommitDraft[], actorUserId?: string): Promise<CommitResult> {
    if (drafts.length === 0)
      throw new BadRequestException(rosteringError(RosteringErrorCode.NO_PAIRINGS, 'Choose at least one valid pairing to commit'))
    // Results are reported by ref, so two drafts with one ref could not be told apart.
    const twice = drafts.find((draft, index) => drafts.findIndex((other) => other.ref === draft.ref) !== index)
    if (twice) throw new BadRequestException(`pairings ref ${twice.ref} appears twice`)
    const context = await this.loadContext(params.base)
    const window = this.serviceDates(params)
    const flightIds = [...new Set(drafts.flatMap((draft) => draft.legs.map((leg) => leg.flightId)))]
    const flights = await this.db.flight.findMany({
      where: { id: { in: flightIds } },
      select: { ...FLIGHT_SELECT, service_date: true, status: true, pairing_leg: { select: { pairing_id: true } } },
    })
    const byId = new Map(flights.map((flight) => [flight.id, flight]))
    if (flightIds.some((id) => !byId.has(id))) throw new NotFoundException('One or more flights were not found')

    const ready: { draft: CommitDraft; legs: { flightId: string; addedManually: boolean }[] }[] = []
    const skippedInvalid: string[] = []
    const skippedOutsideWindow: string[] = []
    const skippedTaken: string[] = []
    const claimed = new Set<string>()
    for (const draft of drafts) {
      const rows = draft.legs.map((leg) => byId.get(leg.flightId)!)
      const unique = new Set(draft.legs.map((leg) => leg.flightId)).size === draft.legs.length
      if (!unique || rows.some((row) => row.pairing_leg !== null || claimed.has(row.id))) {
        skippedTaken.push(draft.ref)
        continue
      }

      const ordered = [...rows].sort((a, b) => a.dep_at.getTime() - b.dep_at.getTime())
      const legs = ordered.map((row): FlightLegRow => ({ ...this.toFlightFields(row), flightId: row.id, addedManually: false }))
      if (
        ordered.some((row) => UNPAIRABLE_FLIGHT_STATUSES.includes(row.status)) ||
        this.evaluate(legs, params.base, this.limitsFor(legs, context), context.timeZone).status === 'failed'
      ) {
        skippedInvalid.push(draft.ref)
      } else if (ordered.some((row) => row.service_date < window.gte || row.service_date > window.lte)) {
        skippedOutsideWindow.push(draft.ref)
      } else {
        ready.push({ draft, legs: draft.legs })
        for (const row of rows) claimed.add(row.id)
      }
    }

    const { run, committed } = await this.mapUniqueViolation(
      () =>
        this.db.$transaction(async (tx) => {
          // Two people committing the same base and dates at once would each see no run and make one. The lock makes the second wait,
          // and the run is looked up again under it, so both commits land in the same draft run.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`roster-run:${params.base}:${params.dateFrom}:${params.dateTo}`}, 0))`
          // New pairings go into the draft run of these dates. A published run is closed, so when only that one exists the commit
          // opens a new draft beside it, the same shape the leftovers of a published batch already have.
          const existing = await tx.roster_run.findFirst({
            where: { base_airport: params.base, date_from: window.gte, date_to: window.lte, status: 'draft' },
            select: { id: true, status: true },
            orderBy: { created_at: 'desc' },
          })
          const target =
            existing ??
            (await tx.roster_run.create({
              data: { base_airport: params.base, date_from: window.gte, date_to: window.lte, status: 'draft' },
              select: { id: true, status: true },
            }))
          // A pairing keeps the code its proposal showed, so leaving one proposal out does not renumber the rest. Codes are
          // handed out only here, and this lock lets one commit at a time do it: a code at or past the sequence's next number
          // is free, is taken as is, and moves the sequence past it. An older code (another commit got there first) falls
          // back to the sequence.
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pairing-codes', 0))`
          let next = await this.nextPairingNumber(tx)
          const stored: { ref: string; id: string; code: string }[] = []
          for (const { draft, legs } of ready) {
            const manual = new Set(legs.filter((leg) => leg.addedManually).map((leg) => leg.flightId))
            const proposed = proposedNumber(draft.ref)
            const keep = proposed !== null && proposed >= next
            const created = await tx.pairing.create({
              data: {
                ...(keep && { code: `P-${proposed}` }),
                base_airport: params.base,
                pairing_leg: {
                  create: legs.map((leg) => ({ flight_id: leg.flightId, added_by: manual.has(leg.flightId) ? 'ops' : 'auto' })),
                },
              },
              select: { id: true, code: true },
            })
            if (keep) await tx.$queryRaw`SELECT setval('pairing_code_seq', ${proposed}::bigint)`
            next = Math.max(next, (proposedNumber(created.code) ?? 0) + 1)
            stored.push({ ref: draft.ref, id: created.id, code: created.code })
            await writeRosteringAudit(
              this.audit,
              actorUserId,
              {
                action: 'create',
                entityType: 'pairing',
                entityId: created.id,
                summary: `Pairing ${created.code} committed to the roster run for ${params.base} ${params.dateFrom} to ${params.dateTo}`,
                after: {
                  flights: legs.map((leg) => byId.get(leg.flightId)?.flight_number),
                  rosterRunId: target.id,
                },
              },
              tx,
            )
          }
          if (stored.length > 0) {
            await tx.roster_run_pairing.createMany({ data: stored.map((row) => ({ roster_run_id: target.id, pairing_id: row.id })) })
            await tx.roster_run.update({ where: { id: target.id }, data: { updated_at: new Date() } })
          }
          return { run: target, committed: stored.map(({ ref, code }) => ({ ref, code })) }
        }),
      'Some of these flights were paired by someone else at the same time. Generate again.',
    )

    return {
      rosterRun: { id: run.id, base: params.base, dateFrom: params.dateFrom, dateTo: params.dateTo, status: 'draft' },
      committed,
      skippedInvalid,
      skippedOutsideWindow,
      skippedTaken,
    }
  }

  /* ── legality ───────────────────────────────────────────────────────────── */

  /**
   * The pairing checks, in the order the inspector prints them. The staff-web
   * `pairing-engine` mirrors these rules with the same limits for its live preview;
   * this one is the one that decides what may be committed.
   */
  evaluate(legs: FlightLegRow[], base: string, limits: PairingLimitsRow, timeZone: string): PairingEvaluationRow {
    if (legs.length === 0) {
      return { status: 'failed', checks: [{ code: 'PAIRING_EMPTY', status: 'failed', detail: 'A pairing needs at least one flight.' }] }
    }

    const checks: LegalityCheckRow[] = []
    const add = (code: PairingErrorCode, passed: boolean, detail: string): void => {
      checks.push(passed ? { code, status: 'passed' } : { code, status: 'failed', detail })
    }

    const first = legs[0]
    const last = legs[legs.length - 1]
    add(
      'PAIRING_NOT_CLOSED',
      first.origin === base && last.destination === base,
      first.origin !== base ? `Starts in ${first.origin}, not at base ${base}.` : `Ends in ${last.destination}, not at base ${base}.`,
    )

    const gap = legs.findIndex(
      (leg, index) => index > 0 && (leg.origin !== legs[index - 1].destination || leg.departureAt < legs[index - 1].arrivalAt),
    )
    add(
      'SEQUENCE_BROKEN',
      gap === -1,
      gap === -1 ? '' : `${legs[gap].flightNumber} leaves ${legs[gap].origin} but the leg before it ends at ${legs[gap - 1].destination}.`,
    )

    const days = this.dutyDays(legs, limits)
    const busiest = Math.max(...days.map((day) => day.length))
    add(
      'FLIGHTS_PER_DAY_EXCEEDED',
      busiest <= limits.maxFlightsPerDuty,
      `A duty day runs ${busiest} flights, over the limit of ${limits.maxFlightsPerDuty}.`,
    )

    const longest = Math.max(...days.map((day) => this.dutyMinutes(day, limits)))
    add(
      'DUTY_DAY_EXCEEDED',
      longest <= limits.maxDutyHours * 60,
      `A duty day runs ${durationLabel(longest)}, over the ${limits.maxDutyHours}h limit.`,
    )

    const span = this.spanDays(new Date(first.departureAt), new Date(last.arrivalAt), timeZone)
    add('PAIRING_TOO_LONG', span <= limits.maxPairingDays, `Pairing runs ${span} days, over the ${limits.maxPairingDays} day limit.`)

    // The same crew fly every leg and each holds one fleet type, so nobody could be crewed on a mix.
    const otherType = legs.find((leg) => leg.aircraftType !== first.aircraftType)
    add(
      'MIXED_AIRCRAFT',
      otherType === undefined,
      otherType ? `${otherType.flightNumber} uses ${otherType.aircraftType}, but ${first.flightNumber} uses ${first.aircraftType}.` : '',
    )

    return { status: checks.some((check) => check.status === 'failed') ? 'failed' : 'passed', checks }
  }

  /** Consecutive legs form one duty unless the rest between them reaches the minimum rest. */
  private dutyDays(legs: FlightLegRow[], limits: PairingLimitsRow): FlightLegRow[][] {
    const days: FlightLegRow[][] = []
    for (const leg of legs) {
      const current = days[days.length - 1]
      const previous = current?.[current.length - 1]
      const rested =
        previous &&
        isRestBetween(
          new Date(previous.arrivalAt),
          new Date(leg.departureAt),
          limits.reportMinutes,
          limits.releaseMinutes,
          limits.minRestHours,
        )
      if (current && !rested) current.push(leg)
      else days.push([leg])
    }
    return days
  }

  /** Report before the first departure to release after the last arrival. */
  private dutyMinutes(day: FlightLegRow[], limits: PairingLimitsRow): number {
    const start = Date.parse(day[0].departureAt) - limits.reportMinutes * 60_000
    const end = Date.parse(day[day.length - 1].arrivalAt) + limits.releaseMinutes * 60_000
    return Math.max(0, Math.round((end - start) / 60_000))
  }

  /** Calendar days from the first departure to the last arrival, both local, inclusive. */
  private spanDays(from: Date, to: Date, timeZone: string): number {
    return Math.round((Date.parse(localDay(to, timeZone)) - Date.parse(localDay(from, timeZone))) / 86_400_000) + 1
  }

  /* ── limits ─────────────────────────────────────────────────────────────── */

  private async loadContext(base: string): Promise<LimitsContext> {
    const { read, ...shared } = await loadBaseContext(this.db, base)

    return {
      defaults: {
        maxFlightsPerDuty: read('max_flights_per_duty', DEFAULT_LIMITS.maxFlightsPerDuty),
        maxDutyHours: read('max_duty_hours', DEFAULT_LIMITS.maxDutyHours),
        maxPairingDays: read('max_pairing_days', DEFAULT_LIMITS.maxPairingDays),
        minRestHours: read('min_rest_hours', DEFAULT_LIMITS.minRestHours),
        reportMinutes: read('report_minutes', DEFAULT_LIMITS.reportMinutes),
        releaseMinutes: read('release_minutes', DEFAULT_LIMITS.releaseMinutes),
      },
      ...shared,
    }
  }

  /**
   * The defaults, tightened by every destination country the pairing visits. A country
   * row can only make a limit stricter (more rest, less duty), never looser.
   */
  private limitsFor(legs: FlightLegRow[], context: LimitsContext): PairingLimitsRow {
    const limits = { ...context.defaults }
    for (const leg of legs) {
      const rule = context.countryRules.get(context.airportCountry.get(leg.destination) ?? '')
      if (!rule) continue
      limits.minRestHours = Math.max(limits.minRestHours, rule.minRestHours)
      limits.maxDutyHours = Math.min(limits.maxDutyHours, rule.maxDutyHours)
    }
    return limits
  }

  /* ── reads and writes ───────────────────────────────────────────────────── */

  private async findPairing(pairingId: string): Promise<PairingDbRow> {
    const row = await this.db.pairing.findUnique({ where: { id: pairingId }, select: PAIRING_SELECT })
    if (!row) throw new NotFoundException(`Pairing ${pairingId} was not found`)
    return row
  }

  /** The run for exactly this base and window; the newest one if there are several. */
  private async findRun(params: BuildParams): Promise<RosterRunRow | null> {
    const window = this.serviceDates(params)
    // A draft first, so the pairings left after a published batch are the ones Ops continues with.
    const run = await this.db.roster_run.findFirst({
      where: { base_airport: params.base, date_from: window.gte, date_to: window.lte },
      select: { id: true, status: true },
      orderBy: [{ status: 'asc' }, { created_at: 'desc' }],
    })
    return run
      ? {
          id: run.id,
          base: params.base,
          dateFrom: params.dateFrom,
          dateTo: params.dateTo,
          status: run.status === 'published' ? 'published' : 'draft',
        }
      : null
  }

  /**
   * Takes a pairing out of its draft run: its rule breaks, its assignments, then the run
   * link. Only ever called after the run was checked to be a draft.
   */
  private async withdrawFromRun(tx: Prisma.TransactionClient, pairingId: string): Promise<void> {
    await tx.rule_break.deleteMany({ where: { pairing_id: pairingId } })
    await tx.pairing_leg_assignment.deleteMany({ where: { pairing_id: pairingId } })
    await tx.roster_run_pairing.deleteMany({ where: { pairing_id: pairingId } })
  }

  /** A flight is in one pairing at most (`pairing_leg.flight_id` is unique). */
  private async mapUniqueViolation<T>(write: () => Promise<T>, message: string): Promise<T> {
    try {
      return await write()
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException(message)
      throw error
    }
  }

  /** A pairing in a draft run: its legs are locked, and the way to change them is to delete it and build it again. */
  private committed(code: string): ConflictException {
    return new ConflictException(
      rosteringError(
        RosteringErrorCode.PAIRING_IN_USE,
        `${code} is committed to a roster run, so its flights are locked. Delete the pairing and build it again to change them.`,
        { pairing: code },
      ),
    )
  }

  private inUse(code: string): ConflictException {
    return new ConflictException(
      rosteringError(RosteringErrorCode.PAIRING_IN_USE, `${code} is part of a published roster. Change it in Fix & publish instead.`, {
        pairing: code,
      }),
    )
  }

  /* ── mapping ────────────────────────────────────────────────────────────── */

  private toPairingRow(row: PairingDbRow, context: LimitsContext): PairingRow {
    const legs = this.sortedLegs(row).map((leg): FlightLegRow => ({
      ...this.toFlightFields(leg.flight),
      flightId: leg.flight.id,
      addedManually: leg.added_by === 'ops',
    }))
    const run = row.roster_run_pairing?.roster_run ?? null
    const runStatus = run === null ? null : run.status === 'published' ? 'published' : 'draft'
    return {
      id: row.id,
      code: row.code,
      base: row.base_airport,
      legs,
      rosterRunId: run?.id ?? null,
      rosterRunStatus: runStatus,
      published: runStatus === 'published',
      limits: this.limitsFor(legs, context),
    }
  }

  private sortedLegs(row: PairingDbRow): PairingDbRow['pairing_leg'] {
    return [...row.pairing_leg].sort((a, b) => a.flight.dep_at.getTime() - b.flight.dep_at.getTime())
  }

  private toFlightFields(flight: FlightDbRow): Omit<ScheduledFlightRow, 'status' | 'pairingId'> {
    return {
      id: flight.id,
      flightNumber: flight.flight_number,
      origin: flight.route.origin,
      destination: flight.route.destination,
      departureAt: flight.dep_at.toISOString(),
      arrivalAt: flight.arr_at.toISOString(),
      aircraftType: flight.aircraft.aircraft_type.model,
    }
  }

  /** The window as a `service_date` filter. */
  private serviceDates(params: BuildParams): { gte: Date; lte: Date } {
    if (params.dateTo < params.dateFrom) throw new BadRequestException('dateTo must be on or after dateFrom')
    return { gte: new Date(`${params.dateFrom}T00:00:00.000Z`), lte: new Date(`${params.dateTo}T00:00:00.000Z`) }
  }
}

/** `6h 45m`. */
function durationLabel(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return hours === 0 ? `${rest}m` : `${hours}h ${String(rest).padStart(2, '0')}m`
}

/** The number in a pairing code (`P-12` → 12), or null for anything else. */
function proposedNumber(code: string): number | null {
  const match = /^P-(\d+)$/.exec(code)
  return match ? Number(match[1]) : null
}
