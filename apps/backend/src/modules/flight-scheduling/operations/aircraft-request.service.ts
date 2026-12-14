import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import type { CreateAircraftRequestInput, RespondAircraftRequestInput } from '../dto/aircraft-request.dto'
import { assertFlightNumber } from '../flight-number'
import { formatLocal } from '../local-time'
import { parseDate, parseLimit, prismaCode, UUID } from '../pagination'
import { legOfFlight } from './aircraft-feasibility'
import { AircraftFeasibilityService, assertGatesPass, type FeasibilityCandidate } from './aircraft-feasibility.service'
import {
  AIRCRAFT_REQUESTS,
  type AircraftRequestRow,
  type AircraftRequestStore,
  type NewAircraftRequest,
  OPEN_STATUSES,
  REQUEST_STATUSES,
  type RequestStatus,
} from './aircraft-requests'
import { FLIGHT_CLOCK, type FlightClock } from './flight-clock'
import { FlightOperationsService, legOf } from './flight-operations.service'

const PURPOSES = ['new_flight', 'replacement']

export interface ListAircraftRequestsQueryDto {
  status?: string
  purpose?: string
  flight_number?: string
  service_date?: string
  cursor?: string
  limit?: string
}

const FLIGHT_SELECT = {
  id: true,
  route_id: true,
  flight_number: true,
  service_date: true,
  status: true,
  aircraft_id: true,
  scheduled_dep_at: true,
  dep_at: true,
  arr_at: true,
  actual_destination: true,
  route: { select: { origin: true, destination: true, distance_km: true } },
} as const

type CurrentFlight = { id: string; status: string; aircraft_id: string; dep_at: Date; arr_at: Date }

const isOpen = (status: RequestStatus) => (OPEN_STATUSES as readonly string[]).includes(status)

/**
 * The status a request has now. Nothing runs on a schedule: an open request is cancelled once its flight is cancelled or got
 * another aircraft some other way, and expired once the departure time has passed. A replacement follows the flight's current
 * times, so a retimed flight stays open and is checked again when the offer is accepted. An accepted new-flight request is still
 * waiting for its flight to be confirmed, so it expires too, and it is cancelled like an open one if the flight got saved without it.
 */
export function effectiveStatus(row: AircraftRequestRow, flight: CurrentFlight | null, now: Date): RequestStatus {
  const awaitingConfirm = row.status === 'accepted' && row.purpose === 'new_flight'
  if (!isOpen(row.status) && !awaitingConfirm) return row.status
  if (row.purpose === 'replacement') {
    if (!flight || flight.status === 'cancelled' || flight.aircraft_id !== row.flight_aircraft_id) return 'cancelled'
    return flight.dep_at <= now ? 'expired' : row.status
  }
  // Confirm closes the request itself, so this flight came from a seed or test tool.
  if (flight) return 'cancelled'
  return row.dep_at <= now ? 'expired' : row.status
}

/** "Request aircraft": a scheduler asks for an aircraft, a fleet controller offers one or rejects, the scheduler accepts. */
@Injectable()
export class AircraftRequestService {
  constructor(
    private readonly db: DbService,
    @Inject(AIRCRAFT_REQUESTS) private readonly store: AircraftRequestStore,
    private readonly feasibility: AircraftFeasibilityService,
    private readonly operations: FlightOperationsService,
    @Inject(FLIGHT_CLOCK) private readonly clock: FlightClock,
  ) {}

  async list(query: ListAircraftRequestsQueryDto) {
    const status = query.status as RequestStatus | undefined
    if (status !== undefined && !REQUEST_STATUSES.includes(status))
      throw new BadRequestException(`status must be one of ${REQUEST_STATUSES.join(', ')}`)
    if (query.purpose !== undefined && !PURPOSES.includes(query.purpose))
      throw new BadRequestException(`purpose must be one of ${PURPOSES.join(', ')}`)
    if (query.cursor !== undefined && !UUID.test(query.cursor)) throw new BadRequestException('cursor must be a UUID')
    const take = parseLimit(query.limit)
    // ponytail: expired and cancelled are worked out after the query, so a filtered page can be short, and a stale row is not
    // found under its new status until something stores it. Move the rule into the query if the list grows.
    const rows = await this.store.list({
      status,
      purpose: query.purpose as AircraftRequestRow['purpose'] | undefined,
      flight_number: query.flight_number?.trim().toUpperCase(),
      service_date: query.service_date === undefined ? undefined : parseDate(query.service_date, 'service_date'),
      cursor: query.cursor,
      take: take + 1,
    })
    const page = rows.slice(0, take)
    const data = (await this.present(page)).filter((r) => status === undefined || r.status === status)
    return { data, nextCursor: rows.length > take ? page[page.length - 1].id : null }
  }

  async get(id: string) {
    const [row] = await this.present([await this.load(id)])
    return row
  }

