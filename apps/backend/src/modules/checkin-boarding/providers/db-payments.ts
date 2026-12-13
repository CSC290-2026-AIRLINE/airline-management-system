import { randomUUID } from 'node:crypto'
import { ConflictException, Inject, Injectable } from '@nestjs/common'
import { APP_ORIGINS } from '@backend/auth/auth.constants'
import { DbService } from '@backend/db/db.service'
import { PaymentsCheckoutService } from '@backend/modules/payments-checkout/payments-checkout.service'
import type { PaymentRecord } from '@backend/modules/payments-checkout/payment.types'
import { CheckInError } from '../errors'
import { CLOCK } from './providers'
import type { ClockProvider, FeePayment, PaymentProvider } from './providers'

/** How long the passenger has to pay an excess-baggage fee at the counter. */
const BAG_PAYMENT_MINUTES = 15

type ChargeInput = Parameters<PaymentProvider['charge']>[0]

const cents = (amount: number): number => Math.round(amount * 100)

/** True when a live payment asks for exactly what this charge does: the same total, the same lines and the same deadline. */
function sameCharge(payment: PaymentRecord, input: ChargeInput): boolean {
  const key = (ref: string | null, amount: number) => `${ref ?? ''}|${cents(amount)}`
  const ours = input.lines.map((line) => key(line.sourceRef, line.amount)).sort()
  const theirs = payment.lines.map((line) => key(line.source_ref, line.amount)).sort()
  // A seat's payment ends with its hold, so one that ends at another instant is not the same charge.
  const sameDeadline = !input.expiresAt || payment.expires_at.getTime() === input.expiresAt.getTime()
  return cents(payment.amount_total) === cents(input.amount) && ours.join(',') === theirs.join(',') && sameDeadline
}

function originOf(userType: 'customer' | 'staff'): string {
  return Object.entries(APP_ORIGINS).find(([, config]) => config.userType === userType)?.[0] ?? ''
}

/**
 * Feature 6's fees are charged by feature 5: one payment per purchase (`seat_assignment:<lock id>` for a seat,
 * `check_in:<id>:bags:<n>` for the excess of the bags paid together), with one line per seat or bag. The payer is the
 * customer of the booking.
 *
 * Feature 5 settles the payment on the spot when it needs no page (the fake provider), or answers the provider's hosted
 * page for the payer. Either way it asks feature 6 to confirm once the card is authorised (`CheckinSellerService` calls
 * `CheckInService.seatFeePaid` or `CounterService.excessFeePaid`) and captures only on a yes, so a seat or a bag is
 * never paid without money behind it.
 */
@Injectable()
export class DbPayments implements PaymentProvider {
  constructor(
    private readonly db: DbService,
    @Inject(CLOCK) private readonly clock: ClockProvider,
    private readonly payments: PaymentsCheckoutService,
  ) {}

  async charge(input: ChargeInput): Promise<FeePayment> {
    const booking = await this.db.booking.findUniqueOrThrow({
      where: { id: input.bookingId },
      select: { id: true, customer_id: true, customer: { select: { user_id: true } } },
    })
    const payment = await this.livePaymentFor(input)
    return this.proceed(payment ?? (await this.start(input, booking.id, booking.customer_id)), booking.customer.user_id, input.purpose)
  }

  /** The live payment of the purchase, unless it is still unpaid and asks for other money (a bag weighed since): that one is closed. */
  private async livePaymentFor(input: ChargeInput): Promise<PaymentRecord | undefined> {
    const live = await this.payments.findLivePaymentForPurchase(6, input.reference)
    if (!live || live.status !== 'created' || sameCharge(live, input)) return live
    await this.payments.cancelUnpaid(live.id, 'replaced_by_new_charge')
    return undefined
  }

  private async start(input: ChargeInput, bookingId: string, customerId: string): Promise<PaymentRecord> {
    // A seat bought at check-in is a `seat_fee` line on the seat's coupon (the schema ties it to one).
    const couponId = input.purpose === 'seat' ? await this.couponOfSeat(input.reference) : null
    const now = this.clock.now()
    try {
      return await this.payments.createPayment({
        source_feature: 6,
        purchase_ref: input.reference,
        payer_customer_id: customerId,
        booking_id: bookingId,
        // Every attempt has its own key: a purchase whose payment expired or failed is paid again with a new payment.
        idempotency_key: `f6:${input.reference}:${randomUUID()}`,
        currency: input.currency,
        amount_total: input.amount,
        lines: input.lines.map((line) => ({
          line_type: input.purpose === 'seat' ? 'seat_fee' : 'baggage',
          description: line.description,
          amount: line.amount,
          source_ref: line.sourceRef,
          booking_coupon_id: couponId,
        })),
        started_at: now,
        expires_at: input.expiresAt ?? new Date(now.getTime() + BAG_PAYMENT_MINUTES * 60_000),
      })
    } catch (error) {
      // Feature 5 needs a few minutes of hold to take a card: the passenger picks the seat again for a fresh hold.
      if (error instanceof ConflictException && codeOf(error) === 'HOLD_TOO_SHORT') {
        throw new CheckInError(409, 'LOCK_EXPIRED', 'The seat hold has too little time left to pay; pick the seat again')
      }
      // A second click won the race to start the payment: answer with that one.
      const live = error instanceof ConflictException ? await this.payments.findLivePaymentForPurchase(6, input.reference) : undefined
      if (live) return live
      throw error
    }
  }

  /** A payment that needs the card goes to the provider's page; any other is settled with feature 6 on the spot. */
  private async proceed(payment: PaymentRecord, payerUserId: string, purpose: ChargeInput['purpose']): Promise<FeePayment> {
    let current = payment
    if (current.status === 'created') {
      if (current.card_amount > 0 && this.payments.usesHostedCheckout()) {
        // The seat is paid by the passenger online, the bags at the counter: each comes back to its own page.
        const back =
          purpose === 'seat'
            ? `${originOf('customer')}/payments/result?payment=${encodeURIComponent(current.id)}`
            : `${originOf('staff')}/check-in/counter?payment=${encodeURIComponent(current.id)}`
        const started = await this.payments.startCheckout(
          payerUserId,
          current.id,
          { success_url: `${back}&outcome=paid`, cancel_url: `${back}&outcome=cancelled` },
          { reuseOpen: true },
        )
        return { paymentId: current.id, status: 'pending', checkoutUrl: started.checkout_url }
      }
      current = await this.payments.settleWithSeller(current.id)
    }
    return { paymentId: current.id, status: statusOf(current), checkoutUrl: null }
  }

  private async couponOfSeat(reference: string): Promise<string | null> {
    const id = /^seat_assignment:(.+)$/.exec(reference)?.[1]
    if (!id) return null
    const row = await this.db.seat_assignment.findUnique({ where: { id }, select: { booking_coupon_id: true } })
    return row?.booking_coupon_id ?? null
  }
}

function statusOf(payment: PaymentRecord): FeePayment['status'] {
  if (payment.status === 'captured' || payment.status === 'reversed') return 'paid'
  // Authorised: feature 6 said yes and the capture is retried; created: the payer has not finished yet.
  if (payment.status === 'authorised' || payment.status === 'created') return 'pending'
  return 'failed'
}

function codeOf(error: ConflictException): string | undefined {
  return (error.getResponse() as { error?: { code?: string } }).error?.code
}
