import { Injectable } from '@nestjs/common'
import type { Prisma } from '@backend/db/generated/prisma/client'
import { ScreeningCheckService } from './screening-check.service'

export interface UpcomingPassengerFlight {
  passengerId: string
  flightId: string
  pnrId?: string
}
/** Narrows the pairs to one passenger, or to passengers who could match one watchlist entry. */
export interface UpcomingPassengerFlightScope {
  passengerId?: string
  entryId?: string
}
export abstract class BookingsPort {
  // F3b must return ALL active upcoming passenger-flight pairs, including checked-in
  // passengers and those without screening history. The transaction sees identity writes.
  abstract listUpcomingPassengerFlights(
    tx: Prisma.TransactionClient,
    now: Date,
    scope?: UpcomingPassengerFlightScope,
  ): Promise<UpcomingPassengerFlight[]>
}
@Injectable()
export class StubBookingsPort extends BookingsPort {
  listUpcomingPassengerFlights(): Promise<UpcomingPassengerFlight[]> {
    return Promise.resolve([])
  }
}

/**
 * Feature 3's live tickets read from its `booking_coupon` rows (one per passenger and flight), the way `DbScreeningBooking`
 * reads `booking`: Feature 3's module imports this one, so its providers cannot be injected here. A held or confirmed coupon
 * on an upcoming, non-cancelled flight is a pair, checked in or not. An entry scope keeps only passengers the matcher could
 * pair with that entry (same passport, or a name similarity of 0.5 either way round), so adding one entry does not run
 * a screening pass for every booked passenger inside the watchlist write.
 */
@Injectable()
export class DbBookingsPort extends BookingsPort {
  async listUpcomingPassengerFlights(tx: Prisma.TransactionClient, now: Date, scope: UpcomingPassengerFlightScope = {}) {
    const passengerId = scope.passengerId ?? null
    const entryId = scope.entryId ?? null
    const rows = await tx.$queryRaw<(UpcomingPassengerFlight & { dep_at: Date })[]>`
      SELECT DISTINCT c.passenger_id::text AS "passengerId", c.flight_id::text AS "flightId", c.booking_id::text AS "pnrId", f.dep_at
      FROM booking_coupon c
      JOIN flight f ON f.id = c.flight_id
      JOIN passenger p ON p.id = c.passenger_id
      WHERE c.status IN ('held', 'confirmed')
        AND f.status NOT IN ('cancelled', 'departed', 'arrived')
        AND f.dep_at > ${now}
        AND p.deleted_at IS NULL
        AND (${passengerId}::uuid IS NULL OR c.passenger_id = ${passengerId}::uuid)
        AND (${entryId}::uuid IS NULL OR EXISTS (
          SELECT 1 FROM watchlist_entry w
          WHERE w.id = ${entryId}::uuid AND w.status = 'active' AND (
            (w.passport_number = p.passport_number AND w.passport_number IS NOT NULL)
            OR similarity(name_key(p.first_name, p.last_name), name_key(w.first_name, w.last_name)) >= 0.5
            OR similarity(name_key(p.last_name, p.first_name), name_key(w.first_name, w.last_name)) >= 0.5
          )
        ))
      ORDER BY f.dep_at, "flightId", "passengerId"
    `
    return rows.map(({ passengerId, flightId, pnrId }) => ({ passengerId, flightId, pnrId }))
  }
}
@Injectable()
export class ScreeningRescreenService {
  constructor(
    private readonly bookings: BookingsPort,
    private readonly checks: ScreeningCheckService,
  ) {}

  async run(
    tx: Prisma.TransactionClient,
    now: Date,
    source: string,
    triggerPoint: 'new_entry' | 'entry_change' | 'identity_change',
    passengerId?: string,
    entryId?: string,
  ) {
    const pairs = await this.bookings.listUpcomingPassengerFlights(tx, now, { passengerId, entryId })
    const seen = new Set<string>()
    let runs = 0
    for (const pair of pairs) {
      if (passengerId && pair.passengerId !== passengerId) continue
      const key = pair.passengerId + ':' + pair.flightId + ':' + (pair.pnrId ?? '')
      if (seen.has(key)) continue
      seen.add(key)
      await this.checks.checkSystemInTransaction(tx, now, source, { ...pair, triggerPoint }, entryId)
      runs++
    }
    return { runs, bookingSource: this.bookings instanceof StubBookingsPort ? ('stub' as const) : ('connected' as const) }
  }
}