  async create(input: CreateAircraftRequestInput, actorId: string) {
    const data = input.flight_id ? await this.forReplacement(input.flight_id) : await this.forNewFlight(input.new_flight!)
    const row = await this.db
      .$transaction(async (tx) => {
        const open = await this.store.findOpen(data.flight_number, data.service_date, tx)
        if (open) {
          const now = effectiveStatus(open, await this.flightOf(open), this.clock.now())
          if (now === 'accepted') {
            const message = 'An aircraft request is already accepted for this flight; cancel it first'
            throw new ConflictException({ message, request_id: open.id })
          }
          if (isOpen(now)) {
            throw new ConflictException({ message: 'An aircraft request is already open for this flight', request_id: open.id })
          }
          // Stored first, so the stale row does not block the one-open-request index.
          await this.store.update(open.id, open.status, { status: now, closed_at: this.clock.now() }, tx)
        }
        return this.store.create(
          { ...data, reason: input.reason, note: input.note ?? null, requested_by: actorId, requested_at: this.clock.now() },
          tx,
        )
      })
      .catch((e: unknown) => {
        if (prismaCode(e) === 'P2002') throw new ConflictException('An aircraft request is already open for this flight')
        throw e
      })
    return this.get(row.id)
  }

  async respond(id: string, input: RespondAircraftRequestInput, actorId: string) {
    const row = await this.openRequest(id, ['pending'])
    const answered = { responded_by: actorId, responded_at: this.clock.now(), response_note: input.note ?? null }
    if (input.answer === 'reject') {
      await this.change(row, { status: 'rejected', ...answered, ...this.closed(actorId) })
    } else {
      // An offer reserves nothing: the gates run again when it is accepted.
      await this.assertCanFly(row, input.aircraft_id!)
      await this.change(row, { status: 'offered', offered_aircraft_id: input.aircraft_id!, ...answered })
    }
    return this.get(id)
  }

  /**
   * A replacement changes the flight's aircraft in the same transaction. A new flight has no row to change (its preview is lost on
   * reload), so it is only marked accepted; Generate flights fills the aircraft in and runs the gates again.
   */
  async accept(id: string, actorId: string) {
    const row = await this.openRequest(id, ['offered'])
    if (row.purpose === 'new_flight') {
      // Saved flights may have changed since the offer. Confirm runs the gates once more, under the aircraft lock.
      await this.assertCanFly(row, row.offered_aircraft_id!)
      // Stays open for Generate flights until confirm consumes it.
      await this.change(row, { status: 'accepted' })
    } else {
      await this.operations.run(
        row.flight_id!,
        async (tx, flight) => {
          if (flight.aircraft_id !== row.flight_aircraft_id) throw new ConflictException('The flight got another aircraft; request again')
          const result = await this.operations.applyAircraftChange(tx, flight, { aircraft_id: row.offered_aircraft_id! }, actorId)
          if (!(await this.store.update(row.id, 'offered', { status: 'accepted', ...this.closed(actorId) }, tx)))
            throw new ConflictException('The request was changed by someone else; reload and try again')
          return result
        },
        row.offered_aircraft_id!,
      )
    }
    return this.get(id)
  }

  async cancel(id: string, actorId: string) {
    const row = await this.openRequest(id, [...OPEN_STATUSES, 'accepted'])
    // An accepted replacement has already changed the flight's aircraft; an accepted new flight is not saved yet.
    if (row.status === 'accepted' && row.purpose !== 'new_flight') throw new ConflictException('The request is accepted')
    await this.change(row, { status: 'cancelled', ...this.closed(actorId) })
    return this.get(id)
  }

  private closed(actorId: string) {
    return { closed_by: actorId, closed_at: this.clock.now() }
  }

  private async load(id: string): Promise<AircraftRequestRow> {
    const row = UUID.test(id) ? await this.store.find(id) : null
    if (!row) throw new NotFoundException('Aircraft request not found')
    return row
  }

  private async openRequest(id: string, allowed: readonly RequestStatus[]) {
    const row = await this.load(id)
    const status = effectiveStatus(row, await this.flightOf(row), this.clock.now())
    if (!allowed.includes(status)) throw new ConflictException(`The request is ${status}`)
    return row
  }

  private async change(row: AircraftRequestRow, data: Partial<AircraftRequestRow>) {
    if (!(await this.store.update(row.id, row.status, data)))
      throw new ConflictException('The request was changed by someone else; reload and try again')
  }

  // A replacement's flight, or the one a new-flight request's number and date already belong to.
  private flightOf({ flight_id, flight_number, service_date }: AircraftRequestRow) {
    return flight_id
      ? this.db.flight.findUnique({ where: { id: flight_id }, select: FLIGHT_SELECT })
      : this.db.flight.findFirst({ where: { flight_number, service_date }, select: FLIGHT_SELECT })
  }

