import { Inject, Injectable } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import type { Prisma } from '@backend/db/generated/prisma/client'
import type { Cabin, SeatLock, SeatMap, SeatStatus, SeatType } from '../api-types'
import { CheckInError } from '../errors'
import type { Numeric } from '../store/prisma-mappers'
import { seatList } from '../domain/seat-list'
import type { LayoutSeat } from '../domain/seat-list'
import { CLOCK, SEAT_FEE_TYPE } from './providers'
import type { ClockProvider, SeatProvider } from './providers'

interface SeatRow {
  id: string
  booking_coupon_id: string
  flight_id: string
  seat_code: string
  status: string
  hold_expires_at: Date | null
  fee_amount: Numeric
  payment_id: string | null
}

interface CouponRow {
  id: string
  booking_passenger_id: string
  flight_id: string
  booking_segment: { cabin: string }
}

const COUPON_INCLUDE = { booking_segment: { select: { cabin: true } } } as const

const CABINS: Cabin[] = ['economy', 'premium_economy', 'business', 'first']
const toCabin = (value: string): Cabin => (CABINS.includes(value as Cabin) ? (value as Cabin) : 'economy')

/** The seats come from the aircraft of the flight (features 9 and 3); `seat_assignment` says who sits where. */
@Injectable()
export class DbSeats implements SeatProvider {
  constructor(
    private readonly db: DbService,
    @Inject(CLOCK) private readonly clock: ClockProvider,
  ) {}

  async seatMap(flightId: string, viewer: { bookingPassengerId: string | null; cabin: Cabin | null }): Promise<SeatMap> {
    const live = await this.liveRows(flightId)
    const mine = viewer.bookingPassengerId ? await this.couponOf(viewer.bookingPassengerId, flightId) : null
    const fees = await this.feeRows()
    const rows: SeatMap['rows'] = []

    for (const seat of await this.seatsOf(flightId)) {
      let row = rows.find((r) => r.row === seat.row)
      if (!row) {
        row = { row: seat.row, exitRow: seat.type === 'exit', seats: [] }
        rows.push(row)
      }
      row.seats.push({
        code: seat.code,
        row: seat.row,
        letter: seat.letter,
        cabin: seat.cabin,
        type: seat.type,
        status: seat.blocked ? 'blocked' : this.statusOf(seat.code, seat.cabin, viewer, mine, live),
        fee: this.feeOf(fees, seat.cabin, seat.type),
      })
    }
    return { flightId, rows }
  }

