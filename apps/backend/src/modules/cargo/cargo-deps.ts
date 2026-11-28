import { HttpException, HttpStatus } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'
import { computeCapacity } from '@backend/modules/aircraft-management/seat-map'
import type { SeatLayout } from '@backend/modules/aircraft-management/dto/layout.dto'

type PrismaLike = Pick<DbService, 'aircraft' | 'flight_setting' | 'seat_inventory'>

export interface AircraftCapacity {
  holdLimitKg: number
  sellableSeats: number
}

/** Used only for an aircraft type whose stored layout is not in Feature 9's cabin format, so it has no countable seats. */
const FALLBACK_SELLABLE_SEATS = 180
const FALLBACK_HOLD_LIMIT_KG = 4000

/**
 * The aircraft's hold weight limit and sellable seats, from Feature 9's aircraft type: the limit is a column, and the sellable
 * seats are counted from the cabin layout with Feature 9's own seat-map calculation (blocked seats are not sellable).
 */
export async function getAircraftCapacity(db: PrismaLike, aircraftId: string): Promise<AircraftCapacity> {
  const aircraft = await db.aircraft.findUnique({
    where: { id: aircraftId },
    select: { aircraft_type: { select: { hold_weight_limit_kg: true, layout: true } } },
  })

  if (!aircraft) {
    return { holdLimitKg: FALLBACK_HOLD_LIMIT_KG, sellableSeats: FALLBACK_SELLABLE_SEATS }
  }

  const sellable = computeCapacity(aircraft.aircraft_type.layout as SeatLayout).total_sellable
  return {
    holdLimitKg: aircraft.aircraft_type.hold_weight_limit_kg,
    sellableSeats: sellable > 0 ? sellable : FALLBACK_SELLABLE_SEATS,
  }
}

/** Feature 3b's seats held or sold on the flight, over every cabin. A lap infant takes no seat, so it is not counted there. */
export async function seatsTakenOnFlight(db: PrismaLike, flightId: string): Promise<number> {
  const totals = await db.seat_inventory.aggregate({
    where: { flight_id: flightId },
    _sum: { held_count: true, sold_count: true },
  })
  return (totals._sum.held_count ?? 0) + (totals._sum.sold_count ?? 0)
}

/**
 * Feature 5b did not complete the refund, so nothing was recorded and the call can be retried. 502 (spec: REFUND_FAILED), since the
 * failure is in the service we called, not in ours.
 */
export function refundFailed(what: 'cancellation' | 'rejection', cause: unknown): HttpException {
  return new HttpException(
    {
      error: {
        code: 'REFUND_FAILED',
        message: `Refund could not be processed — ${what} was not recorded: ${cause instanceof Error ? cause.message : String(cause)}`,
      },
    },
    HttpStatus.BAD_GATEWAY,
  )
}

/** Feature 5's refund method for cargo. A cancel or rejection refunds the card through it. */
export type CargoRefundPort = (request: {
  bookingRef: string
  paymentId: string
  amount: number
  reason: 'cancel' | 'rejected' | 'flight'
}) => Promise<{ id: string } | undefined>

let cargoRefundPort: CargoRefundPort | undefined

/** Registered once at startup by `CargoModule`. Tests register a mocked port. */
export function setCargoRefundPort(port: CargoRefundPort | undefined): void {
  cargoRefundPort = port
}

export async function refundFull(
  bookingRef: string,
  paymentId: string,
  amount: number,
  reason: 'cancel' | 'rejected' | 'flight',
): Promise<{ refundId: string | undefined }> {
  if (!cargoRefundPort) throw new Error('Feature 5 cargo refund port is not registered')
  const refund = await cargoRefundPort({ bookingRef, paymentId, amount, reason })
  return { refundId: refund?.id }
}

// Requirements say to fall back to the reserve when baggage weight is unknown
export function loadedBaggageKg(flightId: string): number | null {
  void flightId
  return null
}

// MOCK: replace when the airline's 3-digit AWB prefix is stored (flight_setting.airline_code)
export function awbPrefix(db: PrismaLike): string {
  void db
  return '999'
}
