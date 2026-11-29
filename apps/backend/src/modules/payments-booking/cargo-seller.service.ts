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
 *   checks the hold and the amount and appends `confirmed` (the move from `held` to `booked`). A yes captures the card; a
 *   refusal (`HOLD_EXPIRED`, `PAYMENT_MISMATCH`, a booking that is no longer held) voids it.
 * - **Capture.** The Air Waybill is issued at capture (decision 8): 5a calls `issueAirWaybill(ref, paymentId)`, which sets
 *   `payment_id`, `awb_number` and `awb_issued_at` together and sends the shipper's "Booking confirmed" notice. It is safe to
 *   repeat. If it fails the payment stays captured, and the maintenance pass issues the waybill later.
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
    this.payments.registerSellerCaptured(17, (payment) => this.issueAirWaybill(payment))
    this.payments.registerSellerRelease(17, (payment) => this.release(payment))
    this.payments.registerMaintenanceTask(() => this.issueMissingAirWaybills())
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

  /** Feature 17 issues the Air Waybill of a captured booking payment. A booking that already has it from this payment is left alone. */
  async issueAirWaybill(payment: PaymentRecord): Promise<void> {
    // Only the booking's own payment carries the waybill.
    if (payment.status !== 'captured' || payment.purchase_ref !== `cargo_booking:${payment.cargo_booking_id}`) return
    const ref = await this.referenceOf(payment)
    if (ref) await this.cargo.issueAirWaybill(ref, payment.id)
  }

  /** The maintenance pass: a captured cargo payment whose waybill was not issued (the app stopped between) gets it now. */
  async issueMissingAirWaybills(): Promise<number> {
    const missing = await this.db.payment.findMany({
      where: {
        source_feature: 17,
        status: 'captured',
        purchase_ref: { startsWith: 'cargo_booking:' },
        cargo_booking_payment_cargo_booking_idTocargo_booking: { awb_number: null },
      },
      take: 25,
      select: { id: true, cargo_booking_payment_cargo_booking_idTocargo_booking: { select: { booking_ref: true } } },
    })
    let issued = 0
    for (const row of missing) {
      const ref = row.cargo_booking_payment_cargo_booking_idTocargo_booking?.booking_ref
      if (!ref) continue
      try {
        await this.cargo.issueAirWaybill(ref, row.id)
        issued += 1
      } catch (error) {
        this.logger.warn(`Cargo booking ${ref}: the Air Waybill could not be issued yet: ${String(error)}`)
      }
    }
    if (issued > 0) this.logger.log(`Issued ${issued} Air Waybill(s) that were left over`)
    return issued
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
