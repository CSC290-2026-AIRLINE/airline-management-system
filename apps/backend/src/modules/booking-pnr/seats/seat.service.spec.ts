import type { BookingTransaction } from '../contracts'
import { SeatService } from './seat.service'

describe('SeatService', () => {
  const couponFind = jest.fn()
  const create = jest.fn()
  const updateMany = jest.fn()
  const findMany = jest.fn()
  const findFirst = jest.fn()
  const tx = {
    booking_coupon: { findFirst: couponFind },
    seat_assignment: { create, updateMany, findMany, findFirst },
  } as unknown as BookingTransaction
  const layout = { getSeatMap: jest.fn() }
  const service = new SeatService(layout)
  const choice = { bookingCouponId: 'coupon', flightId: 'flight', seatCode: '12A' }
  const expiry = new Date('2026-11-12T10:00:00Z')

  beforeEach(() => {
    jest.resetAllMocks()
    couponFind.mockResolvedValue({
      id: 'coupon',
      booking_segment_id: 'segment',
      booking_segment: { cabin: 'economy' },
      booking_passenger: { passenger_type: 'adult', other_booking_passenger: null, booking_service_request: [] },
    })
    layout.getSeatMap.mockResolvedValue({ rows: [{ seats: [{ seatCode: '12A', cabin: 'economy', type: 'exit', blocked: false }] }] })
    create.mockResolvedValue({})
    updateMany.mockResolvedValue({ count: 1 })
  })

  it('holds a permitted seat until the booking expiry', async () => {
    await service.holdForBooking(tx, 'booking', [choice], expiry)
    expect(create).toHaveBeenCalledWith({ data: expect.objectContaining({ status: 'held', seat_code: '12A', hold_expires_at: expiry }) })
  })

  it('rejects exit seats for passengers with an infant or assistance request', async () => {
    couponFind.mockResolvedValue({
      id: 'coupon',
      booking_segment_id: 'segment',
      booking_segment: { cabin: 'economy' },
      booking_passenger: { passenger_type: 'adult', other_booking_passenger: { id: 'infant' }, booking_service_request: [] },
    })
    await expect(service.holdForBooking(tx, 'booking', [choice], expiry)).rejects.toMatchObject({ code: 'SEAT_NOT_ALLOWED' })
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    ['a child', { passenger_type: 'child', other_booking_passenger: null, booking_service_request: [] }],
    [
      'a passenger with assistance',
      {
        passenger_type: 'adult',
        other_booking_passenger: null,
        booking_service_request: [{ status: 'requested', booking_segment_id: 'segment' }],
      },
    ],
  ])('rejects an exit seat for %s', async (_label, passenger) => {
    couponFind.mockResolvedValue({
      id: 'coupon',
      booking_segment_id: 'segment',
      booking_segment: { cabin: 'economy' },
      booking_passenger: passenger,
    })
    await expect(service.holdForBooking(tx, 'booking', [choice], expiry)).rejects.toMatchObject({ code: 'SEAT_NOT_ALLOWED' })
    expect(create).not.toHaveBeenCalled()
  })

  it('does not allow an infant to hold any seat', async () => {
    couponFind.mockResolvedValue({
      id: 'coupon',
      booking_segment_id: 'segment',
      booking_segment: { cabin: 'economy' },
      booking_passenger: { passenger_type: 'infant', other_booking_passenger: null, booking_service_request: [] },
    })
    await expect(service.holdForBooking(tx, 'booking', [choice], expiry)).rejects.toMatchObject({ code: 'SEAT_NOT_ALLOWED' })
    expect(create).not.toHaveBeenCalled()
  })

  it.each([
    ['a blocked seat', { seatCode: '12A', cabin: 'economy', type: 'standard', blocked: true }],
    ['a seat in a different cabin', { seatCode: '12A', cabin: 'business', type: 'standard', blocked: false }],
  ])('rejects %s', async (_label, seat) => {
    layout.getSeatMap.mockResolvedValue({ rows: [{ seats: [seat] }] })
    await expect(service.holdForBooking(tx, 'booking', [choice], expiry)).rejects.toMatchObject({ code: 'SEAT_NOT_ALLOWED' })
    expect(create).not.toHaveBeenCalled()
  })

  it('rejects malformed seat codes before querying the booking', async () => {
    await expect(service.holdForBooking(tx, 'booking', [{ ...choice, seatCode: '0A' }], expiry)).rejects.toMatchObject({
      code: 'SEAT_NOT_ALLOWED',
    })
    expect(couponFind).not.toHaveBeenCalled()
  })

  it('translates a concurrent duplicate seat into SEAT_UNAVAILABLE', async () => {
    create.mockRejectedValue({ code: 'P2002' })
    await expect(service.holdForBooking(tx, 'booking', [choice], expiry)).rejects.toMatchObject({ code: 'SEAT_UNAVAILABLE' })
  })

  it('confirms and releases the booking seats', async () => {
    await service.assignHeldForBooking(tx, 'booking', expiry)
    await service.releaseForBooking(tx, 'booking', expiry)
    expect(updateMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ data: expect.objectContaining({ status: 'assigned', assigned_at: expiry }) }),
    )
    expect(updateMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ data: expect.objectContaining({ status: 'released', released_at: expiry }) }),
    )
  })

  describe('retakeReleasedForBooking', () => {
    const expiredAt = new Date('2026-11-12T10:16:00Z')
    const released = (couponId: string, seatCode: string, releasedAt = expiredAt) => ({
      booking_coupon_id: couponId,
      flight_id: 'flight',
      seat_code: seatCode,
      fee_amount: 0,
      payment_id: null,
      released_at: releasedAt,
      booking_coupon: { booking_segment: { cabin: 'economy' } },
    })
    const now = new Date('2026-11-12T10:20:00Z')

    beforeEach(() => {
      layout.getSeatMap.mockResolvedValue({
        rows: [
          {
            seats: [
              { seatCode: '12A', cabin: 'economy', type: 'extra_legroom', blocked: false },
              { seatCode: '14C', cabin: 'economy', type: 'standard', blocked: false },
            ],
          },
        ],
      })
      findFirst.mockResolvedValue(null)
    })

    it('holds again the seats the expiry released when they are still free', async () => {
      // 14C was swapped out during the hold, before the expiry, and stays history.
      findMany.mockResolvedValue([released('coupon', '12A'), released('coupon', '14C', new Date('2026-11-12T10:05:00Z'))])

      await expect(service.retakeReleasedForBooking(tx, 'booking', now)).resolves.toBe(true)

      expect(findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { status: 'released', booking_coupon: { booking_id: 'booking', status: 'expired' } } }),
      )
      expect(create).toHaveBeenCalledTimes(1)
      expect(create).toHaveBeenCalledWith({
        data: expect.objectContaining({ booking_coupon_id: 'coupon', seat_code: '12A', status: 'held', hold_expires_at: now }),
      })
    })

    it('changes nothing and answers false when another booking took a seat', async () => {
      findMany.mockResolvedValue([released('coupon-1', '14C'), released('coupon-2', '12A')])
      findFirst.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'other' })

      await expect(service.retakeReleasedForBooking(tx, 'booking', now)).resolves.toBe(false)
      expect(create).not.toHaveBeenCalled()
    })

    it('answers false when the seat is blocked after an aircraft change', async () => {
      findMany.mockResolvedValue([released('coupon', '12A')])
      layout.getSeatMap.mockResolvedValue({ rows: [{ seats: [{ seatCode: '12A', cabin: 'economy', type: 'standard', blocked: true }] }] })

      await expect(service.retakeReleasedForBooking(tx, 'booking', now)).resolves.toBe(false)
      expect(create).not.toHaveBeenCalled()
    })

    it('answers true without changes when the hold had no seats', async () => {
      findMany.mockResolvedValue([])
      await expect(service.retakeReleasedForBooking(tx, 'booking', now)).resolves.toBe(true)
      expect(layout.getSeatMap).not.toHaveBeenCalled()
      expect(create).not.toHaveBeenCalled()
    })
  })
})
