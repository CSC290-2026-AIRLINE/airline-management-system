import type { CheckInService } from '@backend/modules/checkin-boarding/checkin.service'
import type { CounterService } from '@backend/modules/checkin-boarding/counter.service'
import type { PaymentsCheckoutService } from '@backend/modules/payments-checkout/payments-checkout.service'
import type { PaymentRecord } from '@backend/modules/payments-checkout/payment.types'
import { CheckinSellerService } from './checkin-seller.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

function setup() {
  const payments = { registerSellerConfirmation: jest.fn() }
  const checkins = { seatFeePaid: jest.fn().mockResolvedValue(true) }
  const counter = { excessFeePaid: jest.fn().mockResolvedValue(true) }
  const seller = new CheckinSellerService(
    payments as unknown as PaymentsCheckoutService,
    checkins as unknown as CheckInService,
    counter as unknown as CounterService,
  )
  return { seller, payments, checkins, counter }
}

describe('CheckinSellerService', () => {
  it('registers itself as the seller of source feature 6', () => {
    const { payments } = setup()
    expect(payments.registerSellerConfirmation).toHaveBeenCalledWith(6, expect.any(Function))
  })

  it('asks feature 6 to sell the held seat of a seat payment', async () => {
    const { seller, checkins } = setup()
    const payment = { id: 'pay-1', purchase_ref: 'seat_assignment:lock-1', lines: [] } as unknown as PaymentRecord
    await expect(seller.confirm(payment)).resolves.toBe(true)
    expect(checkins.seatFeePaid).toHaveBeenCalledWith('lock-1', 'pay-1')
  })

  it('asks feature 6 to mark the bags on the lines of an excess-baggage payment', async () => {
    const { seller, counter } = setup()
    counter.excessFeePaid.mockResolvedValue(false)
    const payment = {
      id: 'pay-2',
      purchase_ref: 'check_in:ci-1:bags:2',
      lines: [{ source_ref: 'checked_bag:b1', amount: 1500 }],
    } as unknown as PaymentRecord
    await expect(seller.confirm(payment)).resolves.toBe(false)
    expect(counter.excessFeePaid).toHaveBeenCalledWith('ci-1', 'pay-2', [{ sourceRef: 'checked_bag:b1', amount: 1500 }])
  })

  it('says no to a purchase it does not know', async () => {
    const { seller, checkins, counter } = setup()
    await expect(seller.confirm({ id: 'pay-3', purchase_ref: 'upgrade:x', lines: [] } as unknown as PaymentRecord)).resolves.toBe(false)
    expect(checkins.seatFeePaid).not.toHaveBeenCalled()
    expect(counter.excessFeePaid).not.toHaveBeenCalled()
  })
})
