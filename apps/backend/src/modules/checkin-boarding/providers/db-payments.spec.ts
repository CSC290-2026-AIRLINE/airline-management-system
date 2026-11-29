import { ConflictException } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'
import type { PaymentsCheckoutService } from '@backend/modules/payments-checkout/payments-checkout.service'
import type { PaymentRecord } from '@backend/modules/payments-checkout/payment.types'
import { DbPayments } from './db-payments'
import { FixtureClock } from './fixture-providers'

// The generated Prisma client is ESM only: the provider under test never reaches a real database.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const clock = new FixtureClock()

const BAGS = {
  amount: 5250,
  currency: 'THB' as const,
  purpose: 'excess_baggage' as const,
  reference: 'check_in:c1:bags:2',
  bookingId: 'bk1',
  lines: [
    { description: 'Excess baggage 3 kg', amount: 1500, sourceRef: 'checked_bag:b1' },
    { description: 'Excess baggage 7.5 kg', amount: 3750, sourceRef: 'checked_bag:b2' },
  ],
}

function paymentOf(over: Partial<PaymentRecord> = {}): PaymentRecord {
  return {
    id: 'pay-1',
    status: 'created',
    card_amount: 5250,
    amount_total: 5250,
    lines: BAGS.lines.map((line) => ({ source_ref: line.sourceRef, amount: line.amount })),
    ...over,
  } as PaymentRecord
}

function build(hosted = false) {
  const db = {
    booking: { findUniqueOrThrow: jest.fn().mockResolvedValue({ id: 'bk1', customer_id: 'cu1', customer: { user_id: 'user-1' } }) },
    seat_assignment: { findUnique: jest.fn().mockResolvedValue({ booking_coupon_id: 'coupon-1' }) },
  }
  const f5 = {
    findLivePaymentForPurchase: jest.fn().mockResolvedValue(undefined),
    createPayment: jest.fn().mockResolvedValue(paymentOf()),
    cancelUnpaid: jest.fn().mockResolvedValue(undefined),
    usesHostedCheckout: jest.fn().mockReturnValue(hosted),
    startCheckout: jest.fn().mockResolvedValue({ payment_id: 'pay-1', checkout_url: 'https://pay.example/1' }),
    settleWithSeller: jest.fn().mockResolvedValue(paymentOf({ status: 'captured' })),
  }
  return { payments: new DbPayments(db as unknown as DbService, clock, f5 as unknown as PaymentsCheckoutService), db, f5 }
}

