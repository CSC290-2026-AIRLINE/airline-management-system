import { Injectable, Logger } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { CargoBookingService } from '@backend/modules/cargo/cargo-booking.service'
import { PaymentsCheckoutService } from '@backend/modules/payments-checkout/payments-checkout.service'
import type { PaymentRecord } from '@backend/modules/payments-checkout/payment.types'

/** Feature 17's answers that mean "not this sale": the payment is voided, nobody is charged. */
const REFUSALS = new Set([400, 404, 409, 422])

function statusOf(error: unknown): number | null {
  const candidate = error as { status?: unknown; getStatus?: () => number }
  if (typeof candidate?.status === 'number') return candidate.status
  return typeof candidate?.getStatus === 'function' ? candidate.getStatus() : null
}

/**
 * The seller's side of a cargo payment (source feature 17). Feature 17 owns the booking, its events, its notices and the Air
 * Waybill; Feature 5 owns the money. They talk in process, through 17's `CargoBookingService`:
 *
 * - **Confirm.** Once the card is authorised, 5a calls `confirmCargoBooking(ref, paymentId, amount)`. In one transaction 17
 *   checks the hold and the amount, sets `payment_id` with the Air Waybill and appends `confirmed` (the move from `held` to
 *   `booked`, with the shipper's notice). A yes captures the card; a refusal (`HOLD_EXPIRED`, `PAYMENT_MISMATCH`, a booking
 *   that is no longer held) voids it.
 * - **Release.** A payment that expired unpaid calls `releaseCargoBooking(ref)`, which ends the hold early with an `expired`
 *   event and its notice. A booking that has moved on is left alone.
 *
 * Feature 17 owns everything after this (acceptance, loading, cancelling); it asks `CargoRefundAdapter` when money goes back.
 */
@Injectable()
export class CargoSellerService {
  private readonly logger = new Logger(CargoSellerService.name)

  constructor(
    private readonly db: DbService,
    private readonly payments: PaymentsCheckoutService,
    private readonly cargo: CargoBookingService,
  ) {
    this.payments.registerSellerConfirmation(17, (payment) => this.confirm(payment))
    this.payments.registerSellerRelease(17, (payment) => this.release(payment))
  }

  /** Feature 17 confirms the held booking and issues its Air Waybill, or says why not. A repeat for the same payment is a yes. */
  async confirm(payment: PaymentRecord): Promise<boolean> {
    const ref = await this.referenceOf(payment)
    if (!ref) return false
    try {
      await this.cargo.confirmCargoBooking(ref, payment.id, payment.amount_total)
      return true
    } catch (error) {
      const status = statusOf(error)
      if (status !== null && REFUSALS.has(status)) {
        this.logger.warn(`Cargo booking ${ref} was not confirmed (${status}); the authorisation is voided`)
        return false
      }
      throw error
    }
  }

  /** A payment that expired unpaid: Feature 17 ends the hold early. */
  async release(payment: PaymentRecord): Promise<void> {
    const ref = await this.referenceOf(payment)
    if (ref) await this.cargo.releaseCargoBooking(ref)
  }

  private async referenceOf(payment: PaymentRecord): Promise<string | null> {
    if (!payment.cargo_booking_id) return null
    const booking = await this.db.cargo_booking.findUnique({ where: { id: payment.cargo_booking_id }, select: { booking_ref: true } })
    return booking?.booking_ref ?? null
  }
}
