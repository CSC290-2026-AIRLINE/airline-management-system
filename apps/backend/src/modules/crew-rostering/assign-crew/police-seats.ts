import { Inject, Injectable } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { SEAT_MAP_PORT, type SeatMapPort } from '@backend/modules/booking-pnr/contracts'

/**
 * Where police sit (docs/f8-g01.md: "2 per flight, in an aisle seat near the front with no extra fee"). Feature 3 owns the seats and
 * `seat_assignment` ties a seat to a booking coupon, so Feature 8 cannot reserve one without a schema change. It reads instead: is
 * there a free front aisle seat for each officer? Not enough is the company rule `POLICE_NO_SEAT`, which Ops can override with a reason.
 */
export const POLICE_SEATS = Symbol('POLICE_SEATS')

export interface PoliceSeatSource {
  /** Free aisle seats near the front of the aircraft, or `null` when Feature 3 cannot say (no seat map for the aircraft). */
  freeSeats(flightId: string): Promise<number | null>
}

/** "Near the front" is the first rows of the seat map. A starting value, to confirm with Features 3 and 9. */
export const FRONT_ROWS = 5

interface SeatLike {
  column: string
  state: 'available' | 'held' | 'taken' | 'blocked'
  aisleBefore?: boolean
}

/** Free seats next to an aisle in the first `FRONT_ROWS` rows. The seat before an aisle has no flag of its own, so it is the one whose neighbour starts after one. */
export function countFreeFrontAisleSeats(rows: readonly { row: number; seats: readonly SeatLike[] }[]): number {
  const front = [...rows].sort((a, b) => a.row - b.row).slice(0, FRONT_ROWS)
  let free = 0
  for (const { seats } of front) {
    seats.forEach((seat, index) => {
      const nextStartsAfterAisle = seats[index + 1]?.aisleBefore === true
      if (seat.state === 'available' && (seat.aisleBefore === true || nextStartsAfterAisle)) free += 1
    })
  }
  return free
}

/** Feature 3's seat map, read through its exported `SEAT_MAP_PORT` and `seat_assignment`. Nothing is written. */
@Injectable()
export class Feature3PoliceSeats implements PoliceSeatSource {
  constructor(
    private readonly db: DbService,
    @Inject(SEAT_MAP_PORT) private readonly layouts: SeatMapPort,
  ) {}

  async freeSeats(flightId: string): Promise<number | null> {
    try {
      const [layout, taken] = await Promise.all([
        this.layouts.getSeatMap(flightId),
        this.db.seat_assignment.findMany({
          where: { flight_id: flightId, status: { in: ['held', 'assigned'] } },
          select: { seat_code: true, status: true },
        }),
      ])
      const state = new Map(taken.map((row) => [row.seat_code, row.status === 'assigned' ? ('taken' as const) : ('held' as const)]))
      return countFreeFrontAisleSeats(
        layout.rows.map((row) => ({
          row: row.row,
          seats: row.seats.map((seat) => ({
            column: seat.column,
            aisleBefore: seat.aisleBefore,
            state: seat.blocked ? ('blocked' as const) : (state.get(seat.seatCode) ?? ('available' as const)),
          })),
        })),
      )
    } catch {
      // An aircraft with no usable layout (Feature 3 says so with a BookingError): nothing to judge, so no break is raised.
      return null
    }
  }
}
