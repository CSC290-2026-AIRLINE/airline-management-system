import { BadRequestException, ConflictException, Injectable, NotFoundException, Optional } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { Prisma } from '@backend/db/generated/prisma/client'
import { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'
import { AuditService, type AuditWriteInput } from '@backend/modules/admin-console/audit/audit.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import {
  AssignCrewService,
  type Context,
  type Leg,
  type LegAssignmentRow,
  type NotCrewedRow,
  type RosterRunRow,
  type RuleCode,
  type RuleLimitsRow,
  type RunPairing,
  type SeatRole,
} from '@backend/modules/crew-rostering/assign-crew/assign-crew.service'
import { abroadLanguages, isRestBetween, isoDate, shortName } from '@backend/modules/crew-rostering/crew-format'
import { CrewNotifier, type CrewNotice } from '@backend/modules/crew-rostering/crew-notify/crew-notifier'
import { RosteringErrorCode, rosteringError } from '@backend/modules/crew-rostering/rostering-error'
import { lockDraftRun } from '@backend/modules/crew-rostering/run-lock'

/**
 * Feature 8 · Step 4 — fix and publish.
 *
 * Closes the `rule_break` rows step 3 raised, by swapping crew in or by overriding a
 * company rule in writing, and publishes the `roster_run`. It never decides what is a
 * break: every edit rewrites `pairing_leg_assignment` and then asks
 * `AssignCrewService.check`, the one place the rules live, so a swap that opens a
 * second break shows up at once and a break only closes when its rule really passes.
 *
 * Decisions taken from the F8 migration (`20261024120000_feature8_crew_rostering`):
 *
 *  · **Law rules are never overridden.** Only `NO_LOCAL_CREW`, `POLICE_MIN` and
 *    `POLICE_NO_SEAT` can be closed in writing; the table's CHECK says so too.
 *  · **History is never deleted on a published run.** A swap or a sick call sets
 *    `unassigned_at` and `reason` on the old row and adds a new one.
 *  · **A sick call is a removal, not a rule.** There is no `SICK_CALL` rule; taking
 *    somebody off leaves a seat empty, which the check reports as `NO_LEGAL_CREW`
 *    (or `POLICE_MIN`), with the person who came off read back from the old row.
 *  · **Swaps, overrides, sick calls and publish go to `audit_log`** through Feature 15's
 *    `AuditService`, in the same transaction as the change. Its `action` is a fixed list,
 *    so the first three are `update`, with the detail in `summary`, `reason` and `after`.
 *    The actor is the caller's `user.id` with their role; `rule_break.overridden_by` is
 *    their `staff.id`. The audit row's time comes from the simulation clock.
 *  · The roster's own business timestamps (`assigned_at`, `resolved_at`, `published_at`)
 *    still use the server clock.
 */

export type Severity = 'law' | 'company'

export interface RunInfoRow extends RosterRunRow {
  publishedAt: string | null
}

export interface CandidateCheckRow {
  label: string
  ok: boolean
  reason?: string
}

export interface ReplacementMemberRow {
  id: string
  /** `S. Kittipong`. */
  name: string
  fullName: string
  role: SeatRole
  languages: string[]
}

export interface ReplacementCandidateRow {
  member: ReplacementMemberRow
  checks: CandidateCheckRow[]
  /** False when any check failed; the candidate is still listed so the reason is visible. */
  allowed: boolean
}

export interface ReplacementSetRow {
  /** `2 legal police officers available`, or `0 legal captains available`. */
  availableLabel: string
  allowedCount: number
  /** How many seats this break is short, so a shortage of three cabin crew can be filled in one go. 1 for most breaks. */
  seatsToFill: number
  instruction: string
  /** What to say when nobody can be added. */
  blockedNote?: string
  candidates: ReplacementCandidateRow[]
}

export interface RosterFactRow {
  label: string
  value: string
  danger?: boolean
}

export interface RemovedMemberRow {
  /** Who came off, so the cover picker never offers the same person back. */
  crewId: string
  name: string
  role: SeatRole
  reason: string
}

export interface ResolutionRow {
  kind: 'fixed' | 'overridden'
  /** The green line in the left list. */
  summary: string
  /** `captain swapped`, `police added`, `reason logged`. */
  short: string
  reason?: string
  /** The green sentence inside the panel. */
  banner: string
}

export interface FixBreakRow {
  /** `rule_break.id`. */
  id: string
  code: RuleCode
  /** Panel heading: the code, or `SICK CALL` for a seat somebody came off. */
  title: string
  severity: Severity
  /** Fixed by creation order and never reused, so closing break 1 does not renumber break 3. */
  position: number
  pairingId: string
  /** `P-101`. */
  pairingCode: string
  /** `pairing_leg.id`. */
  legId: string
  /**
   * Every leg the item covers. One for most items; an empty seat covers every leg of its pairing that is short of that role,
   * because one crew flies the whole pairing, so those legs are one item filled in one go.
   */
  legIds: string[]
  /** The flight, or `XX748 + XX758` for an item over several legs. */
  flightNumber: string
  /**
   * The flights to open in Flight Scheduling for this item: its legs, or for a duty limit every flight of the duty that runs
   * too long, since moving any of them can make it fit.
   */
  flights: { flightId: string; flightNumber: string }[]
  context: string
  explanation: string
  requiredAction: string
  shortDetail: string
  /** The seat the item is about, when it is about one. */
  seatRole: SeatRole | null
  subjectId?: string
  removed?: RemovedMemberRow
  facts: RosterFactRow[]
  /** Present while the item is open. */
  replacement?: ReplacementSetRow
  resolution?: ResolutionRow
  /**
   * True while the run is a draft, this item is open, and both its pairing and at least one other pairing have crew on them.
   * Taking everyone off the pairing then moves it to the next round (see `moveToNextRound`), which is the way out when
   * nobody at the base can legally take the seat.
   */
  canMoveToNextRound: boolean
}

export interface PublishCheckRow {
  /** `P-101`. */
  pairingId: string
  dateLabel: string
  base: string
  detail: string
  status: string
  tone: 'good' | 'bad'
}

export interface FixPublishState {
  rosterRun: RunInfoRow | null
  assignments: LegAssignmentRow[]
  breaks: FixBreakRow[]
  publishChecks: PublishCheckRow[]
  /** Legs with a seat nobody has filled yet. */
  uncoveredLegIds: string[]
  limits: RuleLimitsRow | null
  /** Pairings of this window still waiting in a newer draft run: what is left after this batch was published. */
  remainingPairings: number
  /** Before publishing: pairings of this run with nobody on them, which publishing moves to a new draft run. */
  notCrewed: NotCrewedRow[]
  /** What Feature 2 changed on this roster's flights after they were paired, newest first. The page tags the breaks they may have caused. */
  flightChanges: FlightChangeRow[]
  /**
   * Flights Feature 2 cancelled that came off this run's pairings, newest first: each says whether the pairing kept its other legs or was
   * taken out (its flights back in Build pairings). Read from Feature 8's own system rows in the Feature 15 audit log.
   */
  cancellations: CancellationRow[]
}

export interface CancellationRow {
  occurredAt: string
  summary: string
  /** The pairing was taken out, so its other flights wait in Build pairings to be paired and crewed again. */
  pairingRemoved: boolean
}

/** The Feature 2 events that can move a roster: the same ones the flight-change listener re-checks on. */
export const FLIGHT_CHANGE_TYPES = ['delayed', 'rescheduled', 'aircraft_changed', 'diverted', 'cancelled'] as const
export type FlightChangeType = (typeof FLIGHT_CHANGE_TYPES)[number]

/** One Feature 2 change to a flight of the roster, from its `flight_event` row. */
export interface FlightChangeRow {
  /** `pairing_leg.id`, which a break's `legId` matches. */
  legId: string
  /** The flight's id, to open it in Flight Scheduling. */
  flightId: string
  /** `P-101`. */
  pairingCode: string
  flightNumber: string
  /** `YYYY-MM-DD`. */
  serviceDate: string
  type: FlightChangeType
  delayMinutes: number | null
  oldDepAt: string | null
  newDepAt: string | null
  /** Where a diverted flight went. */
  newDestination: string | null
  /** Tail numbers of an aircraft change. */
  fromAircraft: string | null
  toAircraft: string | null
  reasonCode: string | null
  occurredAt: string
}

export interface FixOutcome {
  /** The green or amber sentence for the panel. */
  banner: string
  /** False when the edit was made but the break is still open. */
  closed: boolean
  state: FixPublishState
}

/** One published roster run, for the history list. */
export interface PublishedRunSummary {
  id: string
  base: string
  dateFrom: string
  dateTo: string
  /** When it was published, by the simulation clock. */
  publishedAt: string | null
  pairings: number
  legs: number
  /** Breaks closed by a swap, closed by a written override, and still open. */
  fixed: number
  overridden: number
  open: number
}

export interface WindowParams {
  dateFrom: string
  dateTo: string
  base: string
}

export interface SickCallInput {
  legId: string
  memberId: string
  reason: string
}

const COMPANY_RULES: ReadonlySet<string> = new Set(['NO_LOCAL_CREW', 'POLICE_MIN', 'POLICE_NO_SEAT'])

/** Rules written against one person, closed by putting somebody else in that person's seat. */
const PERSON_RULES: ReadonlySet<string> = new Set([
  'REST_SHORT',
  'OVERLAP',
  'HOURS_28D',
  'LICENCE_EXPIRED',
  'NO_TYPE_RATING',
  'WRONG_FLEET',
])