  async hold(flightId: string, seatCode: string, bookingPassengerId: string, ttlMs: number): Promise<SeatLock> {
    const seat = await this.seatOf(flightId, seatCode)
    if (!seat) throw new CheckInError(400, 'VALIDATION', `Seat ${seatCode} does not exist`)
    if (seat.blocked) throw new CheckInError(409, 'SEAT_TAKEN', `Seat ${seatCode} is not available`, { seatCode })
    const coupon = await this.couponOf(bookingPassengerId, flightId)
    if (!coupon) throw new CheckInError(404, 'NOT_FOUND', 'Booking not found')
    if (seat.cabin !== toCabin(coupon.booking_segment.cabin)) {
      throw new CheckInError(409, 'SEAT_TAKEN', `Seat ${seatCode} is not in your cabin`, { seatCode })
    }

    const fee = await this.feeOfRow(seat.cabin, seat.type)
    const now = this.clock.now()
    const expiresAt = new Date(now.getTime() + ttlMs)
    try {
      const row = await this.db.$transaction(async (tx) => {
        // The passenger keeps the seat they have: only the earlier hold is given back before the new one is written.
        await tx.seat_assignment.updateMany({
          where: { booking_coupon_id: coupon.id, status: 'held' },
          data: { status: 'released', released_at: now, updated_at: now },
        })
        // An expired hold still sits in the unique index of the free seats, so it is swept away first.
        await this.sweepExpired(tx, flightId, seatCode, now)
        return tx.seat_assignment.create({
          data: {
            booking_coupon_id: coupon.id,
            flight_id: flightId,
            seat_code: seatCode,
            status: 'held',
            hold_expires_at: expiresAt,
            fee_amount: fee,
            payment_id: null,
          },
        })
      })
      return {
        id: row.id,
        flightId,
        seatCode,
        expiresAt: expiresAt.toISOString(),
        fee,
      }
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new CheckInError(409, 'SEAT_TAKEN', `Seat ${seatCode} is not available`, { seatCode })
      }
      throw error
    }
  }

  async lock(lockId: string): Promise<(SeatLock & { bookingPassengerId: string }) | null> {
    const row = await this.db.seat_assignment.findUnique({
      where: { id: lockId },
      include: { booking_coupon: { select: { booking_passenger_id: true } } },
    })
    if (!row || row.status !== 'held' || !row.hold_expires_at) return null
    return {
      id: row.id,
      flightId: row.flight_id,
      seatCode: row.seat_code,
      expiresAt: row.hold_expires_at.toISOString(),
      fee: Number(row.fee_amount),
      bookingPassengerId: row.booking_coupon.booking_passenger_id,
    }
  }

  async release(lockId: string): Promise<void> {
    const now = this.clock.now()
    await this.db.seat_assignment.updateMany({
      where: { id: lockId, status: 'held' },
      data: { status: 'released', released_at: now, updated_at: now },
    })
  }

  async extendHold(lockId: string, expiresAt: Date): Promise<boolean> {
    const now = this.clock.now()
    const updated = await this.db.seat_assignment.updateMany({
      where: { id: lockId, status: 'held', hold_expires_at: { gt: now } },
      data: { hold_expires_at: expiresAt, updated_at: now },
    })
    return updated.count > 0
  }

  async confirm(lockId: string, paymentId: string | null): Promise<{ seatCode: string; type: SeatType }> {
    const row = await this.db.seat_assignment.findUnique({ where: { id: lockId } })
    if (!row) throw new CheckInError(404, 'NOT_FOUND', `Seat hold ${lockId} not found`)
    // Feature 5 may ask again for the same payment (a webhook delivered twice): the seat it already confirmed is a yes.
    if (row.status === 'assigned' && paymentId !== null && row.payment_id === paymentId) {
      return { seatCode: row.seat_code, type: (await this.seatOf(row.flight_id, row.seat_code))?.type ?? 'standard' }
    }
    const now = this.clock.now()
    await this.db.$transaction(async (tx) => {
      // The seat the passenger had is given back only when the new one is confirmed.
      await tx.seat_assignment.updateMany({
        where: { booking_coupon_id: row.booking_coupon_id, status: 'assigned', id: { not: lockId } },
        data: { status: 'released', released_at: now, updated_at: now },
      })
      // Only a live hold becomes an assigned seat: a row that was taken or that ran out is not confirmed.
      const updated = await tx.seat_assignment.updateMany({
        where: { id: lockId, status: 'held', hold_expires_at: { gt: now } },
        data: { status: 'assigned', assigned_at: now, payment_id: paymentId, updated_at: now },
      })
      if (updated.count === 0) {
        throw new CheckInError(409, 'LOCK_EXPIRED', 'The seat hold has expired', { seatCode: row.seat_code })
      }
    })
    return { seatCode: row.seat_code, type: (await this.seatOf(row.flight_id, row.seat_code))?.type ?? 'standard' }
  }

  async assigned(
    bookingPassengerId: string,
    flightId: string,
  ): Promise<{ seatCode: string; type: SeatType; paymentId: string | null } | null> {
    const row = await this.db.seat_assignment.findFirst({
      where: { booking_coupon: { booking_passenger_id: bookingPassengerId }, flight_id: flightId, status: 'assigned' },
    })
    if (!row) return null
    return { seatCode: row.seat_code, type: (await this.seatOf(flightId, row.seat_code))?.type ?? 'standard', paymentId: row.payment_id }
  }

  async assignAnyStandard(
    flightId: string,
    bookingPassengerId: string,
    opts: { avoidExitRow: boolean },
  ): Promise<{ seatCode: string; type: SeatType }> {
    const coupon = await this.couponOf(bookingPassengerId, flightId)
    if (!coupon) throw new CheckInError(404, 'NOT_FOUND', 'Booking not found')
    const cabin = toCabin(coupon.booking_segment.cabin)
    const live = await this.liveRows(flightId)
    const seats = await this.seatsOf(flightId)
    const free = seats.filter((seat) => seat.cabin === cabin && !seat.blocked && !live.some((row) => row.seat_code === seat.code))
    // A standard seat first; an exit row only when the passenger may have one and nothing else is left.
    const candidates = [
      ...free.filter((s) => s.type === 'standard' || s.type === 'business'),
      ...(opts.avoidExitRow ? [] : free.filter((s) => s.type === 'exit')),
    ]
    if (candidates.length === 0) throw new CheckInError(409, 'SEAT_TAKEN', 'No free seat left on this flight')

    const now = this.clock.now()
    for (const seat of candidates) {
      try {
        await this.db.$transaction(async (tx) => {
          // The passenger keeps one seat: the earlier hold is given back before the new one is written.
          await tx.seat_assignment.updateMany({
            where: { booking_coupon_id: coupon.id, status: { in: ['held', 'assigned'] } },
            data: { status: 'released', released_at: now, updated_at: now },
          })
          await this.sweepExpired(tx, flightId, seat.code, now)
          await tx.seat_assignment.create({
            data: {
              booking_coupon_id: coupon.id,
              flight_id: flightId,
              seat_code: seat.code,
              status: 'assigned',
              assigned_at: now,
              fee_amount: 0,
              payment_id: null,
            },
          })
        })
        return { seatCode: seat.code, type: seat.type }
      } catch (error) {
        // Another passenger took the seat between the map and the write: the next free seat is tried.
        if (!isUniqueViolation(error)) throw error
      }
    }
    throw new CheckInError(409, 'SEAT_TAKEN', 'No free seat left on this flight')
  }

  async releaseAssigned(bookingPassengerId: string, flightId: string): Promise<void> {
    const now = this.clock.now()
    await this.db.seat_assignment.updateMany({
      where: { booking_coupon: { booking_passenger_id: bookingPassengerId }, flight_id: flightId, status: { in: ['held', 'assigned'] } },
      data: { status: 'released', released_at: now, updated_at: now },
    })
  }

  async assignedSeats(flightIds: string[]): Promise<Map<string, Map<string, string>>> {
    const rows = await this.db.seat_assignment.findMany({
      where: { flight_id: { in: flightIds }, status: 'assigned' },
      include: { booking_coupon: { select: { booking_passenger_id: true } } },
    })
    const seats = new Map<string, Map<string, string>>(flightIds.map((id) => [id, new Map<string, string>()]))
    for (const row of rows) seats.get(row.flight_id)?.set(row.booking_coupon.booking_passenger_id, row.seat_code)
    return seats
  }

  /**
   * The seats of the aircraft that flies the flight: feature 9's layout, split by feature 3's seat inventory when the
   * layout has no cabins of its own. Read on every call, because feature 2 can swap the aircraft of a flight.
   */
  private async seatsOf(flightId: string): Promise<LayoutSeat[]> {
    const flight = await this.db.flight.findUnique({
      where: { id: flightId },
      select: {
        aircraft: { select: { aircraft_type: { select: { layout: true } } } },
        seat_inventory: { select: { cabin: true, capacity: true } },
      },
    })
    if (!flight) return []
    return seatList(flight.aircraft.aircraft_type.layout, Object.fromEntries(flight.seat_inventory.map((row) => [row.cabin, row.capacity])))
  }

  private async seatOf(flightId: string, seatCode: string): Promise<LayoutSeat | undefined> {
    return (await this.seatsOf(flightId)).find((seat) => seat.code === seatCode)
  }

  /** The rows that still hold a seat: an assigned one and a hold that has not run out. */
  private async liveRows(flightId: string): Promise<SeatRow[]> {
    const rows = await this.db.seat_assignment.findMany({ where: { flight_id: flightId } })
    const now = this.clock.now().getTime()
    return rows.filter((row) => row.status === 'assigned' || (row.status === 'held' && (row.hold_expires_at?.getTime() ?? 0) > now))
  }

  /** A hold that ran out still sits in the unique index of the free seats: it is given back there. */
  private async sweepExpired(tx: Prisma.TransactionClient, flightId: string, seatCode: string, now: Date): Promise<void> {
    await tx.seat_assignment.updateMany({
      where: { flight_id: flightId, seat_code: seatCode, status: 'held', hold_expires_at: { lte: now } },
      data: { status: 'released', released_at: now, updated_at: now },
    })
  }

  private async couponOf(bookingPassengerId: string, flightId: string): Promise<CouponRow | null> {
    const row = await this.db.booking_coupon.findFirst({
      where: { booking_passenger_id: bookingPassengerId, flight_id: flightId },
      include: COUPON_INCLUDE,
    })
    return row
  }

  private statusOf(
    seatCode: string,
    cabin: Cabin,
    viewer: { bookingPassengerId: string | null; cabin: Cabin | null },
    mine: CouponRow | null,
    live: SeatRow[],
  ): SeatStatus {
    if (mine && live.some((row) => row.booking_coupon_id === mine.id && row.seat_code === seatCode)) return 'mine'
    if (live.some((row) => row.seat_code === seatCode)) return 'taken'
    if (viewer.cabin && cabin !== viewer.cabin) return 'blocked'
    return 'free'
  }

  private async feeRows(): Promise<Array<{ cabin: string; seat_type: string; amount: Numeric }>> {
    const rows = await this.db.seat_fee.findMany({ where: { deleted_at: null } })
    return rows
  }

  private feeOf(rows: Array<{ cabin: string; seat_type: string; amount: Numeric }>, cabin: Cabin, type: SeatType): number {
    const row = rows.find((r) => r.cabin === cabin && r.seat_type === SEAT_FEE_TYPE[type])
    return row ? Number(row.amount) : 0
  }

  private async feeOfRow(cabin: Cabin, type: SeatType): Promise<number> {
    const row = await this.db.seat_fee.findFirst({ where: { cabin, seat_type: SEAT_FEE_TYPE[type], deleted_at: null } })
    return row ? Number(row.amount) : 0
  }
}

/** The two unique indexes of `seat_assignment` both answer P2002 when the seat is gone. */
const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && (error as { code?: string }).code === 'P2002'