  // A replacement shows the flight's current times, not the ones it had when it was requested.
  private async present(rows: AircraftRequestRow[]) {
    const where = rows.map(({ flight_id, flight_number, service_date }) =>
      flight_id ? { id: flight_id } : { flight_number, service_date },
    )
    const flights = where.length ? await this.db.flight.findMany({ where: { OR: where }, select: FLIGHT_SELECT }) : []
    const byId = new Map(flights.map((f) => [f.id, f]))
    const numberAndDate = (f: { flight_number: string; service_date: Date }) => `${f.flight_number} ${f.service_date.toISOString()}`
    const byNumber = new Map(flights.map((f) => [numberAndDate(f), f]))
    return rows.map((row) => {
      const flight = (row.flight_id ? byId.get(row.flight_id) : byNumber.get(numberAndDate(row))) ?? null
      const times = row.flight_id && flight ? { dep_at: flight.dep_at, arr_at: flight.arr_at } : {}
      return { ...row, ...times, status: effectiveStatus(row, flight, this.clock.now()) }
    })
  }

  private async forReplacement(flightId: string): Promise<Omit<NewAircraftRequest, 'reason' | 'note' | 'requested_by' | 'requested_at'>> {
    const flight = await this.db.flight.findUnique({ where: { id: flightId }, select: FLIGHT_SELECT })
    if (!flight) throw new UnprocessableEntityException('flight_id does not match a flight')
    if (!['scheduled', 'delayed'].includes(flight.status) || flight.dep_at <= this.clock.now())
      throw new ConflictException(`Flight ${flight.flight_number} is ${flight.status} or has departed; it cannot get another aircraft`)
    return {
      purpose: 'replacement',
      flight_id: flight.id,
      flight_aircraft_id: flight.aircraft_id,
      route_id: flight.route_id,
      flight_number: flight.flight_number,
      service_date: flight.service_date,
      dep_at: flight.dep_at,
      arr_at: flight.arr_at,
    }
  }

  private async forNewFlight(
    input: NonNullable<CreateAircraftRequestInput['new_flight']>,
  ): Promise<Omit<NewAircraftRequest, 'reason' | 'note' | 'requested_by' | 'requested_at'>> {
    const route = await this.route(input.route_id)
    // The pattern only decides whether an older flight number is allowed; the request does not store it.
    const { pattern_id, ...flight } = input
    await assertFlightNumber(this.db, input.flight_number, pattern_id)
    if (input.dep_at <= this.clock.now()) throw new ConflictException('The departure time has passed')
    const localDate = formatLocal(input.dep_at, route.airport_route_originToairport.timezone).slice(0, 10)
    if (localDate !== input.service_date.toISOString().slice(0, 10))
      throw new UnprocessableEntityException(`service_date must be ${localDate}, the departure's local date at ${route.origin}`)
    if (await this.db.flight.count({ where: { flight_number: input.flight_number, service_date: input.service_date } }))
      throw new ConflictException(`flight ${input.flight_number} already exists on ${localDate}`)
    return { ...flight, purpose: 'new_flight', flight_id: null, flight_aircraft_id: null }
  }

  private async route(routeId: string) {
    const route = await this.db.route.findUnique({
      where: { id: routeId },
      select: {
        is_active: true,
        origin: true,
        destination: true,
        distance_km: true,
        airport_route_originToairport: { select: { timezone: true, is_active: true } },
        airport_route_destinationToairport: { select: { is_active: true } },
      },
    })
    // The same checks as confirm, so a request is never taken for a flight that cannot be saved.
    if (!route?.is_active) throw new UnprocessableEntityException('Route is unknown or not active')
    if (!route.airport_route_originToairport.is_active) throw new UnprocessableEntityException(`Airport ${route.origin} is not active`)
    if (!route.airport_route_destinationToairport.is_active)
      throw new UnprocessableEntityException(`Airport ${route.destination} is not active`)
    return route
  }

  private async assertCanFly(row: AircraftRequestRow, aircraftId: string) {
    let candidate: FeasibilityCandidate
    if (row.flight_id) {
      const flight = (await this.flightOf(row))!
      if (flight.aircraft_id === aircraftId) throw new UnprocessableEntityException('The flight already uses this aircraft')
      candidate = legOf({ ...flight, scheduled_arr_at: flight.arr_at })
    } else {
      const route = await this.route(row.route_id)
      candidate = {
        ...legOfFlight({ ...row, id: row.id, scheduled_dep_at: row.dep_at, actual_destination: null, route }),
        flightId: null,
        distanceKm: route.distance_km,
      }
    }
    // Congestion applies to a new movement only; changing the aircraft of a saved flight adds none.
    const report = await this.feasibility.checkAircraftFeasibility(aircraftId, candidate, this.db, { congestion: !row.flight_id })
    assertGatesPass(report, 'The aircraft cannot fly this flight')
  }
}
