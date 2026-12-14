import { Injectable } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import type { Tx } from './flight-event-writer'

// Storage for aircraft requests ("Request aircraft"), in the aircraft_request table.

export const AIRCRAFT_REQUESTS = Symbol('AIRCRAFT_REQUESTS')

export const OPEN_STATUSES = ['pending', 'offered'] as const
export const REQUEST_STATUSES = [...OPEN_STATUSES, 'accepted', 'rejected', 'cancelled', 'expired', 'consumed'] as const
export type RequestStatus = (typeof REQUEST_STATUSES)[number]

export interface AircraftRequestRow {
  id: string
  purpose: 'new_flight' | 'replacement'
  flight_id: string | null
  /** The flight's aircraft when a replacement was requested; a different one later cancels the request. */
  flight_aircraft_id: string | null
  route_id: string
  flight_number: string
  service_date: Date
  dep_at: Date
  arr_at: Date
  reason: string[]
  note: string | null
  status: RequestStatus
  offered_aircraft_id: string | null
  response_note: string | null
  requested_by: string
  requested_at: Date
  responded_by: string | null
  responded_at: Date | null
  /** The flight a new-flight request ended up as. */
  resulting_flight_id: string | null
  /** Who closed the request; empty when the backend did (expired, or the flight changed). */
  closed_by: string | null
  closed_at: Date | null
  updated_at: Date
}

export type NewAircraftRequest = Omit<
  AircraftRequestRow,
  | 'id'
  | 'status'
  | 'offered_aircraft_id'
  | 'response_note'
  | 'responded_by'
  | 'responded_at'
  | 'resulting_flight_id'
  | 'closed_by'
  | 'closed_at'
  | 'updated_at'
>

export interface RequestFilter {
  purpose?: AircraftRequestRow['purpose']
  status?: RequestStatus
  flight_number?: string
  service_date?: Date
  cursor?: string
  take: number
}

export interface ConsumingFlight {
  id: string
  flight_number: string
  service_date: Date
}

export interface AircraftRequestStore {
  find(id: string): Promise<AircraftRequestRow | null>
  /** Newest first. */
  list(filter: RequestFilter): Promise<AircraftRequestRow[]>
  /**
   * The stored request that blocks a new one for this flight number and date: pending or offered (the table allows one), or an
   * accepted new flight, which is still waiting to be confirmed.
   */
  findOpen(flightNumber: string, serviceDate: Date, tx: Tx): Promise<AircraftRequestRow | null>
  /** Throws a Prisma P2002 error when an open request already exists. */
  create(data: NewAircraftRequest, tx: Tx): Promise<AircraftRequestRow>
  /** Changes the row only while it still has status `from`; false when someone else changed it first. */
  update(id: string, from: RequestStatus, data: Partial<AircraftRequestRow>, tx?: Tx): Promise<boolean>
  /**
   * Closes the new-flight requests of a flight that was just confirmed, whichever aircraft it got: an accepted one is consumed, one
   * still pending or offered is cancelled.
   */
  consume(flight: ConsumingFlight, actorId: string, at: Date, tx: Tx): Promise<void>
}

@Injectable()
export class DbAircraftRequestStore implements AircraftRequestStore {
  constructor(private readonly db: DbService) {}

  async find(id: string) {
    return (await this.db.aircraft_request.findUnique({ where: { id } })) as AircraftRequestRow | null
  }

  async list({ status, purpose, flight_number, service_date, cursor, take }: RequestFilter) {
    // A stored pending, offered or accepted new-flight row may be shown as expired or cancelled, so those filters read them too.
    // An accepted replacement never changes, so it is left out rather than filling a page that is then filtered away.
    const stored =
      status === 'expired' || status === 'cancelled'
        ? { OR: [{ status: { in: [status, ...OPEN_STATUSES] } }, { status: 'accepted', purpose: 'new_flight' }] }
        : { status }
    return (await this.db.aircraft_request.findMany({
      where: { ...stored, purpose, flight_number, service_date },
      orderBy: [{ requested_at: 'desc' }, { id: 'desc' }],
      take,
      ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    })) as AircraftRequestRow[]
  }

  async findOpen(flightNumber: string, serviceDate: Date, tx: Tx) {
    return (await tx.aircraft_request.findFirst({
      where: {
        flight_number: flightNumber,
        service_date: serviceDate,
        OR: [{ status: { in: [...OPEN_STATUSES] } }, { status: 'accepted', purpose: 'new_flight' }],
      },
    })) as AircraftRequestRow | null
  }

  async create(data: NewAircraftRequest, tx: Tx) {
    return (await tx.aircraft_request.create({ data })) as AircraftRequestRow
  }

  async update(id: string, from: RequestStatus, data: Partial<AircraftRequestRow>, tx: Tx = this.db) {
    return (await tx.aircraft_request.updateMany({ where: { id, status: from }, data: { ...data, updated_at: new Date() } })).count === 1
  }

  async consume({ id, flight_number, service_date }: ConsumingFlight, actorId: string, at: Date, tx: Tx) {
    const ofFlight = { flight_number, service_date, purpose: 'new_flight' }
    const closed = { closed_by: actorId, closed_at: at, updated_at: at }
    await tx.aircraft_request.updateMany({
      where: { ...ofFlight, status: 'accepted' },
      data: { status: 'consumed', resulting_flight_id: id, ...closed },
    })
    // Still unanswered: the flight got its aircraft without them, and an open row would block the next request for this flight.
    await tx.aircraft_request.updateMany({
      where: { ...ofFlight, status: { in: [...OPEN_STATUSES] } },
      data: { status: 'cancelled', ...closed },
    })
  }
}
