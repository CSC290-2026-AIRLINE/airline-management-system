import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common'
import {
  BOOKING_CLOCK,
  CANCEL_FOR_FLIGHT_PORT,
  INVENTORY_PORT,
  type BookingClock,
  type BookingTransaction,
  type CancelForFlightPort,
  type FlightEvent,
  type InventoryKey,
  type InventoryPort,
} from '../contracts'

function inventoryKeys(segments: Array<{ flight_id: string; cabin: string }>): InventoryKey[] {
  const keys = new Map<string, InventoryKey>()
  for (const segment of segments)
    keys.set(`${segment.flight_id}\u0000${segment.cabin}`, { flightId: segment.flight_id, cabin: segment.cabin })
  return [...keys.values()]
}

@Injectable()
export class FlightCancellationProcessor {
  constructor(
    @Inject(CANCEL_FOR_FLIGHT_PORT) private readonly cancellation: CancelForFlightPort,
    @Inject(BOOKING_CLOCK) private readonly clock: BookingClock,
    @Inject(INVENTORY_PORT) private readonly inventory: InventoryPort,
  ) {}

  // The caller owns the transaction and publishes notifications only after commit.
  async process(tx: BookingTransaction, event: FlightEvent) {
    if (event.type !== 'flight.cancelled') throw new BadRequestException('Expected a flight.cancelled event')
    // The receipt may not exist yet. Lock the event first so simultaneous deliveries cannot both apply the policy.
    const events = await tx.$queryRaw<
      Array<{ id: string; flight_id: string; type: string; resolution: string | null; partner_airline: string | null }>
    >`
      SELECT id, flight_id, type, resolution, partner_airline FROM flight_event WHERE id = ${event.id}::uuid FOR UPDATE
    `
    if (!events.length) throw new NotFoundException('Flight event not found')
    if (
      events[0].flight_id !== event.flightId ||
      events[0].type !== 'cancelled' ||
      events[0].resolution !== event.resolution ||
      events[0].partner_airline !== event.partnerAirline
    ) {
      throw new BadRequestException('Flight event does not match the stored record')
    }
    const receipt = await tx.flight_event_receipt.findUnique({ where: { event_id: event.id }, select: { event_id: true } })
    if (receipt) return null

    const result = await this.cancellation.cancelBookingsForFlight(tx, event.flightId, event)
    const expiredBookings = await tx.booking.findMany({
      where: { id: { in: result.affectedBookingIds }, status: 'expired' },
      select: {
        id: true,
        payment_type: true,
        booking_passenger: { select: { passenger_type: true } },
        booking_segment: { select: { flight_id: true, cabin: true } },
      },
    })
    // A hold that B14 expired gives its held seats back on every flight, the same as a normal expiry (B2).
    for (const booking of expiredBookings) {
      const keys = inventoryKeys(booking.booking_segment)
      const seated = booking.booking_passenger.filter((passenger) => passenger.passenger_type !== 'infant').length
      await this.inventory.lock(tx, keys)
      await this.inventory.release(tx, keys, seated, booking.payment_type === 'miles')
    }
    const now = this.clock.now()
    await tx.seat_assignment.updateMany({
      where: {
        status: { in: ['held', 'assigned'] },
        OR: [
          { booking_coupon_id: { in: result.cancelledCouponIds } },
          { booking_coupon: { booking_id: { in: expiredBookings.map((booking) => booking.id) } } },
        ],
      },
      data: { status: 'released', released_at: now, updated_at: now },
    })
    await tx.flight_event_receipt.create({ data: { event_id: event.id, processed_at: now } })
    return result
  }
}
