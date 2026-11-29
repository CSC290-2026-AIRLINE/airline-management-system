import { ConflictException, NotFoundException } from '@nestjs/common'
import { CargoCustomerService } from './cargo-customer.service'
import { CargoEventsService } from './cargo-events.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const NOW = new Date('2026-11-10T12:00:00Z')
// Stands in for the shared SimulationClock.
const clock = { now: () => NOW }

jest.mock('./cargo-deps', () => ({
  getAircraftCapacity: jest.fn().mockResolvedValue({ holdLimitKg: 4000, sellableSeats: 180 }),
  seatsTakenOnFlight: jest.fn().mockReturnValue(0),
  refundFull: jest.fn().mockResolvedValue({ refundId: 'refund-1' }),
  releaseLivePayment: jest.fn().mockResolvedValue({ refundId: undefined }),
  refundFailed: (what: 'cancellation' | 'rejection', cause: unknown) =>
    jest.requireActual<typeof import('./cargo-deps')>('./cargo-deps').refundFailed(what, cause),
  loadedBaggageKg: jest.fn().mockReturnValue(null),
}))

function makeDb() {
  return {
    cargo_booking: { findUnique: jest.fn() },
    cargo_shipment_event: { findFirst: jest.fn(), create: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
    cargo_notice: { create: jest.fn() },
    $queryRaw: jest.fn(),
    $transaction: jest.fn((fn: (t: unknown) => Promise<unknown>) => fn({})),
  }
}

function makeEventsService() {
  return {
    appendEvent: jest.fn().mockResolvedValue({ status_after: 'cancelled', id: 'evt-c' }),
    lockedStatus: jest.fn(),
  }
}

describe('CargoCustomerService.cancelMyBooking', () => {
  let service: CargoCustomerService
  let db: ReturnType<typeof makeDb>
  let events: ReturnType<typeof makeEventsService>
  let tx: Record<string, unknown>

  beforeEach(() => {
    db = makeDb()
    events = makeEventsService()
    tx = {
      cargo_booking: db.cargo_booking,
      cargo_shipment_event: db.cargo_shipment_event,
      cargo_notice: db.cargo_notice,
      $queryRaw: db.$queryRaw,
    }
    db.$transaction.mockImplementation((fn: (t: unknown) => Promise<unknown>) => fn(tx))
    service = new CargoCustomerService(db as never, {} as never, events as unknown as CargoEventsService, clock as never)
  })

  it('held cancel has no refund and actor is customer', async () => {
    db.cargo_booking.findUnique.mockResolvedValue({
      id: 'b1',
      customer_id: 'cust-1',
      booking_ref: 'CB-000001',
      payment_id: 'pay-1',
      quoted_charge: '100.00',
    })
    events.lockedStatus.mockResolvedValue('held')

    const result = await service.cancelMyBooking('cust-1', 'b1')
    expect(result.status).toBe('cancelled')
    expect(events.appendEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: 'cancelled',
        actorType: 'customer',
      }),
    )
    expect(events.appendEvent).toHaveBeenCalledWith(expect.anything(), expect.not.objectContaining({ refundId: expect.anything() }))
  })

  it('booked cancel refunds once and passes refundId', async () => {
    db.cargo_booking.findUnique.mockResolvedValue({
      id: 'b1',
      customer_id: 'cust-1',
      booking_ref: 'CB-000001',
      payment_id: 'pay-1',
      quoted_charge: '100.00',
    })
    events.lockedStatus.mockResolvedValue('booked')

    const result = await service.cancelMyBooking('cust-1', 'b1')
    expect(result).toEqual({ status: 'cancelled', refundId: 'refund-1' })
    expect(events.appendEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        eventType: 'cancelled',
        actorType: 'customer',
        refundId: 'refund-1',
      }),
    )
  })

  it('returns 502 with real reason when refund fails on booked cancel', async () => {
    db.cargo_booking.findUnique.mockResolvedValue({
      id: 'b1',
      customer_id: 'cust-1',
      booking_ref: 'CB-000001',
      payment_id: 'pay-1',
      quoted_charge: '100.00',
    })
    events.lockedStatus.mockResolvedValue('booked')

    const { refundFull } = jest.requireMock('./cargo-deps')
    refundFull.mockRejectedValueOnce(new Error('check constraint violation'))

    const err = await service.cancelMyBooking('cust-1', 'b1').catch((e) => e)
    expect(err.getStatus()).toBe(502)
    expect(err.response.error.message).toContain('check constraint violation')
  })

  it('reads the status under the row lock in the same transaction as the cancel', async () => {
    db.cargo_booking.findUnique.mockResolvedValue({
      customer_id: 'cust-1',
      booking_ref: 'CB-000001',
      payment_id: null,
      quoted_charge: '100.00',
    })
    events.lockedStatus.mockResolvedValue('held')

    await service.cancelMyBooking('cust-1', 'b1')
    expect(events.lockedStatus).toHaveBeenCalledWith(tx, 'b1')
    expect(events.appendEvent).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: 'cancelled' }))
    expect(events.lockedStatus.mock.invocationCallOrder[0]).toBeLessThan(db.cargo_booking.findUnique.mock.invocationCallOrder[0])
  })

  it('refunds when a payment confirmed just before the lock was taken', async () => {
    // The confirm committed first, so the locked read sees 'booked' and the paid booking is refunded, not cancelled for free.
    db.cargo_booking.findUnique.mockResolvedValue({
      customer_id: 'cust-1',
      booking_ref: 'CB-000001',
      payment_id: 'pay-1',
      quoted_charge: '100.00',
    })
    events.lockedStatus.mockResolvedValue('booked')
    const { refundFull } = jest.requireMock('./cargo-deps')
    refundFull.mockClear()

    await service.cancelMyBooking('cust-1', 'b1')
    expect(refundFull).toHaveBeenCalledWith(tx, 'CB-000001', 'pay-1', 100, 'cancel', NOW)
  })

  it('a booked booking cancelled before its waybill ends its live payment through Feature 5, then cancels', async () => {
    // Confirmed at authorisation, not yet captured: no payment_id, so the payment is found by the booking.
    db.cargo_booking.findUnique.mockResolvedValue({
      customer_id: 'cust-1',
      booking_ref: 'CB-000001',
      payment_id: null,
      quoted_charge: '100.00',
    })
    events.lockedStatus.mockResolvedValue('booked')
    const { refundFull, releaseLivePayment } = jest.requireMock('./cargo-deps')
    refundFull.mockClear()
    releaseLivePayment.mockClear()

    await service.cancelMyBooking('cust-1', 'b1')
    expect(releaseLivePayment).toHaveBeenCalledWith({ cargoBookingId: 'b1', bookingRef: 'CB-000001', amount: 100, reason: 'cancel' })
    expect(refundFull).not.toHaveBeenCalled()
    expect(events.appendEvent).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: 'cancelled', refundId: undefined }))
  })

  it('a booked booking with its waybill is refunded on its payment as before, and nothing is released', async () => {
    db.cargo_booking.findUnique.mockResolvedValue({
      customer_id: 'cust-1',
      booking_ref: 'CB-000001',
      payment_id: 'pay-1',
      quoted_charge: '100.00',
    })
    events.lockedStatus.mockResolvedValue('booked')
    const { refundFull, releaseLivePayment } = jest.requireMock('./cargo-deps')
    refundFull.mockClear()
    releaseLivePayment.mockClear()

    await expect(service.cancelMyBooking('cust-1', 'b1')).resolves.toEqual({ status: 'cancelled', refundId: 'refund-1' })
    expect(refundFull).toHaveBeenCalledWith(tx, 'CB-000001', 'pay-1', 100, 'cancel', NOW)
    expect(releaseLivePayment).not.toHaveBeenCalled()
    expect(events.appendEvent).toHaveBeenCalledWith(tx, expect.objectContaining({ eventType: 'cancelled', refundId: 'refund-1' }))
  })

  it('returns 404 when booking not found', async () => {
    db.cargo_booking.findUnique.mockResolvedValue(null)
    await expect(service.cancelMyBooking('cust-1', 'b1')).rejects.toThrow(NotFoundException)
  })

  it('returns 409 when status does not allow cancel', async () => {
    db.cargo_booking.findUnique.mockResolvedValue({
      id: 'b1',
      customer_id: 'cust-1',
      booking_ref: 'CB-000001',
      payment_id: 'pay-1',
      quoted_charge: '100.00',
    })
    events.lockedStatus.mockResolvedValue('delivered')
    await expect(service.cancelMyBooking('cust-1', 'b1')).rejects.toThrow(ConflictException)
  })
})

describe('CargoCustomerService.trackBooking', () => {
  function setup() {
    const db = {
      cargo_booking: { findFirst: jest.fn().mockResolvedValue({ id: 'b1', booking_ref: 'CG-MFHYSH', awb_number: '99900000151' }) },
      cargo_shipment_event: { findMany: jest.fn().mockResolvedValue([{ status_after: 'booked' }]) },
    }
    const service = new CargoCustomerService(db as never, {} as never, {} as never, clock as never)
    return { db, service }
  }

  it('finds a booking reference typed in lower case', async () => {
    const { db, service } = setup()
    await service.trackBooking('cust-1', { ref: ' cg-mfhysh ' })
    expect(db.cargo_booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { customer_id: 'cust-1', booking_ref: 'CG-MFHYSH' } }),
    )
  })

  it('finds an Air Waybill typed with or without dashes', async () => {
    const { db, service } = setup()
    await service.trackBooking('cust-1', { awb: '999-0000015-1' })
    expect(db.cargo_booking.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { customer_id: 'cust-1', OR: [{ awb_number: '999-0000015-1' }, { awb_number: '99900000151' }] },
      }),
    )
  })
})