/** Rule numbers as the "Rules used" card on Assign crew prints them. */
/** The numbers the rules strip prints (staff-web `displayRules`): duty, rest, hours, local crew, police, overlap. */
const RULE_NUMBER = { REST_SHORT: 2, HOURS_28D: 3, OVERLAP: 6 } as const

const ROLE_LABEL: Record<SeatRole, string> = {
  captain: 'Captain',
  first_officer: 'First officer',
  cabin_crew: 'Cabin crew',
  police: 'Police',
}

const ROLE_NOUN: Record<SeatRole, { one: string; many: string }> = {
  captain: { one: 'captain', many: 'captains' },
  first_officer: { one: 'first officer', many: 'first officers' },
  cabin_crew: { one: 'cabin crew member', many: 'cabin crew' },
  police: { one: 'police officer', many: 'police officers' },
}

const CLOSED_VERB: Record<SeatRole, string> = {
  captain: 'captain swapped',
  first_officer: 'first officer swapped',
  cabin_crew: 'cabin crew added',
  police: 'police added',
}

/** Shown when a swap finds, under the lock, that somebody else already closed the item or filled the seat. */
const CLOSED_MEANWHILE = 'Someone else fixed this item while you were choosing. Reload to see the roster as it is now.'

/** Removals made by a swap are not sick calls, so they carry this prefix and are skipped. */
const SWAP_REASON = 'swapped by Ops'

const CREW_SELECT = {
  id: true,
  first_name: true,
  last_name: true,
  role: true,
  languages: true,
  fleet_aircraft_type: true,
  licence_expires_on: true,
  crew_certification: { select: { aircraft_type: true, expires_on: true } },
} satisfies Prisma.crewSelect

const BREAK_SELECT = {
  id: true,
  roster_run_id: true,
  pairing_id: true,
  pairing_leg_id: true,
  crew_id: true,
  role: true,
  rule: true,
  detail: true,
  created_at: true,
  resolved_at: true,
  resolution: true,
  override_reason: true,
} satisfies Prisma.rule_breakSelect

type CrewDbRow = Prisma.crewGetPayload<{ select: typeof CREW_SELECT }>
type BreakDbRow = Prisma.rule_breakGetPayload<{ select: typeof BREAK_SELECT }>

/** One person's other flight, from any run. */
interface BusyLeg {
  legId: string
  pairingId: string
  /** `P-6`, so a clash can name the pairing, not just one of its flights. */
  pairingCode: string
  flightNumber: string
  dep: Date
  arr: Date
  /** The person's whole stretch in this pairing, first departure to last arrival. */
  blockDep: Date
  blockArr: Date
}

interface ActiveAssignment {
  id: string
  crewId: string
  pairingId: string
  legId: string
  role: SeatRole
}

interface World {
  base: string
  pairings: RunPairing[]
  context: Context
  legs: Map<string, Leg>
  pairingById: Map<string, RunPairing>
  assignments: ActiveAssignment[]
  /** Crew at the run's base, who are the only ones offered for a seat. */
  pool: CrewDbRow[]
  crewById: Map<string, CrewDbRow>
  /** Active assignments of everyone in the pool, from any run, in the window the rules look at. */
  busy: Map<string, BusyLeg[]>
  /** Who came off which seat, newest first, keyed `legId|role`. */
  removed: Map<string, RemovedMemberRow>
  /** The pairings in play: the ones crewed, which are the only ones this page judges and publishes. */
  scope: Set<string>
}

/** How a break can be closed by changing who is on the roster. */
interface Plan {
  mode: 'add' | 'replace-subject' | 'replace-non-speaker' | 'none'
  role: SeatRole | null
  /** The legs the new person goes on. */
  scope: Leg[]
  subjectId?: string
  /** Languages the new person must speak, for `NO_LOCAL_CREW`. */
  languages: string[]
  blockedNote?: string
}

const HOUR = 3_600_000
const DAY = 86_400_000

@Injectable()
export class FixPublishService {
  constructor(
    private readonly db: DbService,
    private readonly assignCrew: AssignCrewService,
    private readonly audit: AuditService,
    private readonly clock: SimulationClock,
    /** Feature 15's audit reader, for the cancellations Build pairings logged against this run. */
    private readonly adminConsole: AdminConsoleService,
    /** Emails crew about a published roster and its later changes (Feature 13); absent in unit tests. */
    @Optional() private readonly crewNotifier?: CrewNotifier,
  ) {}

  /** One Feature 8 audit row, written with the caller's transaction client so it commits or rolls back with the change. */
  private async writeAudit(
    tx: Prisma.TransactionClient,
    actor: Awaited<ReturnType<AuditService['resolveActor']>>,
    entry: Omit<AuditWriteInput, 'actor' | 'sourceFeature'>,
  ): Promise<void> {
    await this.audit.write({ actor, sourceFeature: '8', ...entry }, tx)
  }

  /** The run Build pairings committed for exactly this base and window, with everything the page shows. */
  async getState(params: WindowParams): Promise<FixPublishState> {
    const window = { gte: new Date(`${params.dateFrom}T00:00:00.000Z`), lte: new Date(`${params.dateTo}T00:00:00.000Z`) }
    const run = await this.db.roster_run.findFirst({
      where: { base_airport: params.base, date_from: window.gte, date_to: window.lte },
      select: { id: true },
      // A draft first: once a batch is published, the pairings left over wait in a new draft run for the same window.
      orderBy: [{ status: 'asc' }, { created_at: 'desc' }],
    })
    return run
      ? this.buildState(run.id)
      : {
          rosterRun: null,
          assignments: [],
          breaks: [],
          publishChecks: [],
          uncoveredLegIds: [],
          limits: null,
          remainingPairings: 0,
          notCrewed: [],
          flightChanges: [],
          cancellations: [],
        }
  }

  /** The state of one run by its id, so a published roster can be reopened whatever else is in its window. */
  async getRun(rosterRunId: string): Promise<FixPublishState> {
    const run = await this.db.roster_run.findUnique({ where: { id: rosterRunId }, select: { id: true } })
    if (!run) throw new NotFoundException('That roster run was not found')
    return this.buildState(rosterRunId)
  }

  /** Every published run, newest first: the history of rosters that went live. Reads only; nothing is re-checked. */
  async listPublished(): Promise<PublishedRunSummary[]> {
    const runs = await this.db.roster_run.findMany({
      where: { status: 'published' },
      orderBy: [{ published_at: 'desc' }, { created_at: 'desc' }],
      select: {
        id: true,
        base_airport: true,
        date_from: true,
        date_to: true,
        published_at: true,
        roster_run_pairing: { select: { pairing: { select: { _count: { select: { pairing_leg: true } } } } } },
      },
    })
    const counts =
      runs.length === 0
        ? []
        : await this.db.rule_break.groupBy({
            by: ['roster_run_id', 'resolution'],
            where: { roster_run_id: { in: runs.map((run) => run.id) } },
            _count: { _all: true },
          })
    const countOf = (runId: string, resolution: string | null): number =>
      counts.find((row) => row.roster_run_id === runId && row.resolution === resolution)?._count._all ?? 0

    return runs.map((run) => ({
      id: run.id,
      base: run.base_airport,
      dateFrom: isoDate(run.date_from),
      dateTo: isoDate(run.date_to),
      publishedAt: run.published_at === null ? null : run.published_at.toISOString(),
      pairings: run.roster_run_pairing.length,
      legs: run.roster_run_pairing.reduce((total, row) => total + row.pairing._count.pairing_leg, 0),
      fixed: countOf(run.id, 'fixed'),
      overridden: countOf(run.id, 'overridden'),
      open: countOf(run.id, null),
    }))
  }

  /** Re-checks every rule against the roster as it stands now, then returns the page state. */
  async check(rosterRunId: string): Promise<FixPublishState> {
    await this.assignCrew.check(rosterRunId)
    return this.buildState(rosterRunId)
  }