describe('DbPayments', () => {
  it('starts a feature 5 payment for the booking customer, one baggage line per bag, and settles it on the spot', async () => {
    const { payments, f5 } = build()
    await expect(payments.charge(BAGS)).resolves.toEqual({ paymentId: 'pay-1', status: 'paid', checkoutUrl: null })
    expect(f5.createPayment).toHaveBeenCalledWith(
      expect.objectContaining({
        source_feature: 6,
        purchase_ref: 'check_in:c1:bags:2',
        payer_customer_id: 'cu1',
        booking_id: 'bk1',
        currency: 'THB',
        amount_total: 5250,
        lines: [
          { line_type: 'baggage', description: 'Excess baggage 3 kg', amount: 1500, source_ref: 'checked_bag:b1', booking_coupon_id: null },
          {
            line_type: 'baggage',
            description: 'Excess baggage 7.5 kg',
            amount: 3750,
            source_ref: 'checked_bag:b2',
            booking_coupon_id: null,
          },
        ],
        expires_at: new Date(clock.now().getTime() + 15 * 60_000),
      }),
    )
    // Feature 5 asks feature 6 to confirm before it captures; nothing is written as paid here.
    expect(f5.settleWithSeller).toHaveBeenCalledWith('pay-1')
  })

  it('a seat is a seat_fee line on the coupon of the hold, due when the hold ends', async () => {
    const { payments, f5 } = build()
    const expiresAt = new Date(clock.now().getTime() + 5 * 60_000)
    f5.createPayment.mockResolvedValue(paymentOf({ card_amount: 250, amount_total: 250 }))
    await payments.charge({
      amount: 250,
      currency: 'THB',
      purpose: 'seat',
      reference: 'seat_assignment:sa-1',
      bookingId: 'bk1',
      lines: [{ description: 'Seat 4A', amount: 250, sourceRef: 'seat_assignment:sa-1' }],
      expiresAt,
    })
    expect(f5.createPayment.mock.calls[0][0]).toMatchObject({
      lines: [{ line_type: 'seat_fee', amount: 250, source_ref: 'seat_assignment:sa-1', booking_coupon_id: 'coupon-1' }],
      expires_at: expiresAt,
    })
  })

  it('hands the payer the provider page instead when the provider has one', async () => {
    const { payments, f5 } = build(true)
    await expect(payments.charge(BAGS)).resolves.toEqual({ paymentId: 'pay-1', status: 'pending', checkoutUrl: 'https://pay.example/1' })
    expect(f5.startCheckout).toHaveBeenCalledWith('user-1', 'pay-1', expect.any(Object), { reuseOpen: true })
    expect(f5.settleWithSeller).not.toHaveBeenCalled()
  })

  it('a second charge of the same purchase picks up the live payment of the first one', async () => {
    const { payments, f5 } = build()
    f5.findLivePaymentForPurchase.mockResolvedValue(paymentOf({ status: 'captured' }))
    await expect(payments.charge(BAGS)).resolves.toEqual({ paymentId: 'pay-1', status: 'paid', checkoutUrl: null })
    expect(f5.findLivePaymentForPurchase).toHaveBeenCalledWith(6, 'check_in:c1:bags:2')
    expect(f5.createPayment).not.toHaveBeenCalled()
    expect(f5.settleWithSeller).not.toHaveBeenCalled()
  })

  it('an unpaid payment that asks for other money is closed and a new one started', async () => {
    const { payments, f5 } = build()
    f5.findLivePaymentForPurchase.mockResolvedValue(paymentOf({ id: 'pay-old', amount_total: 1500, lines: [] }))
    await payments.charge(BAGS)
    expect(f5.cancelUnpaid).toHaveBeenCalledWith('pay-old', 'replaced_by_new_charge')
    expect(f5.createPayment).toHaveBeenCalled()
  })

  it('a live seat payment that ends at another instant than the hold is closed and a new one started', async () => {
    const { payments, f5 } = build()
    const expiresAt = new Date(clock.now().getTime() + 15 * 60_000)
    const seat = { ...BAGS, purpose: 'seat' as const, reference: 'seat_assignment:sa-1', expiresAt }
    f5.findLivePaymentForPurchase.mockResolvedValue(paymentOf({ id: 'pay-old', expires_at: new Date(expiresAt.getTime() - 60_000) }))
    await payments.charge(seat)
    expect(f5.cancelUnpaid).toHaveBeenCalledWith('pay-old', 'replaced_by_new_charge')
    expect(f5.createPayment.mock.calls[0][0]).toMatchObject({ expires_at: expiresAt })

    // The same deadline is the same charge: it is picked up again.
    f5.cancelUnpaid.mockClear()
    f5.createPayment.mockClear()
    f5.findLivePaymentForPurchase.mockResolvedValue(paymentOf({ id: 'pay-same', expires_at: expiresAt }))
    await expect(payments.charge(seat)).resolves.toMatchObject({ paymentId: 'pay-1' })
    expect(f5.cancelUnpaid).not.toHaveBeenCalled()
    expect(f5.createPayment).not.toHaveBeenCalled()
  })

  it('a payment feature 5 voided (the seller said no, or the card was refused) is reported as failed', async () => {
    const { payments, f5 } = build()
    f5.settleWithSeller.mockResolvedValue(paymentOf({ status: 'voided' }))
    await expect(payments.charge(BAGS)).resolves.toMatchObject({ status: 'failed' })
  })

  it('a seat hold too short to take a card is LOCK_EXPIRED, so the passenger picks again', async () => {
    const { payments, f5 } = build()
    f5.createPayment.mockRejectedValue(new ConflictException({ error: { code: 'HOLD_TOO_SHORT', message: 'too short' } }))
    await expect(
      payments.charge({
        ...BAGS,
        purpose: 'seat',
        reference: 'seat_assignment:sa-1',
        lines: [{ description: 'Seat', amount: 5250, sourceRef: 'x' }],
      }),
    ).rejects.toMatchObject({ code: 'LOCK_EXPIRED' })
  })
})
