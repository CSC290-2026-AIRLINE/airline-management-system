import { BadGatewayException, Injectable } from '@nestjs/common'
import type { Tx } from './flight-event-writer'

// Storage for aircraft requests ("Request aircraft"). The `aircraft_request` table does not exist yet: it waits for a
// migration, which goes through the Database Team. Until then the module binds MissingAircraftRequestStore, so every
// endpoint answers 502. Bind a Prisma-backed store here once the table exists; the service does not change.

export const AIRCRAFT_REQUESTS = Symbol('AIRCRAFT_REQUESTS')

export const OPEN_STATUSES = ['pending', 'offered'] as const
export const REQUEST_STATUSES = [...OPEN_STATUSES, 'accepted', 'rejected', 'cancelled', 'expired'] as const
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
}

export type NewAircraftRequest = Omit<
  AircraftRequestRow,
  'id' | 'status' | 'offered_aircraft_id' | 'response_note' | 'responded_by' | 'responded_at'
>

export interface RequestFilter {
  status?: RequestStatus
  flight_number?: string
  service_date?: Date
  cursor?: string
  take: number
}

export interface AircraftRequestStore {
  find(id: string): Promise<AircraftRequestRow | null>
  /** Newest first. */
  list(filter: RequestFilter): Promise<AircraftRequestRow[]>
  /** The stored pending or offered request of a flight number and date; the table allows one. */
  findOpen(flightNumber: string, serviceDate: Date, tx: Tx): Promise<AircraftRequestRow | null>
  /** Throws a Prisma P2002 error when an open request already exists. */
  create(data: NewAircraftRequest, tx: Tx): Promise<AircraftRequestRow>
  /** Changes the row only while it still has status `from`; false when someone else changed it first. */
  update(id: string, from: RequestStatus, data: Partial<AircraftRequestRow>, tx?: Tx): Promise<boolean>
}

@Injectable()
export class MissingAircraftRequestStore implements AircraftRequestStore {
  private missing(): Promise<never> {
    return Promise.reject(
      new BadGatewayException({
        message: 'Aircraft requests are not available yet: the aircraft_request table has not been created',
        pending: ['aircraft_request table (Database Team migration)'],
      }),
    )
  }

  find = () => this.missing()
  list = () => this.missing()
  findOpen = () => this.missing()
  create = () => this.missing()
  update = () => this.missing()
}