  /**
   * Puts somebody on the seat a break names, then re-checks.
   *
   * The candidate is checked again inside the transaction, after taking a lock on their
   * crew row, so two people fixing two breaks cannot put the same person on overlapping
   * duties. The break closes only if the re-check says its rule now passes.
   */
  async swap(breakId: string, replacementId: string, actorUserId: string | undefined): Promise<FixOutcome> {
    const named = await this.readBreak(breakId)
    const brk = await this.openBreakFor(this.db, named)
    if (!brk) throw new ConflictException('This item is already closed')

    const world = await this.loadWorld(this.db, brk.roster_run_id)
    const plan = this.planFor(brk, world)
    if (plan.mode === 'none' || plan.role === null)
      throw new ConflictException(plan.blockedNote ?? 'Nobody can be swapped in for this item')
    const chosen = world.pool.find((member) => member.id === replacementId)
    if (!chosen) throw new NotFoundException('That crew member is not in the pool for this base')

    // An empty seat is filled on every short leg of the pairing, so the sentences name all of them.
    const flightNumber =
      plan.scope.length > 0
        ? plan.scope.map((leg) => leg.flightNumber).join(' + ')
        : (world.legs.get(brk.pairing_leg_id)?.flightNumber ?? 'this leg')
    const pairingCode = world.pairingById.get(brk.pairing_id)?.code ?? ''
    const fullName = `${chosen.first_name} ${chosen.last_name}`

    const actor = await this.audit.resolveActor(actorUserId)
    const {
      names: outgoing,
      role,
      actedOn,
      notices,
    } = await this.db
      .$transaction(async (tx) => {
        // Run first, then crew: publish takes the run lock alone, so the two can never wait on each other in a circle.
        const [run] = await tx.$queryRaw<
          { status: string }[]
        >`SELECT status FROM roster_run WHERE id = ${brk.roster_run_id}::uuid FOR UPDATE`
        await tx.$queryRaw`SELECT id FROM crew WHERE id = ${replacementId}::uuid FOR UPDATE`

        // Everything read before the lock may be stale: another operator can have fixed this break, or filled the seat,
        // while this one was choosing. Read both again now that nobody else can write to the run.
        const current = await this.openBreakFor(tx, brk)
        if (!current) throw new ConflictException(CLOSED_MEANWHILE)

        const fresh = await this.loadWorld(tx, brk.roster_run_id)
        const freshPlan = this.planFor(brk, fresh)
        if (freshPlan.mode === 'none' || freshPlan.role === null)
          throw new ConflictException(freshPlan.blockedNote ?? 'Nobody can be swapped in for this item')
        if ((this.shortfall(freshPlan, fresh) ?? 1) <= 0) throw new ConflictException(CLOSED_MEANWHILE)
        const role = freshPlan.role
        const candidate = this.candidateFor(chosen, freshPlan, fresh)
        if (!candidate.allowed) {
          const why = candidate.checks.find((check) => !check.ok)
          throw new ConflictException(`${fullName} cannot take this seat: ${why?.reason ?? why?.label ?? 'a rule fails'}`)
        }

        const scopeIds = freshPlan.scope.map((item) => item.id)
        const leaving = this.leavingRows(freshPlan, fresh)
        // Crew of a published roster were told their duties, so they hear about the change; a draft's crew hear at publish.
        const notifier = run?.status === 'published' ? this.crewNotifier : undefined
        const notices: CrewNotice[] =
          notifier && leaving.length > 0
            ? await notifier.collect(tx, 'crew_duty_removed', { id: { in: leaving.map((row) => row.id) } })
            : []
        if (leaving.length > 0) {
          await tx.pairing_leg_assignment.updateMany({
            where: { id: { in: leaving.map((row) => row.id) } },
            data: { unassigned_at: this.clock.now(), reason: SWAP_REASON },
          })
        }
        await tx.pairing_leg_assignment.createMany({
          data: freshPlan.scope.map((item) => ({
            pairing_id: item.pairingId,
            pairing_leg_id: item.id,
            crew_id: chosen.id,
            role,
            assigned_by: 'ops',
            assigned_at: this.clock.now(),
          })),
        })
        if (notifier)
          notices.push(...(await notifier.collect(tx, 'crew_duty_added', { crew_id: chosen.id, pairing_leg_id: { in: scopeIds } })))

        const left = [...new Set(leaving.map((row) => fresh.crewById.get(row.crewId)).filter((member): member is CrewDbRow => !!member))]
        const names = left.map((member) => shortName(member))
        const summary = `${shortName(chosen)} ${names.length > 0 ? `replaced ${names.join(', ')}` : 'added'} on ${pairingCode} · ${flightNumber}`
        await this.writeAudit(tx, actor, {
          action: 'update',
          entityType: 'rule_break',
          entityId: current.id,
          summary,
          before: { rule: current.rule, detail: current.detail, crew: left.map((member) => member.id) },
          after: { resolution: 'swap', short: CLOSED_VERB[role], crew: chosen.id, role, legs: scopeIds },
        })
        return { names, role, actedOn: current, notices }
      })
      .catch((error: unknown) => {
        // A seat with a unique index (one captain, one first officer) filled by a write this lock did not cover.
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') throw new ConflictException(CLOSED_MEANWHILE)
        throw error
      })

    this.crewNotifier?.send(notices)
    const state = await this.check(brk.roster_run_id)
    // A grouped empty seat is closed only once every leg of it is: until then the item stays open for the next pick.
    const closed = (await this.openBreakFor(this.db, actedOn)) === null
    const replaced = outgoing.length > 0 ? `replaced ${outgoing.join(', ')}` : 'added'
    return {
      closed,
      state,
      banner: closed
        ? `${brk.rule} fixed · ${fullName} ${replaced} as ${ROLE_LABEL[role].toLowerCase()} on ${flightNumber}. Re-checked: this rule passes.`
        : `${fullName} was put on ${flightNumber} as ${ROLE_LABEL[role].toLowerCase()}, but ${brk.rule} is still open. See the item for what is left.`,
    }
  }

  /** Closes a company-rule break in writing. The reason goes to the break and to the audit log in one write. */
  async override(breakId: string, reason: string, actorUserId: string | undefined): Promise<FixOutcome> {
    const brk = await this.readBreak(breakId)
    if (brk.resolved_at !== null) throw new ConflictException('This item is already closed')
    if (!COMPANY_RULES.has(brk.rule)) {
      throw new BadRequestException(
        rosteringError(
          RosteringErrorCode.LAW_RULE_NOT_OVERRIDABLE,
          `${brk.rule} is a law rule and cannot be overridden. Fix it with a swap.`,
          { rule: brk.rule },
        ),
      )
    }
    const staff = actorUserId
      ? await this.db.staff.findFirst({ where: { user_id: actorUserId, deleted_at: null }, select: { id: true } })
      : null
    if (!staff)
      throw new BadRequestException('Your account has no staff profile, so an override cannot be signed. Sign in with a staff account.')

    const world = await this.loadWorld(this.db, brk.roster_run_id)
    const flightNumber = world.legs.get(brk.pairing_leg_id)?.flightNumber ?? ''

    const actor = await this.audit.resolveActor(actorUserId)
    await this.db.$transaction(async (tx) => {
      const done = await tx.rule_break.updateMany({
        where: { id: breakId, resolved_at: null },
        data: { resolved_at: this.clock.now(), resolution: 'overridden', overridden_by: staff.id, override_reason: reason },
      })
      if (done.count === 0) throw new ConflictException('This item was closed while you were writing the reason')
      await this.writeAudit(tx, actor, {
        action: 'update',
        entityType: 'rule_break',
        entityId: breakId,
        summary: `${brk.rule} overridden on ${flightNumber}`,
        reason,
        before: { rule: brk.rule, detail: brk.detail },
        after: { resolution: 'overridden', override_reason: reason },
      })
    })

    return {
      closed: true,
      state: await this.buildState(brk.roster_run_id),
      banner: `${brk.rule} overridden · "${reason}${reason.endsWith('.') ? '' : '.'}" Saved to the audit log (Feature 15).`,
    }
  }

  /**
   * Moves the pairing a break is on to the next round: everyone comes off it, so this round neither judges nor publishes it.
   *
   * This is the way out when nobody at the base can legally take the seat. Publishing then moves the pairing to a new
   * draft run for the same window, where Assign crew ("Crew the other N") crews it once crew are free. The run's other
   * crewed pairings are what keeps it in a round at all: with nobody left on any pairing, the check would judge every
   * pairing again, so the only crewed pairing is refused. Rows are deleted rather than marked unassigned, as auto-assign
   * does in a draft run, so nobody is recorded as having come off a seat.
   */
  async moveToNextRound(breakId: string, actorUserId: string | undefined): Promise<FixOutcome> {
    const brk = await this.readBreak(breakId)
    if (brk.resolved_at !== null) throw new ConflictException('This item is already closed')

    const actor = await this.audit.resolveActor(actorUserId)
    const code = await this.db.$transaction(async (tx) => {
      await lockDraftRun(tx, brk.roster_run_id, 'This roster is published, so a pairing can no longer move to the next round')
      const world = await this.loadWorld(tx, brk.roster_run_id)
      const pairing = world.pairingById.get(brk.pairing_id)
      if (!pairing) throw new ConflictException('This pairing is no longer in the run. Reload to see the roster as it is now.')
      if (this.otherCrewedPairing(pairing.id, world) === null) {
        throw new ConflictException(
          `${pairing.code} is the only pairing with crew on it, so it cannot wait for the next round. Add crew, or take ${pairing.code} out of this roster.`,
        )
      }
      const removed = await tx.pairing_leg_assignment.deleteMany({ where: { pairing_id: pairing.id, unassigned_at: null } })
      await this.writeAudit(tx, actor, {
        action: 'update',
        entityType: 'roster_run',
        entityId: brk.roster_run_id,
        summary: `${pairing.code} moved to the next round: ${removed.count} ${removed.count === 1 ? 'seat' : 'seats'} cleared (${brk.rule} on ${world.legs.get(brk.pairing_leg_id)?.flightNumber ?? 'a leg'})`,
        before: { pairing: pairing.code, seats: removed.count, rule: brk.rule },
        after: { pairing: pairing.code, seats: 0, round: 'next' },
      })
      return pairing.code
    })

    // The re-check drops the pairing's open breaks: in a draft run, breaks of a pairing nobody is on are deleted, not fixed.
    const state = await this.check(brk.roster_run_id)
    return {
      closed: true,
      state,
      banner: `${code} moved to the next round. Nobody is on it now, so it is not checked or published with this roster. After publishing, crew it with "Crew the other ${state.notCrewed.length}".`,
    }
  }

