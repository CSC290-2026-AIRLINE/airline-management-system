import { ForbiddenException, InternalServerErrorException } from '@nestjs/common'
import { APP_ORIGINS } from '@backend/auth/auth.constants'
import type { DbService } from '@backend/db/db.service'
import type { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import type { ReleaseService } from '@backend/modules/booking-pnr/confirm/release.service'
import type { ConfirmService } from '@backend/modules/booking-pnr/confirm/confirm.service'
import type { BookingInsuranceService } from '@backend/modules/booking-pnr/insurance/insurance.service'
import type { PaymentsCheckoutService } from '@backend/modules/payments-checkout/payments-checkout.service'
import type { PaymentRecord } from '@backend/modules/payments-checkout/payment.types'
import { BookingCheckoutService, checkoutResultUrl } from './booking-checkout.service'
import { StaffCheckoutController } from './checkout.controller'
import type { CheckoutDto } from './dto/checkout.dto'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const originOf = (userType: 'customer' | 'staff') =>
  Object.entries(APP_ORIGINS).find(([, config]) => config.userType === userType)?.[0] ?? ''

const dto = (reference: string) => ({ booking_reference: reference }) as CheckoutDto

const createdPayment = {
  id: 'pay-1',
  status: 'created',
  card_amount: 100,
} as unknown as PaymentRecord

const booking = {
  id: 'booking-1',
  customer_id: 'cust-1',
  status: 'held',
  payment_type: 'cash',
  currency: 'THB',
  hold_expires_at: new Date('2026-12-15T10:15:00Z'),
}

function setup() {
  const db = {
    customer: { findFirst: jest.fn().mockResolvedValue({ id: 'cust-1' }) },
    booking: {
      findUnique: jest
        .fn()
        .mockImplementation((args: { select?: Record<string, unknown> }) =>
          Promise.resolve('customer' in (args.select ?? {}) ? { customer_id: 'cust-1', customer: { user_id: 'customer-user' } } : booking),
        ),
    },
    booking_coupon: { findMany: jest.fn().mockResolvedValue([{ id: 'cp-1', price_total: 100 }]) },
    cargo_booking: {
      findUnique: jest.fn().mockImplementation((args: { select?: Record<string, unknown> }) =>
        Promise.resolve(
          'customer' in (args.select ?? {})
            ? { id: 'cargo-1', customer_id: 'cust-1', customer: { user_id: 'customer-user' } }
            : {
                id: 'cargo-1',
                customer_id: 'cust-1',
                quoted_charge: 100,
                currency: 'THB',
                hold_expires_at: booking.hold_expires_at,
                booking_ref: 'CB-000001',
              },
        ),
      ),
    },
    cargo_shipment_event: { findFirst: jest.fn().mockResolvedValue({ status_after: 'held' }) },
  }
  const payments = {
    registerSellerConfirmation: jest.fn(),
    registerSellerRelease: jest.fn(),
    registerSellerCaptured: jest.fn(),
    findPaymentByKey: jest.fn().mockResolvedValue(undefined),
    findPaymentById: jest.fn().mockResolvedValue(undefined),
    findPaymentForPayer: jest.fn().mockResolvedValue(undefined),
    findLivePaymentForPurchase: jest.fn().mockResolvedValue(undefined),
    createPayment: jest.fn().mockResolvedValue(createdPayment),
    cancelUnpaid: jest.fn(),
    usesHostedCheckout: jest.fn().mockReturnValue(true),
    startCheckout: jest.fn().mockResolvedValue({ payment_id: 'pay-1', checkout_url: 'https://pay.test/c/cs_1' }),
    settleWithSeller: jest.fn(),
  }
  const clock = { now: () => new Date('2026-12-15T10:00:00Z') }
  const service = new BookingCheckoutService(
    db as unknown as DbService,
    clock as unknown as SimulationClock,
    payments as unknown as PaymentsCheckoutService,
    {} as unknown as ConfirmService,
    {} as unknown as ReleaseService,
    {} as unknown as BookingInsuranceService,
  )
  return { service, db, payments }
}

describe('checkoutResultUrl', () => {
  it('sends a customer checkout back to the customer app payment result', () => {
    expect(checkoutResultUrl('pay-1')).toBe(`${originOf('customer')}/payments/result?payment=pay-1`)
  })

  it('sends a staff-made booking checkout back to the staff booking lookup for that reference', () => {
    expect(checkoutResultUrl('pay-1', { kind: 'booking', reference: 'AB12CD' })).toBe(
      `${originOf('staff')}/booking-lookup?reference=AB12CD`,
    )
  })

  it('sends staff cargo checkout back to the staff cargo booking', () => {
    expect(checkoutResultUrl('pay-1', { kind: 'cargo', cargoBookingId: 'cargo-1' })).toBe(`${originOf('staff')}/cargo/bookings/cargo-1`)
  })

  it('sends a staff payment checkout back to the staff payment lookup', () => {
    expect(checkoutResultUrl('pay-1', { kind: 'payment' })).toBe(`${originOf('staff')}/payments/lookup/pay-1`)
  })

  it('rejects a staff checkout when no staff web origin is configured', () => {
    const origins = Object.fromEntries(Object.entries(APP_ORIGINS).filter(([, config]) => config.userType === 'customer'))
    expect(() => checkoutResultUrl('pay-1', { kind: 'booking', reference: 'AB12CD' }, origins)).toThrow(InternalServerErrorException)
  })

  it('rejects a customer checkout when no customer web origin is configured', () => {
    const origins = Object.fromEntries(Object.entries(APP_ORIGINS).filter(([, config]) => config.userType === 'staff'))
    expect(() => checkoutResultUrl('pay-1', undefined, origins)).toThrow(InternalServerErrorException)
  })
})

describe('BookingCheckoutService hosted page return', () => {
  it('keeps the customer app result screen for a customer paying their own booking', async () => {
    const { service, payments } = setup()
    await service.checkout('user-1', 'key-1', dto('AB12CD'))
    expect(payments.startCheckout).toHaveBeenCalledWith(
      'user-1',
      'pay-1',
      {
        success_url: `${originOf('customer')}/payments/result?payment=pay-1&outcome=paid`,
        cancel_url: `${originOf('customer')}/payments/result?payment=pay-1&outcome=cancelled`,
      },
      { reuseOpen: true },
    )
  })

  it('returns a staff-taken booking payment to the staff booking lookup on that reference', async () => {
    const { service, payments } = setup()
    await service.staffCheckout('key-1', dto('ab12cd'))
    expect(payments.startCheckout).toHaveBeenCalledWith(
      'customer-user',
      'pay-1',
      {
        success_url: `${originOf('staff')}/booking-lookup?reference=AB12CD&outcome=paid`,
        cancel_url: `${originOf('staff')}/booking-lookup?reference=AB12CD&outcome=cancelled`,
      },
      { reuseOpen: true },
    )
  })

  it('returns staff cargo checkout to the staff cargo booking', async () => {
    const { service, payments } = setup()
    await service.staffCheckout('key-1', { cargo_booking_id: 'cargo-1' })
    expect(payments.startCheckout).toHaveBeenCalledWith(
      'customer-user',
      'pay-1',
      {
        success_url: `${originOf('staff')}/cargo/bookings/cargo-1?outcome=paid`,
        cancel_url: `${originOf('staff')}/cargo/bookings/cargo-1?outcome=cancelled`,
      },
      { reuseOpen: true },
    )
  })

  it('returns staff existing-payment checkout to the staff payment lookup', async () => {
    const { service, db, payments } = setup()
    const existing = { id: 'pay-existing', payer_customer_id: 'cust-1', source_feature: 12, status: 'created', card_amount: 100 }
    db.customer.findFirst.mockResolvedValue({ user_id: 'customer-user' })
    payments.findPaymentById.mockResolvedValue(existing)
    payments.findPaymentForPayer.mockResolvedValue(existing)
    await service.staffCheckout('key-1', { payment_id: 'pay-existing' })
    expect(payments.createPayment).not.toHaveBeenCalled()
    expect(payments.startCheckout).toHaveBeenCalledWith(
      'customer-user',
      'pay-existing',
      {
        success_url: `${originOf('staff')}/payments/lookup/pay-existing?outcome=paid`,
        cancel_url: `${originOf('staff')}/payments/lookup/pay-existing?outcome=cancelled`,
      },
      { reuseOpen: true },
    )
  })

  it('keeps the customer return for a customer paying an existing payment', async () => {
    const { service, payments } = setup()
    const existing = { id: 'pay-existing', source_feature: 12, status: 'created', card_amount: 100 }
    payments.findPaymentForPayer.mockResolvedValue(existing)
    await service.checkout('user-1', 'key-1', { payment_id: 'pay-existing' })
    expect(payments.startCheckout).toHaveBeenCalledWith(
      'user-1',
      'pay-existing',
      {
        success_url: `${originOf('customer')}/payments/result?payment=pay-existing&outcome=paid`,
        cancel_url: `${originOf('customer')}/payments/result?payment=pay-existing&outcome=cancelled`,
      },
      { reuseOpen: true },
    )
  })

  it('uses the staff return when an idempotency key replays an earlier staff checkout', async () => {
    const { service, payments } = setup()
    payments.findPaymentByKey.mockResolvedValue({ id: 'pay-replay', status: 'created', card_amount: 100 })
    await service.staffCheckout('key-1', dto('AB12CD'))
    expect(payments.createPayment).not.toHaveBeenCalled()
    expect(payments.startCheckout).toHaveBeenCalledWith(
      'customer-user',
      'pay-replay',
      {
        success_url: `${originOf('staff')}/booking-lookup?reference=AB12CD&outcome=paid`,
        cancel_url: `${originOf('staff')}/booking-lookup?reference=AB12CD&outcome=cancelled`,
      },
      { reuseOpen: true },
    )
  })
})

describe('Book for customer checkout scope', () => {
  it('lets the Book for customer screen pay a booking reference', async () => {
    const { service, payments } = setup()
    await service.staffCheckout('key-1', dto('AB12CD'), 'f03.book_for_customer')
    expect(payments.startCheckout).toHaveBeenCalled()
  })

  it('refuses cargo checkout for the Book for customer screen without reading the cargo booking', async () => {
    const { service, db, payments } = setup()
    await expect(service.staffCheckout('key-1', { cargo_booking_id: 'cargo-1' }, 'f03.book_for_customer')).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(db.cargo_booking.findUnique).not.toHaveBeenCalled()
    expect(payments.startCheckout).not.toHaveBeenCalled()
  })

  it('refuses existing-payment checkout for the Book for customer screen', async () => {
    const { service, payments } = setup()
    await expect(service.staffCheckout('key-1', { payment_id: 'pay-existing' }, 'f03.book_for_customer')).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(payments.findPaymentById).not.toHaveBeenCalled()
    expect(payments.startCheckout).not.toHaveBeenCalled()
  })

  it('passes the screen that opened the route from the controller to the service', async () => {
    const svc = { staffCheckout: jest.fn().mockResolvedValue({ payment_id: 'pay-1', status: 'captured', checkout_url: null }) }
    const controller = new StaffCheckoutController(svc as never)
    await controller.checkout({ screenAccess: { screenCode: 'f03.book_for_customer' } }, 'key-1', dto('AB12CD'))
    expect(svc.staffCheckout).toHaveBeenCalledWith('key-1', { booking_reference: 'AB12CD' }, 'f03.book_for_customer')
  })
})
