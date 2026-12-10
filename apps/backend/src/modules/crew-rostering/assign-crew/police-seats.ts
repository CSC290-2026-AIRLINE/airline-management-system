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
  /**
   * Free fee-free aisle seats near the front of economy, per flight. A flight Feature 3 cannot say for (no usable seat map for the
   * aircraft) is left out of the map.
   */
  freeSeats(flightIds: readonly string[]): Promise<Map<string, number>>
}

/** "Near the front" is the first rows of the economy cabin. A starting value, to confirm with Features 3 and 9. */
export const FRONT_ROWS = 5

interface SeatLike {
  column: string
  cabin: string
  type: string
  state: 'available' | 'held' | 'taken' | 'blocked'
  aisleBefore?: boolean
}

/**
 * Free aisle seats in the first `FRONT_ROWS` economy rows. Only `standard` seats count: business, extra-legroom and exit seats carry a
 * fee. The seat before an aisle has no flag of its own, so it is the one whose neighbour starts after one.
 */
export function countFreeFrontAisleSeats(rows: readonly { row: number; seats: readonly SeatLike[] }[]): number {
  const front = rows
    .filter((row) => row.seats.some((seat) => seat.cabin === 'economy'))
    .sort((a, b) => a.row - b.row)
    .slice(0, FRONT_ROWS)
  let free = 0
  for (const { seats } of front) {
    seats.forEach((seat, index) => {
      const nextStartsAfterAisle = seats[index + 1]?.aisleBefore === true
      const feeFree = seat.cabin === 'economy' && seat.type === 'standard'
      if (feeFree && seat.state === 'available' && (seat.aisleBefore === true || nextStartsAfterAisle)) free += 1
    })
  }
  return free
}

/** Feature 3 reports an unusable aircraft layout as a `BookingError`; anything else is a real failure and is passed on. */
const noUsableLayout = (error: unknown) => error instanceof Error && error.name === 'BookingError'

/** Feature 3's seat map, read through its exported `SEAT_MAP_PORT` and `seat_assignment`. Nothing is written. */
@Injectable()
export class Feature3PoliceSeats implements PoliceSeatSource {
  constructor(
    private readonly db: DbService,
    @Inject(SEAT_MAP_PORT) private readonly layouts: SeatMapPort,
  ) {}

  async freeSeats(flightIds: readonly string[]): Promise<Map<string, number>> {
    const ids = [...new Set(flightIds)]
    const out = new Map<string, number>()
    if (!ids.length) return out
    const [layouts, taken] = await Promise.all([
      Promise.all(
        ids.map((id) =>
          this.layouts.getSeatMap(id).catch((error: unknown) => {
            // An aircraft with no usable layout: nothing to judge, so no break is raised for it.
            if (noUsableLayout(error)) return null
            throw error
          }),
        ),
      ),
      this.db.seat_assignment.findMany({
        where: { flight_id: { in: ids }, status: { in: ['held', 'assigned'] } },
        select: { flight_id: true, seat_code: true, status: true },
      }),
    ])
    const states = new Map(
      taken.map((row) => [`${row.flight_id}:${row.seat_code}`, row.status === 'assigned' ? ('taken' as const) : ('held' as const)]),
    )
    ids.forEach((id, index) => {
      const layout = layouts[index]
      if (!layout) return
      out.set(
        id,
        countFreeFrontAisleSeats(
          layout.rows.map((row) => ({
            row: row.row,
            seats: row.seats.map((seat) => ({
              column: seat.column,
              cabin: seat.cabin,
              type: seat.type,
              aisleBefore: seat.aisleBefore,
              state: seat.blocked ? ('blocked' as const) : (states.get(`${id}:${seat.seatCode}`) ?? ('available' as const)),
            })),
          })),
        ),
      )
    })
    return out
  }
}