  /**
   * Takes somebody off one leg. The seat stays empty — nothing is filled automatically —
   * and the re-check reports it as an open item for the operator.
   */
  async raiseSickCall(rosterRunId: string, input: SickCallInput, actorUserId: string | undefined): Promise<FixOutcome> {
    const row = await this.db.pairing_leg_assignment.findFirst({
      where: {
        pairing_leg_id: input.legId,
        crew_id: input.memberId,
        unassigned_at: null,
        roster_run_pairing: { roster_run_id: rosterRunId },
      },
      select: {
        id: true,
        role: true,
        crew: { select: { first_name: true, last_name: true } },
        pairing_leg: { select: { flight: { select: { flight_number: true, dep_at: true } } } },
      },
    })
    if (!row) throw new NotFoundException('That crew member is not on this leg of the run')

    const name = shortName(row.crew)
    const flightNumber = row.pairing_leg.flight.flight_number
    // A leg that has left already flew with this crew: taking someone off now would rewrite history, not cover a seat.
    if (row.pairing_leg.flight.dep_at.getTime() <= this.clock.now().getTime())
      throw new ConflictException(`${flightNumber} has already departed, so a sick call can no longer be raised on it`)
    const actor = await this.audit.resolveActor(actorUserId)
    const notices = await this.db.$transaction(async (tx) => {
      const [run] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM roster_run WHERE id = ${rosterRunId}::uuid FOR UPDATE`
      // Read before the row is taken off, while it is still live. Only a published roster's crew were told about the leg.
      const notices =
        run?.status === 'published' && this.crewNotifier ? await this.crewNotifier.collect(tx, 'crew_duty_removed', { id: row.id }) : []
      await tx.pairing_leg_assignment.update({ where: { id: row.id }, data: { unassigned_at: this.clock.now(), reason: input.reason } })
      await this.writeAudit(tx, actor, {
        action: 'update',
        entityType: 'pairing_leg_assignment',
        entityId: row.id,
        summary: `${name} came off ${flightNumber}`,
        reason: input.reason,
        before: { crew_id: input.memberId, role: row.role },
        after: { unassigned: true },
      })
      return notices
    })
    this.crewNotifier?.send(notices)

    const state = await this.check(rosterRunId)
    return {
      closed: false,
      state,
      banner: `${name} came off ${flightNumber} (${input.reason.toLowerCase()}). The seat is open: find cover below.`,
    }
  }

  /**
   * Publishes the run, after one more check.
   *
   * Refused while any break is open: publishing is the point at which the roster stops
   * being a draft, so this is a gate and not a warning. The count is taken again inside
   * the transaction that flips the status.
   */
  async publish(rosterRunId: string, actorUserId: string | undefined): Promise<FixPublishState> {
    const run = await this.db.roster_run.findUnique({ where: { id: rosterRunId }, select: { id: true, status: true } })
    if (!run) throw new NotFoundException(`Roster run ${rosterRunId} was not found`)
    if (run.status === 'published') throw new ConflictException('This roster is already published')

    const actor = await this.audit.resolveActor(actorUserId)
    const notices = await this.db.$transaction(
      async (tx) => {
        // The run row is locked before anything is read, so a swap or sick call cannot slip in between the check and
        // the flip, and a second publish waits here and then finds the run already published.
        const [locked] = await tx.$queryRaw<{ status: string }[]>`SELECT status FROM roster_run WHERE id = ${rosterRunId}::uuid FOR UPDATE`
        if (!locked) throw new NotFoundException(`Roster run ${rosterRunId} was not found`)
        if (locked.status === 'published') throw new ConflictException('This roster is already published')

        // Checked again under the lock and on this transaction, so what is counted below is the roster as it stands now
        // and nothing can change it before the status flips.
        await this.assignCrew.check(rosterRunId, tx)

        const pairings = await tx.roster_run_pairing.count({ where: { roster_run_id: rosterRunId } })
        if (pairings === 0)
          throw new ConflictException(
            rosteringError(RosteringErrorCode.ROSTER_EMPTY, 'Commit at least one pairing in Build pairings before publishing'),
          )
        const open = await tx.rule_break.count({ where: { roster_run_id: rosterRunId, resolved_at: null } })
        if (open > 0) {
          const noun = open === 1 ? 'break' : 'breaks'
          throw new ConflictException(
            rosteringError(RosteringErrorCode.ROSTER_HAS_BREAKS, `close ${open} open ${noun} to publish`, { open }),
          )
        }

        // Publishing sends this batch only. Pairings nobody crewed move to a new draft run for the same window, which
        // Assign crew opens next, so the rest can be crewed and published in another round.
        const inBatch = await this.assignCrew.scopeIds(rosterRunId, tx)
        const members = await tx.roster_run_pairing.findMany({ where: { roster_run_id: rosterRunId }, select: { pairing_id: true } })
        const left = members.map((row) => row.pairing_id).filter((id) => !inBatch.has(id))
        if (left.length > 0) {
          const source = await tx.roster_run.findUniqueOrThrow({
            where: { id: rosterRunId },
            select: { base_airport: true, date_from: true, date_to: true },
          })
          const next = await tx.roster_run.create({ data: { ...source, status: 'draft' }, select: { id: true } })
          // Their rule breaks (if any) point at the old run, and the foreign key joins run and pairing, so go first.
          await tx.rule_break.deleteMany({ where: { roster_run_id: rosterRunId, pairing_id: { in: left } } })
          await tx.roster_run_pairing.updateMany({
            where: { roster_run_id: rosterRunId, pairing_id: { in: left } },
            data: { roster_run_id: next.id },
          })
        }

        const now = this.clock.now()
        const flipped = await tx.roster_run.updateMany({
          where: { id: rosterRunId, status: 'draft' },
          data: { status: 'published', published_at: now, updated_at: now },
        })
        if (flipped.count === 0) throw new ConflictException('This roster is already published')
        await this.writeAudit(tx, actor, {
          action: 'status_change',
          entityType: 'roster_run',
          entityId: rosterRunId,
          summary: left.length > 0 ? `Roster published; ${left.length} pairings moved to a new draft run` : 'Roster published',
          before: { status: 'draft' },
          after: { status: 'published', published_at: now.toISOString(), ...(left.length > 0 ? { movedToNextRun: left.length } : {}) },
        })
        // Everyone on the batch, read after the pairings nobody crewed moved out: what was published is what they are told.
        return this.crewNotifier
          ? this.crewNotifier.collect(tx, 'roster_published', { roster_run_pairing: { roster_run_id: rosterRunId } })
          : []
      },
      { timeout: 30_000 },
    )
    this.crewNotifier?.send(notices)

    return this.buildState(rosterRunId)
  }

  /* ── state ──────────────────────────────────────────────────────────────── */

  private async buildState(rosterRunId: string): Promise<FixPublishState> {
    const world = await this.loadWorld(this.db, rosterRunId)
    const [runRow, current, rows] = await Promise.all([
      this.db.roster_run.findUniqueOrThrow({ where: { id: rosterRunId }, select: { published_at: true } }),
      this.assignCrew.getRun(rosterRunId),
      this.db.rule_break.findMany({
        where: { roster_run_id: rosterRunId },
        select: BREAK_SELECT,
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      }),
    ])

    const closedFixed = rows.filter((row) => row.resolved_at !== null && row.resolution === 'fixed').map((row) => row.id)
    const trail = await this.swapTrail(closedFixed)

    const draft = current.rosterRun.status === 'draft'
    const breaks = groupSeatBreaks(inFlightOrder(rows, world.legs, world.pairingById)).map((group, index) =>
      this.toFixBreakRow(group[0], index + 1, world, trail, draft, group),
    )
    const uncovered = new Set(
      breaks.filter((item) => item.resolution === undefined && item.code === 'NO_LEGAL_CREW').flatMap((item) => item.legIds),
    )

    // Only the batch is shown: the pairings nobody crewed are for the next round and do not belong on this page.
    const inBatch = (legId: string): boolean => world.scope.has(world.legs.get(legId)?.pairingId ?? '')
    const remainingPairings = await this.remainingAfter(rosterRunId)

    return {
      rosterRun: { ...current.rosterRun, publishedAt: runRow.published_at === null ? null : runRow.published_at.toISOString() },
      assignments: current.assignments.filter((assignment) => inBatch(assignment.leg.legId)),
      breaks,
      publishChecks: this.publishChecks(world, breaks, current.rosterRun.status),
      uncoveredLegIds: [...uncovered],
      limits: world.pairings[0]?.limits ?? world.context.defaults,
      remainingPairings,
      notCrewed: current.rosterRun.status === 'draft' ? current.notCrewed : [],
      flightChanges: await this.flightChanges(world),
      cancellations: await this.cancellations(rosterRunId),
    }
  }

  /**
   * The cancellations `BuildPairingService.releaseCancelledFlights` handled for this run. It logs one system row per pairing with the
   * run's id in `before`, and nothing else in Feature 8 writes as the system, so those rows are the whole list.
   */
  private async cancellations(rosterRunId: string): Promise<CancellationRow[]> {
    const page = await this.adminConsole.listAudit({ source_feature: '8', actor_type: 'system', limit: 200 })
    return page.items
      .filter((item) => {
        const before = item.before as { rosterRunId?: unknown } | null
        return item.entity_type === 'pairing' && before?.rosterRunId === rosterRunId
      })
      .map((item) => ({ occurredAt: item.occurred_at, summary: item.summary ?? '', pairingRemoved: item.action === 'delete' }))
  }

  /**
   * The Feature 2 changes made to this batch's flights after each was paired, newest first. A change from before the pairing is already
   * in the flight's times, so it is not a reason for anything on this roster.
   */
  private async flightChanges(world: World): Promise<FlightChangeRow[]> {
    const legs = [...world.legs.values()].filter((leg) => world.scope.has(leg.pairingId))
    if (legs.length === 0) return []
    const byFlight = new Map(legs.map((leg) => [leg.flightId, leg]))
    const [paired, events] = await Promise.all([
      this.db.pairing_leg.findMany({ where: { id: { in: legs.map((leg) => leg.id) } }, select: { id: true, created_at: true } }),
      this.db.flight_event.findMany({
        where: { flight_id: { in: [...byFlight.keys()] }, type: { in: [...FLIGHT_CHANGE_TYPES] } },
        orderBy: { occurred_at: 'desc' },
        take: 200,
        select: {
          flight_id: true,
          type: true,
          delay_minutes: true,
          old_dep_at: true,
          new_dep_at: true,
          new_destination: true,
          old_aircraft_id: true,
          new_aircraft_id: true,
          disruption_reason_code: true,
          occurred_at: true,
        },
      }),
    ])
    const pairedAt = new Map(paired.map((row) => [row.id, row.created_at]))
    const recent = events.filter((event) => {
      const leg = byFlight.get(event.flight_id)
      const since = leg ? pairedAt.get(leg.id) : undefined
      return leg !== undefined && since !== undefined && event.occurred_at > since
    })
    const aircraftIds = [
      ...new Set(recent.flatMap((event) => [event.old_aircraft_id, event.new_aircraft_id]).filter((id): id is string => id !== null)),
    ]
    const tails = new Map(
      aircraftIds.length === 0
        ? []
        : (await this.db.aircraft.findMany({ where: { id: { in: aircraftIds } }, select: { id: true, tail_number: true } })).map((row) => [
            row.id,
            row.tail_number,
          ]),
    )
    return recent.map((event) => {
      const leg = byFlight.get(event.flight_id)!
      return {
        legId: leg.id,
        flightId: leg.flightId,
        pairingCode: leg.pairingCode,
        flightNumber: leg.flightNumber,
        serviceDate: leg.serviceDate,
        type: event.type as FlightChangeType,
        delayMinutes: event.delay_minutes,
        oldDepAt: event.old_dep_at === null ? null : event.old_dep_at.toISOString(),
        newDepAt: event.new_dep_at === null ? null : event.new_dep_at.toISOString(),
        newDestination: event.new_destination,
        fromAircraft: event.old_aircraft_id === null ? null : (tails.get(event.old_aircraft_id) ?? null),
        toAircraft: event.new_aircraft_id === null ? null : (tails.get(event.new_aircraft_id) ?? null),
        reasonCode: event.disruption_reason_code,
        occurredAt: event.occurred_at.toISOString(),
      }
    })
  }

  /** Pairings waiting in a draft run of the same base and window that was made after this run: what its publish left over. */
  private async remainingAfter(rosterRunId: string): Promise<number> {
    const run = await this.db.roster_run.findUnique({
      where: { id: rosterRunId },
      select: { status: true, base_airport: true, date_from: true, date_to: true, created_at: true },
    })
    if (!run || run.status !== 'published') return 0
    return this.db.roster_run_pairing.count({
      where: {
        roster_run: {
          status: 'draft',
          base_airport: run.base_airport,
          date_from: run.date_from,
          date_to: run.date_to,
          created_at: { gte: run.created_at },
        },
      },
    })
  }

  /**
   * When `pairingId` has crew on it and another pairing of the run does too, one of those others; otherwise null. Taking
   * everyone off the only crewed pairing would leave a run nobody is on, which the check judges in full again, so the
   * pairing could not leave this round that way.
   */
  private otherCrewedPairing(pairingId: string, world: World): string | null {
    const crewed = new Set(world.assignments.map((item) => item.pairingId))
    if (!crewed.has(pairingId)) return null
    return [...crewed].find((id) => id !== pairingId) ?? null
  }

  private toFixBreakRow(
    row: BreakDbRow,
    position: number,
    world: World,
    trail: Map<string, { summary: string; short: string }>,
    draft: boolean,
    /** The rows shown as this one item: the row itself, or every leg's row of one empty seat on the pairing. */
    group: readonly BreakDbRow[] = [row],
  ): FixBreakRow {
    const leg = world.legs.get(row.pairing_leg_id)
    const pairing = world.pairingById.get(row.pairing_id)
    const rule = row.rule as RuleCode
    const open = row.resolved_at === null
    const plan = this.planFor(row, world)
    const seatRole = plan.role ?? (row.role as SeatRole | null)
    const subject = row.crew_id ? world.crewById.get(row.crew_id) : undefined

    // An open empty seat covers the legs still short of it; a closed one, the legs it was raised on.
    const groupLegs = group.map((item) => world.legs.get(item.pairing_leg_id)).filter((item): item is Leg => item !== undefined)
    const seatLegs = open && rule === 'NO_LEGAL_CREW' && plan.mode === 'add' ? plan.scope : groupLegs
    const legs = seatLegs.length > 0 ? seatLegs : leg ? [leg] : []
    const several = legs.length > 1
    const flights = legs.map((item) => item.flightNumber)
    const removed =
      open && row.rule === 'NO_LEGAL_CREW' && row.role
        ? legs.map((item) => world.removed.get(`${item.id}|${row.role}`)).find((item) => item !== undefined)
        : undefined

    const count = (role: SeatRole, legId: string = row.pairing_leg_id): number =>
      world.assignments.filter((item) => item.legId === legId && item.role === role).length
    const timeZone = world.context.timeZone

    const facts: RosterFactRow[] = [
      { label: 'Pairing', value: pairing?.code ?? '—' },
      several
        ? {
            label: 'Legs',
            value: legs
              .map((item) => `${item.flightNumber} ${item.origin} ➔ ${item.destination} · ${stamp(item.dep, timeZone)}`)
              .join(' · '),
          }
        : { label: 'Leg', value: legs[0] ? `${legs[0].origin} ➔ ${legs[0].destination} · ${stamp(legs[0].dep, timeZone)}` : '—' },
    ]
    if (removed) facts.push({ label: 'Came off', value: `${removed.name} · ${ROLE_LABEL[removed.role]} · ${removed.reason}` })
    if (subject)
      facts.push({ label: 'Crew member', value: `${shortName(subject)} · ${ROLE_LABEL[subject.role as SeatRole] ?? subject.role}` })
    if (row.rule === 'POLICE_MIN' && pairing) {
      facts.push({ label: 'Police on this leg', value: `${count('police')} of ${pairing.limits.minPoliceInternational}`, danger: open })
    }
    if (row.rule === 'NO_LEGAL_CREW' && row.role) {
      const role = row.role as SeatRole
      const need = (item: Leg) => (role === 'cabin_crew' ? item.cabinCrewRequired : 1)
      facts.push({
        label: ROLE_LABEL[role],
        value: several
          ? legs.map((item) => `${item.flightNumber} ${count(role, item.id)} of ${need(item)}`).join(' · ')
          : legs[0]
            ? `${count(role, legs[0].id)} of ${need(legs[0])}`
            : '—',
        danger: open,
      })
    }
    if (row.rule === 'NO_LOCAL_CREW' && leg) {
      facts.push({
        label: 'Local languages',
        value: leg.localLanguages.length > 0 ? leg.localLanguages.join(', ').toUpperCase() : 'none set',
        danger: open,
      })
    }
    const action = this.requiredAction(row, plan, subject, legs[0] ?? leg, this.seatsToFill(plan, world))
    const requiredAction = several && rule === 'NO_LEGAL_CREW' ? `${action} on ${flights.join(' and ')}` : action
    if (open) facts.push({ label: 'Needed', value: requiredAction, danger: true })

    // One sentence for an empty seat over several legs, rather than one per leg.
    const detail =
      several && rule === 'NO_LEGAL_CREW' && seatRole
        ? seatRole === 'cabin_crew'
          ? group.map((item) => item.detail).join(' ')
          : `No legal ${ROLE_NOUN[seatRole].one} on ${flights.join(' and ')}.`
        : row.detail

    return {
      id: row.id,
      code: rule,
      title: removed ? 'SICK CALL' : rule,
      severity: COMPANY_RULES.has(row.rule) ? 'company' : 'law',
      position,
      pairingId: row.pairing_id,
      pairingCode: pairing?.code ?? '',
      legId: row.pairing_leg_id,
      legIds: legs.map((item) => item.id),
      flightNumber: several ? flights.join(' + ') : (legs[0]?.flightNumber ?? ''),
      flights: (rule === 'DUTY_LIMIT' && leg && pairing ? this.dutyFrom(leg, pairing) : legs).map((item) => ({
        flightId: item.flightId,
        flightNumber: item.flightNumber,
      })),
      context: `${pairing?.code ?? ''} · ${legs.map((item) => `${item.flightNumber} ${item.origin} ➔ ${item.destination}`).join(', ')}`,
      explanation: detail,
      requiredAction,
      shortDetail: detail,
      seatRole,
      subjectId: row.crew_id ?? undefined,
      removed,
      facts,
      replacement: open ? this.replacementSet(plan, world) : undefined,
      resolution: open ? undefined : this.resolutionFor(row, rule, seatRole, trail),
      canMoveToNextRound: open && draft && this.otherCrewedPairing(row.pairing_id, world) !== null,
    }
  }

  private resolutionFor(
    row: BreakDbRow,
    rule: RuleCode,
    seatRole: SeatRole | null,
    trail: Map<string, { summary: string; short: string }>,
  ): ResolutionRow {
    if (row.resolution === 'overridden') {
      const reason = row.override_reason ?? ''
      return {
        kind: 'overridden',
        summary: `Reason: ${reason.charAt(0).toLowerCase()}${reason.slice(1)}`,
        short: 'reason logged',
        reason,
        banner: `${rule} overridden · "${reason}${reason.endsWith('.') ? '' : '.'}" Saved to the audit log (Feature 15).`,
      }
    }
    const swapped = trail.get(row.id)
    return {
      kind: 'fixed',
      summary: swapped?.summary ?? 'Re-checked: this rule now passes',
      short: swapped?.short ?? (seatRole ? CLOSED_VERB[seatRole] : 'fixed'),
      banner: swapped
        ? `${rule} fixed · ${swapped.summary}. Re-checked: this rule passes.`
        : `${rule} fixed · re-checked: this rule now passes.`,
    }
  }

  private requiredAction(row: BreakDbRow, plan: Plan, subject: CrewDbRow | undefined, leg: Leg | undefined, seats: number): string {
    switch (row.rule) {
      case 'POLICE_MIN':
        return `Add ${seats} police ${seats === 1 ? 'officer' : 'officers'}`
      case 'POLICE_NO_SEAT':
        return 'Find the police a front aisle seat, then override with a reason'
      case 'NO_LOCAL_CREW':
        return plan.languages.length > 0
          ? `Add 1 cabin crew who speaks ${plan.languages.join(' or ').toUpperCase()}`
          : 'Set local languages in Setup rules'
      case 'NO_LEGAL_CREW': {
        const role = (row.role as SeatRole | null) ?? 'captain'
        return `Add ${seats} ${ROLE_LABEL[role].toLowerCase()}${role === 'cabin_crew' && leg ? ` (${leg.cabinCrewRequired} on this leg)` : ''}`
      }
      case 'DUTY_LIMIT':
        return 'Move the flight, or rebuild the pairing'
      default:
        return subject ? `Replace ${shortName(subject)}` : 'Replace the crew member'
    }
  }

  /** One row per pairing in the run, for the table above the publish button. */
  private publishChecks(world: World, breaks: FixBreakRow[], status: 'draft' | 'published'): PublishCheckRow[] {
    return world.pairings
      .filter((pairing) => world.scope.has(pairing.id))
      .map((pairing) => {
        const first = pairing.legs[0]
        const route = first ? [first.origin, ...pairing.legs.map((leg) => leg.destination)].join(' → ') : pairing.code
        const open = breaks.filter((item) => item.pairingId === pairing.id && item.resolution === undefined)
        const seat = open.find((item) => item.code === 'NO_LEGAL_CREW')
        const detail =
          open.length === 0 ? `${route} · all checks clear` : `${route} · ${open[0].flightNumber} ${open[0].shortDetail} (${open[0].code})`
        return {
          pairingId: pairing.code,
          dateLabel: first ? stamp(first.dep, world.context.timeZone).split(',')[0] : '—',
          base: world.base,
          detail,
          status: seat ? 'Not covered' : open.length > 0 ? 'Rule break' : status === 'published' ? 'Published ✓' : 'Ready to publish',
          tone: open.length > 0 ? 'bad' : 'good',
        }
      })
  }

  /* ── replacement ────────────────────────────────────────────────────────── */

  /** How this break can be closed by changing who is on the roster. */
  private planFor(row: BreakDbRow, world: World): Plan {
    const none = (blockedNote: string): Plan => ({ mode: 'none', role: null, scope: [], languages: [], blockedNote })
    const leg = world.legs.get(row.pairing_leg_id)
    const pairing = world.pairingById.get(row.pairing_id)
    if (!leg || !pairing) return none('This leg is no longer in the run.')

    if (row.rule === 'NO_LEGAL_CREW' && row.role) {
      // One crew flies every leg of a pairing, so an empty seat is filled on every leg of it that is short, in one go.
      const role = row.role as SeatRole
      const limits = this.limitsOf(leg, world)
      const short = limits ? pairing.legs.filter((item) => this.seatGap(role, item, limits, world) > 0) : []
      return { mode: 'add', role, scope: short.length > 0 ? short : [leg], languages: [] }
    }
    if (row.rule === 'POLICE_MIN') return { mode: 'add', role: 'police', scope: [leg], languages: [] }
    if (row.rule === 'POLICE_NO_SEAT') {
      // Adding an officer needs one more seat, and Feature 3 owns the seats, so no swap here can close this.
      return none(
        'There are fewer free front aisle seats than police on this flight, and no crew swap frees a seat. Arrange the seats with Seat & Booking, then close this item with an override and say where the police sit. It also closes by itself on re-check once enough seats are free.',
      )
    }

    if (row.rule === 'NO_LOCAL_CREW') {
      if (leg.localLanguages.length === 0) {
        return none(`No local languages are set for ${leg.destinationCountry.toUpperCase()}. Add them in Setup rules, then re-check.`)
      }
      const cabin = world.assignments.filter((item) => item.legId === leg.id && item.role === 'cabin_crew').length
      return {
        mode: cabin < leg.cabinCrewRequired ? 'add' : 'replace-non-speaker',
        role: 'cabin_crew',
        scope: [leg],
        languages: [...leg.localLanguages],
      }
    }

    if (PERSON_RULES.has(row.rule) && row.crew_id) {
      const mine = world.assignments.filter((item) => item.crewId === row.crew_id && item.pairingId === row.pairing_id)
      const role = mine.find((item) => item.legId === row.pairing_leg_id)?.role ?? mine[0]?.role
      if (!role) return none('That crew member is already off this pairing, so there is nothing left to swap. Re-check the roster.')
      const scope = pairing.legs.filter((item) => mine.some((assignment) => assignment.legId === item.id))
      return { mode: 'replace-subject', role, scope, subjectId: row.crew_id, languages: [] }
    }

    if (row.rule === 'DUTY_LIMIT') {
      return none(
        'The duty is too long, and no swap changes how long it is. It closes by itself once Flight Scheduling moves the flight so the duty fits again. Or delete the pairing in Build pairings and build it again.',
      )
    }
    return none(
      'This rule is about the pairing itself, not a person, so a swap cannot close it. Delete the pairing in Build pairings and build it again.',
    )
  }

  /**
   * The assignments a swap takes off the roster.
   *
   * Swapping out a person takes that person off. Closing `NO_LOCAL_CREW` takes **one** cabin crew member who does
   * not speak the language off each leg, which is what the page says, so the cabin keeps its size: one comes off,
   * the speaker goes on. They are picked by name so the same swap always lets the same person go.
   */
  private leavingRows(plan: Plan, world: World): ActiveAssignment[] {
    const scopeIds = new Set(plan.scope.map((leg) => leg.id))
    const onScope = world.assignments.filter((row) => scopeIds.has(row.legId))

    if (plan.mode === 'replace-subject') return onScope.filter((row) => row.crewId === plan.subjectId)
    if (plan.mode !== 'replace-non-speaker') return []

    const nameOf = (row: ActiveAssignment) => {
      const member = world.crewById.get(row.crewId)
      return member ? `${member.last_name} ${member.first_name}` : ''
    }
    const nonSpeakers = onScope
      .filter((row) => {
        const member = world.crewById.get(row.crewId)
        return row.role === 'cabin_crew' && !!member && !plan.languages.some((language) => member.languages.includes(language))
      })
      .sort((a, b) => nameOf(a).localeCompare(nameOf(b)) || a.id.localeCompare(b.id))

    const onePerLeg = new Map<string, ActiveAssignment>()
    for (const row of nonSpeakers) if (!onePerLeg.has(row.legId)) onePerLeg.set(row.legId, row)
    return [...onePerLeg.values()]
  }

  /**
   * How many seats a swap in `add` mode has to fill: the cabin crew or police the leg is short, not just one. A seat that
   * must be a local-language speaker, or any one-person seat, is one.
   */
  private seatsToFill(plan: Plan, world: World): number {
    if (plan.languages.length > 0) return 1
    return Math.max(1, this.shortfall(plan, world) ?? 1)
  }

  /**
   * For a swap in `add` mode, how many more people of the plan's role the leg needs right now; zero or less means the
   * seat has been filled since the break was raised. `null` when the swap replaces someone, so no seat count applies.
   */
  private shortfall(plan: Plan, world: World): number | null {
    const leg = plan.scope[0]
    const role = plan.role
    if (plan.mode !== 'add' || role === null || !leg) return null
    const limits = this.limitsOf(leg, world)
    if (!limits) return null
    // The most any leg in scope is short: each person added goes on every one of them.
    return Math.max(...plan.scope.map((item) => this.seatGap(role, item, limits, world)))
  }

  /** The limits of the pairing a leg belongs to. */
  /** The duty that starts with `first`: it and the legs after it, up to the first rest long enough to end a duty. */
  private dutyFrom(first: Leg, pairing: RunPairing): Leg[] {
    const { limits } = pairing
    const legs = [...pairing.legs].sort((a, b) => a.dep.getTime() - b.dep.getTime())
    const duty: Leg[] = []
    for (const leg of legs.slice(
      Math.max(
        0,
        legs.findIndex((item) => item.id === first.id),
      ),
    )) {
      const previous = duty[duty.length - 1]
      if (previous && isRestBetween(previous.arr, leg.dep, limits.reportMinutes, limits.releaseMinutes, limits.minRestHours)) break
      duty.push(leg)
    }
    return duty
  }

  private limitsOf(leg: Leg, world: World): RunPairing['limits'] | undefined {
    return world.pairings.find((pairing) => pairing.id === leg.pairingId)?.limits
  }

  /** How many more people of `role` one leg needs right now; zero or less once it is full. */
  private seatGap(role: SeatRole, leg: Leg, limits: RunPairing['limits'], world: World): number {
    const need = role === 'cabin_crew' ? leg.cabinCrewRequired : role === 'police' ? limits.minPoliceInternational : 1
    const have = world.assignments.filter((item) => item.legId === leg.id && item.role === role).length
    return need - have
  }

  private replacementSet(plan: Plan, world: World): ReplacementSetRow {
    const role = plan.role
    if (plan.mode === 'none' || role === null) {
      return {
        availableLabel: 'Nobody can be offered',
        allowedCount: 0,
        seatsToFill: 0,
        instruction: '',
        blockedNote: plan.blockedNote,
        candidates: [],
      }
    }

    const scopeIds = new Set(plan.scope.map((leg) => leg.id))
    const taken = new Set(world.assignments.filter((item) => scopeIds.has(item.legId)).map((item) => item.crewId))
    // Police fly as passengers, so the aircraft does not matter, but one who speaks a language of the destination is offered
    // first (and so picked by default). A preference, never a requirement: the others stay allowed. A leg flying home to the
    // base's country does not count, since every officer based there speaks its language.
    const preferred = role === 'police' ? abroadLanguages(plan.scope, world.context.airportCountry.get(world.base)) : []
    const speaksPreferred = (candidate: ReplacementCandidateRow) =>
      preferred.some((language) => candidate.member.languages.includes(language))
    const candidates = world.pool
      .filter((member) => member.role === role && member.id !== plan.subjectId && !taken.has(member.id))
      .map((member) => this.candidateFor(member, plan, world))
      .sort(
        (a, b) =>
          Number(b.allowed) - Number(a.allowed) ||
          Number(speaksPreferred(b)) - Number(speaksPreferred(a)) ||
          a.member.fullName.localeCompare(b.member.fullName),
      )

    const allowed = candidates.filter((candidate) => candidate.allowed).length
    const flight = plan.scope[0]?.flightNumber ?? 'this leg'
    const speakers = plan.languages.join(' or ').toUpperCase()
    return {
      availableLabel: `${allowed} legal ${allowed === 1 ? ROLE_NOUN[role].one : ROLE_NOUN[role].many} available`,
      allowedCount: allowed,
      seatsToFill: this.seatsToFill(plan, world),
      instruction:
        (plan.mode === 'replace-subject'
          ? `Swap a legal ${ROLE_LABEL[role].toLowerCase()} onto ${plan.scope.length > 1 ? 'this pairing' : flight}. Everyone else stays.`
          : plan.mode === 'replace-non-speaker'
            ? `Swap a ${speakers}-speaking cabin crew member onto ${flight}. One cabin crew member who does not speak it comes off.`
            : `Add a legal ${ROLE_LABEL[role].toLowerCase()} to ${flight}. Everyone else stays.`) +
        (preferred.length > 0 ? ` Officers who speak ${preferred.join(' or ').toUpperCase()} are listed first.` : ''),
      blockedNote:
        allowed === 0
          ? `Every ${ROLE_LABEL[role].toLowerCase()} at ${world.base} fails at least one rule for ${flight}, so nobody can be added.`
          : undefined,
      candidates,
    }
  }

  /** One person against every rule that decides whether they may take the seat. */
  private candidateFor(member: CrewDbRow, plan: Plan, world: World): ReplacementCandidateRow {
    const scope = plan.scope
    const limits = world.pairings.find((pairing) => pairing.id === scope[0]?.pairingId)?.limits ?? world.context.defaults
    const scopeIds = new Set(scope.map((leg) => leg.id))
    const others = (world.busy.get(member.id) ?? []).filter((item) => !scopeIds.has(item.legId))
    // Their other legs on this same pairing are the same duty, flown by the same crew: the wait between an outbound and its
    // return is not rest, and it is no clash. Rest and overlap are judged against their other pairings only.
    const scopePairings = new Set(scope.map((leg) => leg.pairingId))
    const elsewhere = others.filter((item) => !scopePairings.has(item.pairingId))
    const checks: CandidateCheckRow[] = []

    const lastDate = scope.reduce((latest, leg) => (leg.serviceDate > latest ? leg.serviceDate : latest), '')
    const model = scope[0]?.aircraftType ?? ''
    const role = member.role as SeatRole
    const isPilot = role === 'captain' || role === 'first_officer'
    // A sick call leaves the seat empty with no subject, so the person who came off has to be ruled out here.
    const cameOff = scope.some((leg) => world.removed.get(`${leg.id}|${member.role}`)?.crewId === member.id)
    // The picker already filters on both, so these only bite when a swap is asked for directly: the seat is the
    // plan's role, and nobody takes a second seat on a leg they are already crewed on.
    const alreadyOnLeg = world.assignments.some((item) => scopeIds.has(item.legId) && item.crewId === member.id)
    let eligible: string | undefined
    if (plan.role !== null && member.role !== plan.role) {
      eligible = `${shortName(member)} is ${ROLE_NOUN[member.role as SeatRole].one}, not ${ROLE_NOUN[plan.role].one}.`
    } else if (alreadyOnLeg) {
      eligible = `${shortName(member)} is already crewed on this flight.`
    } else if (cameOff) {
      eligible = `${shortName(member)} came off this seat and cannot cover it.`
    } else if (isoDate(member.licence_expires_on) < lastDate) {
      eligible = `Licence expires ${isoDate(member.licence_expires_on)}, before ${lastDate}.`
    } else if (isPilot && scope.some((leg) => leg.aircraftType !== member.fleet_aircraft_type)) {
      // Only pilots are tied to an aircraft type; cabin crew and police work on any of them.
      eligible = `Flies the ${member.fleet_aircraft_type}, but this flight is a ${model}.`
    } else if (
      isPilot &&
      !member.crew_certification.some((cert) =>
        scope.every((leg) => cert.aircraft_type === leg.aircraftType && isoDate(cert.expires_on) >= leg.serviceDate),
      )
    ) {
      eligible = `No valid ${model} type rating on ${lastDate}.`
    }
    checks.push({ label: 'Qualified', ok: eligible === undefined, reason: eligible })

    if (plan.languages.length > 0) {
      const speaks = plan.languages.some((language) => member.languages.includes(language))
      checks.push({
        label: `Speaks ${plan.languages.join('/').toUpperCase()}`,
        ok: speaks,
        reason: speaks ? undefined : `Does not speak ${plan.languages.join(' or ').toUpperCase()}.`,
      })
    }

    const start = Math.min(...scope.map((leg) => leg.dep.getTime())) - limits.reportMinutes * 60_000
    const end = Math.max(...scope.map((leg) => leg.arr.getTime())) + limits.releaseMinutes * 60_000
    let gap = Number.POSITIVE_INFINITY
    for (const other of elsewhere) {
      const otherStart = other.dep.getTime() - limits.reportMinutes * 60_000
      const otherEnd = other.arr.getTime() + limits.releaseMinutes * 60_000
      gap = Math.min(gap, otherEnd <= start ? start - otherEnd : otherStart >= end ? otherStart - end : 0)
    }
    const restHours = Math.round((gap / HOUR) * 10) / 10
    const restOk = !Number.isFinite(gap) || restHours >= limits.minRestHours
    checks.push({
      label: Number.isFinite(gap) ? `Rest ${restHours} h` : 'Rest clear',
      ok: restOk,
      reason: restOk
        ? undefined
        : `Only ${restHours} h rest between duties; the minimum is ${limits.minRestHours} h (rule ${RULE_NUMBER.REST_SHORT}).`,
    })

    const block = scope.reduce((total, leg) => total + (leg.arr.getTime() - leg.dep.getTime()), 0)
    const flown = others
      .filter((other) => other.dep.getTime() > end - 28 * DAY && other.dep.getTime() <= end)
      .reduce((total, other) => total + (other.arr.getTime() - other.dep.getTime()), 0)
    const hours = Math.round(((flown + block) / HOUR) * 10) / 10
    const hoursOk = hours <= limits.maxFlightHours28d
    checks.push({
      label: `${hours} / ${limits.maxFlightHours28d} h`,
      ok: hoursOk,
      reason: hoursOk ? undefined : `Would exceed ${limits.maxFlightHours28d} flight hours in 28 days (rule ${RULE_NUMBER.HOURS_28D}).`,
    })

    const clash = elsewhere.find((other) => scope.some((leg) => other.dep < leg.arr && leg.dep < other.arr))
    // Another pairing is one block for them, so a night away inside it counts as busy even when no two flights meet.
    const inside = clash
      ? undefined
      : elsewhere.find(
          (other) =>
            other.blockDep.getTime() - limits.reportMinutes * 60_000 < end &&
            start < other.blockArr.getTime() + limits.releaseMinutes * 60_000,
        )
    // No two flights meet, but the duty on the other pairing (report to release) runs into this one's: say so with the
    // times, rather than naming one of its flights as if it were in the air at the same time.
    const timeZone = world.context.timeZone
    const dutyClash = inside
      ? `On duty for ${inside.pairingCode} from ${stamp(new Date(inside.blockDep.getTime() - limits.reportMinutes * 60_000), timeZone)} to ` +
        `${stamp(new Date(inside.blockArr.getTime() + limits.releaseMinutes * 60_000), timeZone)}, which runs into this duty ` +
        `(${stamp(new Date(start), timeZone)} to ${stamp(new Date(end), timeZone)}) (rule ${RULE_NUMBER.OVERLAP}).`
      : undefined
    const overlapOk = clash === undefined && inside === undefined
    checks.push({
      // A failed chip reads as what is wrong, not as a claim that sits next to its own contradiction.
      label: overlapOk ? 'No overlap' : 'Overlap',
      ok: overlapOk,
      reason: clash ? `Overlaps ${clash.flightNumber} on ${clash.pairingCode} (rule ${RULE_NUMBER.OVERLAP}).` : dutyClash,
    })

    return {
      member: {
        id: member.id,
        name: shortName(member),
        fullName: `${member.first_name} ${member.last_name}`,
        role,
        languages: member.languages,
      },
      checks,
      allowed: checks.every((check) => check.ok),
    }
  }

  /* ── loading ────────────────────────────────────────────────────────────── */

  /** Everything the page and the candidate rules read, in a handful of queries. */
  private async loadWorld(client: Prisma.TransactionClient, rosterRunId: string): Promise<World> {
    const { run, pairings, context } = await this.assignCrew.loadRun(rosterRunId, client)
    const scope = await this.assignCrew.scopeIds(rosterRunId, client)
    const legs = new Map(pairings.flatMap((pairing) => pairing.legs.map((leg) => [leg.id, leg] as const)))
    const pairingIds = pairings.map((pairing) => pairing.id)

    const deps = [...legs.values()].map((leg) => leg.dep.getTime())
    const from = new Date((deps.length > 0 ? Math.min(...deps) : this.clock.now().getTime()) - 28 * DAY)
    const to = new Date((deps.length > 0 ? Math.max(...deps) : this.clock.now().getTime()) + 3 * DAY)

    const pool = await client.crew.findMany({
      where: { deleted_at: null, base_airport: run.base_airport },
      select: CREW_SELECT,
      orderBy: [{ last_name: 'asc' }, { first_name: 'asc' }],
    })

    const [active, history, off] = await Promise.all([
      client.pairing_leg_assignment.findMany({
        where: { pairing_id: { in: pairingIds }, unassigned_at: null },
        select: { id: true, crew_id: true, pairing_id: true, pairing_leg_id: true, role: true, crew: { select: CREW_SELECT } },
      }),
      client.pairing_leg_assignment.findMany({
        where: {
          crew_id: { in: pool.map((member) => member.id) },
          unassigned_at: null,
          pairing_leg: { flight: { dep_at: { gte: from, lte: to } } },
        },
        select: {
          crew_id: true,
          pairing_id: true,
          pairing_leg_id: true,
          pairing_leg: {
            select: { pairing: { select: { code: true } }, flight: { select: { flight_number: true, dep_at: true, arr_at: true } } },
          },
        },
      }),
      client.pairing_leg_assignment.findMany({
        where: { pairing_id: { in: pairingIds }, unassigned_at: { not: null } },
        select: {
          pairing_leg_id: true,
          crew_id: true,
          role: true,
          reason: true,
          unassigned_at: true,
          crew: { select: { first_name: true, last_name: true } },
        },
        orderBy: { unassigned_at: 'desc' },
      }),
    ])

    const crewById = new Map(pool.map((member) => [member.id, member]))
    for (const row of active) crewById.set(row.crew_id, row.crew)

    const blocks = new Map<string, { dep: Date; arr: Date }>()
    for (const row of history) {
      const key = `${row.crew_id}|${row.pairing_id}`
      const { dep_at: dep, arr_at: arr } = row.pairing_leg.flight
      const block = blocks.get(key)
      blocks.set(key, { dep: block && block.dep < dep ? block.dep : dep, arr: block && block.arr > arr ? block.arr : arr })
    }
    const busy = new Map<string, BusyLeg[]>()
    for (const row of history) {
      const block = blocks.get(`${row.crew_id}|${row.pairing_id}`)!
      const entry = {
        legId: row.pairing_leg_id,
        pairingId: row.pairing_id,
        pairingCode: row.pairing_leg.pairing.code,
        flightNumber: row.pairing_leg.flight.flight_number,
        dep: row.pairing_leg.flight.dep_at,
        arr: row.pairing_leg.flight.arr_at,
        blockDep: block.dep,
        blockArr: block.arr,
      }
      busy.set(row.crew_id, [...(busy.get(row.crew_id) ?? []), entry])
    }

    const removed = new Map<string, RemovedMemberRow>()
    for (const row of off) {
      const key = `${row.pairing_leg_id}|${row.role}`
      if (removed.has(key) || (row.reason ?? '').startsWith(SWAP_REASON)) continue
      removed.set(key, { crewId: row.crew_id, name: shortName(row.crew), role: row.role as SeatRole, reason: row.reason ?? 'Removed' })
    }

    return {
      base: run.base_airport,
      pairings,
      context,
      legs,
      pairingById: new Map(pairings.map((pairing) => [pairing.id, pairing])),
      assignments: active.map((row) => ({
        id: row.id,
        crewId: row.crew_id,
        pairingId: row.pairing_id,
        legId: row.pairing_leg_id,
        role: row.role as SeatRole,
      })),
      scope,
      pool,
      crewById,
      busy,
      removed,
    }
  }

  /** What each closed-by-swap break was closed with, read back from the audit log. */
  private async swapTrail(breakIds: string[]): Promise<Map<string, { summary: string; short: string }>> {
    const trail = new Map<string, { summary: string; short: string }>()
    if (breakIds.length === 0) return trail
    const rows = await this.db.audit_log.findMany({
      where: { source_feature: '8', entity_type: 'rule_break', entity_id: { in: breakIds }, action: 'update' },
      select: { entity_id: true, summary: true, after: true },
      orderBy: { occurred_at: 'desc' },
    })
    for (const row of rows) {
      if (row.entity_id === null || trail.has(row.entity_id)) continue
      const after = row.after as { resolution?: string; short?: string } | null
      if (after?.resolution !== 'swap') continue
      trail.set(row.entity_id, { summary: row.summary ?? 'Swapped', short: after.short ?? 'swapped' })
    }
    return trail
  }

  /**
   * The open break a swap acts on, or `null` when there is none. A grouped empty-seat item is named by its first leg's break,
   * which closes as soon as that leg is full while other legs of the pairing can still be short of the same role. A later
   * swap on the same item then goes to a break of the group that is still open, instead of being refused.
   */
  private async openBreakFor(client: Prisma.TransactionClient, row: BreakDbRow): Promise<BreakDbRow | null> {
    const current = await client.rule_break.findUnique({ where: { id: row.id }, select: BREAK_SELECT })
    if (current && current.resolved_at === null) return current
    if (row.rule !== 'NO_LEGAL_CREW' || !row.role) return null
    return client.rule_break.findFirst({
      where: { roster_run_id: row.roster_run_id, pairing_id: row.pairing_id, rule: 'NO_LEGAL_CREW', role: row.role, resolved_at: null },
      select: BREAK_SELECT,
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
    })
  }

  private async readBreak(breakId: string): Promise<BreakDbRow> {
    const row = await this.db.rule_break.findUnique({ where: { id: breakId }, select: BREAK_SELECT })
    if (!row) throw new NotFoundException(`Break ${breakId} was not found`)
    return row
  }
}

/**
 * One item per empty seat on a pairing. The check stores `NO_LEGAL_CREW` per leg, which the roster tables read leg by leg,
 * but one crew flies the whole pairing, so the legs of one pairing short of one role are fixed together and shown as one
 * item. Closed ones are grouped only with those closed at the same moment. Every other break stays one item. The first row
 * of a group (in the order given) is the one the item is named and acted on by.
 */
export function groupSeatBreaks<
  T extends { id: string; rule: string; role: string | null; pairing_id: string; resolved_at: Date | null; resolution: string | null },
>(rows: readonly T[]): T[][] {
  const groups = new Map<string, T[]>()
  for (const row of rows) {
    const key =
      row.rule === 'NO_LEGAL_CREW' && row.role
        ? `seat|${row.pairing_id}|${row.role}|${row.resolved_at?.toISOString() ?? 'open'}|${row.resolution ?? ''}`
        : row.id
    groups.set(key, [...(groups.get(key) ?? []), row])
  }
  return [...groups.values()]
}

/**
 * Breaks in flight order: by departure, then pairing code (P-9 before P-10), so the breaks on one flight sit together.
 * Ties keep the order they were found in; a break whose leg is gone goes last.
 */
export function inFlightOrder<T extends { pairing_leg_id: string; pairing_id: string }>(
  rows: readonly T[],
  legs: ReadonlyMap<string, Pick<Leg, 'dep'>>,
  pairings: ReadonlyMap<string, Pick<RunPairing, 'code'>>,
): T[] {
  const depOf = (row: T): number => legs.get(row.pairing_leg_id)?.dep.getTime() ?? Number.MAX_SAFE_INTEGER
  const codeOf = (row: T): string => pairings.get(row.pairing_id)?.code ?? ''
  return [...rows].sort((a, b) => depOf(a) - depOf(b) || codeOf(a).localeCompare(codeOf(b), undefined, { numeric: true }))
}

function stamp(instant: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  })
    .format(instant)
    .replace('Sept', 'Sep')
}
