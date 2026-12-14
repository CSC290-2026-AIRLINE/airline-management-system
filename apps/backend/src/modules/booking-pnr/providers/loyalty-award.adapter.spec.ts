import type { BookingTransaction, PricingPort } from '../contracts'
import { LoyaltyAwardAdapter } from './loyalty-award.adapter'

// The real DbService pulls in @nestjs/config (ESM only), which Jest cannot load. The tests never use it.
jest.mock('@backend/db/db.service', () => ({ DbService: class DbService {} }))

describe('LoyaltyAwardAdapter', () => {
  const awardAvailability = jest.fn()
  const redeem = jest.fn()
  const reverseRedemption = jest.fn()
  const milesForBooking = jest.fn()
  const quoteTaxes = jest.fn()
  const adapter = new LoyaltyAwardAdapter(
    { awardAvailability, redeem, reverseRedemption, milesForBooking } as never,
    { quoteTaxes } as unknown as PricingPort,
  )
  const taxes = { currency: 'THB', pricePerPassenger: 60, lines: [{ kind: 'tax', label: 'Airport tax', amount: 60 }] }

  beforeEach(() => {
    jest.resetAllMocks()
  })

  it('prices the miles for the party and the taxes for one passenger', async () => {
    awardAvailability.mockResolvedValue([{ open: true, available: true, milesTotal: 18000 }])
    quoteTaxes.mockResolvedValue(taxes)

    await expect(adapter.quoteAward({ flightId: 'flight-1', cabin: 'economy', passengerCount: 2 })).resolves.toEqual({
      miles: 18000,
      taxes,
    })
    expect(awardAvailability).toHaveBeenCalledWith([{ flightId: 'flight-1', cabin: 'economy' }], { adults: 2, children: 0, infants: 0 })
  })

  it('returns null when the cabin has no released award seats or is past the cutoff', async () => {
    awardAvailability.mockResolvedValue([{ open: true, available: false, milesTotal: 9000 }])
    quoteTaxes.mockResolvedValue(taxes)

    await expect(adapter.quoteAward({ flightId: 'flight-1', cabin: 'economy', passengerCount: 1 })).resolves.toBeNull()
  })

  it('redeems after the seats are held and maps the miles spent', async () => {
    redeem.mockResolvedValue({ milesSpent: 9000 })
    const tx = {} as BookingTransaction

    await expect(adapter.redeem(tx, 'booking-1')).resolves.toEqual({ milesSpent: 9000 })
    expect(redeem).toHaveBeenCalledWith(tx, 'booking-1', { seatsAlreadyHeld: true })
  })

  it('passes the reversal through and reports the miles it gave back', async () => {
    reverseRedemption.mockResolvedValue({ milesReturned: 9000, reversed: 1, skippedCouponIds: [] })
    const tx = {} as BookingTransaction

    await expect(adapter.reverseRedemption(tx, ['coupon-1'])).resolves.toEqual({ milesReturned: 9000 })
    expect(reverseRedemption).toHaveBeenCalledWith(tx, ['coupon-1'])
  })
})
