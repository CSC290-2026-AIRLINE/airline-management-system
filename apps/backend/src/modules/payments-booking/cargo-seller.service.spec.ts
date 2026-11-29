import { BadRequestException, ConflictException, InternalServerErrorException, NotFoundException } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'
import type { CargoBookingService } from '@backend/modules/cargo/cargo-booking.service'
import type { PaymentsCheckoutService } from '@backend/modules/payments-checkout/payments-checkout.service'
import type { PaymentRecord } from '@backend/modules/payments-checkout/payment.types'
import { CargoSellerService } from './cargo-seller.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const payment = { id: 'pay-1', cargo_booking_id: 'cb-1', amount_total: 348.4, purchase_ref: 'cargo_booking:cb-1' } as PaymentRecord

function setup() {
  const payments = {
    registerSellerConfirmation: jest.fn(),
    registerSellerRelease: jest.fn(),
    registerSellerCaptured: jest.fn(),
    registerMaintenanceTask: jest.fn(),
  }
  const db = {
    cargo_booking: { findUnique: jest.fn().mockResolvedValue({ booking_ref: 'CG-7K3M9Q' }) },
    payment: { findMany: jest.fn().mockResolvedValue([]) },
  }
  const cargo = {
    confirmCargoBooking: jest.fn().mockResolvedValue({ bookingId: 'cb-1', idempotent: false }),
    issueAirWaybill: jest.fn().mockResolvedValue({ bookingId: 'cb-1', awbNumber: '99900000420', idempotent: false }),
    releaseCargoBooking: jest.fn().mockResolvedValue(true),
  }
  const seller = new CargoSellerService(
    db as unknown as DbService,
    payments as unknown as PaymentsCheckoutService,
    cargo as unknown as CargoBookingService,
  )
  return { seller, payments, db, cargo }
}

describe('CargoSellerService', () => {
  it('registers itself as the seller of source feature 17, with the capture hook that issues the Air Waybill', () => {
    const { payments } = setup()
    expect(payments.registerSellerConfirmation).toHaveBeenCalledWith(17, expect.any(Function))
    expect(payments.registerSellerCaptured).toHaveBeenCalledWith(17, expect.any(Function))
    expect(payments.registerSellerRelease).toHaveBeenCalledWith(17, expect.any(Function))
    expect(payments.registerMaintenanceTask).toHaveBeenCalledWith(expect.any(Function))
  })

  it("asks feature 17 to issue the Air Waybill once the booking's own payment is captured", async () => {
    const { seller, cargo } = setup()
    await seller.issueAirWaybill({ ...payment, status: 'captured' })
    expect(cargo.issueAirWaybill).toHaveBeenCalledWith('CG-7K3M9Q', 'pay-1')
  })

  it('issues no waybill for a payment that is not captured, or is not the booking payment', async () => {
    const { seller, cargo } = setup()
    await seller.issueAirWaybill({ ...payment, status: 'authorised' })
    await seller.issueAirWaybill({ ...payment, status: 'captured', purchase_ref: 'cargo_extra:cb-1' })
    expect(cargo.issueAirWaybill).not.toHaveBeenCalled()
  })

  it('the maintenance pass issues the waybills a captured payment is still missing, through feature 17', async () => {
    const { seller, db, cargo } = setup()
    db.payment.findMany.mockResolvedValue([
      { id: 'pay-1', cargo_booking_payment_cargo_booking_idTocargo_booking: { booking_ref: 'CG-7K3M9Q' } },
      { id: 'pay-2', cargo_booking_payment_cargo_booking_idTocargo_booking: { booking_ref: 'CG-NOTYET' } },
    ])
    cargo.issueAirWaybill.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('locked'))
    await expect(seller.issueMissingAirWaybills()).resolves.toBe(1)
    expect(cargo.issueAirWaybill).toHaveBeenCalledWith('CG-7K3M9Q', 'pay-1')
    expect(cargo.issueAirWaybill).toHaveBeenCalledWith('CG-NOTYET', 'pay-2')
  })

  it("confirms through feature 17's confirmCargoBooking with the payment id and its total", async () => {
    const { seller, cargo } = setup()
    await expect(seller.confirm(payment)).resolves.toBe(true)
    expect(cargo.confirmCargoBooking).toHaveBeenCalledWith('CG-7K3M9Q', 'pay-1', 348.4)
  })

  it.each([
    ['HOLD_EXPIRED', new ConflictException({ error: { code: 'HOLD_EXPIRED' } })],
    ['PAYMENT_MISMATCH', new BadRequestException({ error: { code: 'PAYMENT_MISMATCH' } })],
    ['NOT_FOUND', new NotFoundException({ error: { code: 'NOT_FOUND' } })],
  ])('answers no when feature 17 refuses (%s), so 5a voids the card', async (_code, error) => {
    const { seller, cargo } = setup()
    cargo.confirmCargoBooking.mockRejectedValue(error)
    await expect(seller.confirm(payment)).resolves.toBe(false)
  })

  it('lets an unexpected failure through, so the maintenance pass asks again', async () => {
    const { seller, cargo } = setup()
    cargo.confirmCargoBooking.mockRejectedValue(new InternalServerErrorException('db down'))
    await expect(seller.confirm(payment)).rejects.toBeInstanceOf(InternalServerErrorException)
  })

  it('answers no for a payment with no cargo booking', async () => {
    const { seller, cargo } = setup()
    await expect(seller.confirm({ ...payment, cargo_booking_id: null })).resolves.toBe(false)
    expect(cargo.confirmCargoBooking).not.toHaveBeenCalled()
  })

  it("ends an unpaid hold through feature 17's releaseCargoBooking", async () => {
    const { seller, cargo } = setup()
    await seller.release(payment)
    expect(cargo.releaseCargoBooking).toHaveBeenCalledWith('CG-7K3M9Q')
  })
})
