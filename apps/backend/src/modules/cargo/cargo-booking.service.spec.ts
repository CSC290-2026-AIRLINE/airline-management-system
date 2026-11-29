import { ConflictException } from '@nestjs/common'
import { CargoBookingService, type BookingInput } from './cargo-booking.service'
import type { CargoEventsService } from './cargo-events.service'
import type { CargoOperationsService } from './cargo-operations.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const NOW = new Date('2026-11-10T12:00:00Z')
// Stands in for the shared SimulationClock.
const clock = { now: () => NOW }

jest.mock('./cargo-deps', () => ({
  getAircraftCapacity: jest.fn().mockResolvedValue({ holdLimitKg: 4000, sellableSeats: 180 }),
  seatsTakenOnFlight: jest.fn().mockResolvedValue(0),
  awbPrefix: jest.fn().mockReturnValue('999'),
}))

const INPUT: BookingInput = {
  routeId: 'r1',
  shipDate: '2026-11-12',
  commodityTypeId: 'ct1',
  goodsDescription: 'Fresh orchids',
  pieces: 2,
  declaredWeightKg: 100,
  declaredVolumeM3: 0.5,
  shipperName: 'Shipper',
  consigneeName: 'Consignee',
  consigneeAddress: 'Somewhere',
}

const quoteFor = (flightId: string) => ({
  flightId,
  flightNumber: 'FL1',
  depAt: NOW,
  arrAt: NOW,
  routeId: 'r1',
  distanceKm: 1000,
  commodityTypeId: 'ct1',
  handlingClass: 'perishable',
  chargeableKg: 100,
  rateId: 'rate1',
  ratePerKg: 2,
  minCharge: 50,
  charge: 200,
  currency: 'USD',
})

function makeTx() {
  return {
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn(),
    cargo_setting: { findMany: jest.fn().mockResolvedValue([]) },
    cargo_booking: {
      findMany: jest.fn().mockResolvedValue([]),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue({ id: 'new-booking' }),
      update: jest.fn().mockResolvedValue({}),
    },
    flight: { findUnique: jest.fn().mockResolvedValue({ aircraft_id: 'ac-1' }) },
    cargo_shipment_event: { findFirst: jest.fn().mockResolvedValue(null) },
  }
}

describe('CargoBookingService', () => {
  let tx: ReturnType<typeof makeTx>
  let ops: { conflictingBookingRef: jest.Mock }
  let events: { appendEvent: jest.Mock; writeNotice: jest.Mock }
  let service: CargoBookingService
  let runQuote: jest.SpyInstance

  beforeEach(() => {
    tx = makeTx()
    const db = { $transaction: jest.fn((fn: (t: unknown) => Promise<unknown>) => fn(tx)) }
    ops = { conflictingBookingRef: jest.fn() }
    events = { appendEvent: jest.fn().mockResolvedValue({ status_after: 'held' }), writeNotice: jest.fn().mockResolvedValue(undefined) }
    service = new CargoBookingService(
      db as never,
      events as unknown as CargoEventsService,
      ops as unknown as CargoOperationsService,
      clock as never,
    )
    runQuote = jest.spyOn(CargoBookingService.prototype as unknown as { runQuote: () => Promise<unknown> }, 'runQuote')
  })

  afterEach(() => runQuote.mockRestore())

  describe('createHeldBooking', () => {
    it('quotes again and takes the next flight when a clashing booking lands between the quote and the lock', async () => {
      runQuote.mockResolvedValueOnce(quoteFor('flight-A')).mockResolvedValueOnce(quoteFor('flight-B'))
      ops.conflictingBookingRef.mockImplementation((_tx: unknown, flightId: string) => (flightId === 'flight-A' ? 'CG-DANGER' : null))

      await service.createHeldBooking('cust-1', INPUT)
      expect(runQuote).toHaveBeenCalledTimes(2)
      expect(tx.cargo_booking.create).toHaveBeenCalledWith(
        expect.objectContaining({ data: expect.objectContaining({ flight_id: 'flight-B' }) }),
      )
    })

    it('refuses with HANDLING_CONFLICT only once every attempt clashed', async () => {
      runQuote.mockResolvedValue(quoteFor('flight-A'))
      ops.conflictingBookingRef.mockResolvedValue('CG-DANGER')

      const err = await service.createHeldBooking('cust-1', INPUT).catch((e) => e)
      expect(err).toBeInstanceOf(ConflictException)
      expect(err.response.error.code).toBe('HANDLING_CONFLICT')
      expect(runQuote).toHaveBeenCalledTimes(3)
      expect(tx.cargo_booking.create).not.toHaveBeenCalled()
    })
  })

  describe('quote: flight choice', () => {
    it('gives a tie on departure to the flight with more available weight', async () => {
      runQuote.mockRestore()
      const dep = new Date('2026-11-12T01:00:00Z')
      const quoteDb = {
        cargo_setting: { findMany: jest.fn().mockResolvedValue([]) },
        cargo_prohibited_item: { findMany: jest.fn().mockResolvedValue([]) },
        cargo_commodity_type: {
          findFirst: jest.fn().mockResolvedValue({
            handling_class: 'general',
            min_weight_kg: 1,
            max_weight_kg: 5000,
            max_piece_weight_kg: 500,
          }),
        },
        flight: {
          findMany: jest.fn().mockResolvedValue([
            { id: 'small', flight_number: 'FY1', dep_at: dep, arr_at: dep, aircraft_id: 'ac-small' },
            { id: 'big', flight_number: 'FY2', dep_at: dep, arr_at: dep, aircraft_id: 'ac-big' },
            { id: 'later', flight_number: 'FY3', dep_at: new Date(dep.getTime() + 3_600_000), arr_at: dep, aircraft_id: 'ac-big' },
          ]),
        },
        cargo_booking: { findMany: jest.fn().mockResolvedValue([]) },
        route: { findUnique: jest.fn().mockResolvedValue({ distance_km: 600 }) },
        cargo_rate: { findFirst: jest.fn().mockResolvedValue({ id: 'rate1', rate_per_kg: 1.4, min_charge: 50 }) },
      }
      // Reserve is 90 pax x 15 kg = 1350 kg: the small hold has 650 kg free, the big one 6650 kg.
      const { getAircraftCapacity } = jest.requireMock('./cargo-deps')
      getAircraftCapacity.mockImplementation((_db: unknown, id: string) =>
        Promise.resolve({ holdLimitKg: id === 'ac-small' ? 2000 : 8000, sellableSeats: 180 }),
      )
      ops.conflictingBookingRef.mockResolvedValue(null)
      const quoteService = new CargoBookingService(
        quoteDb as never,
        events as unknown as CargoEventsService,
        ops as unknown as CargoOperationsService,
        clock as never,
      )

      const q = await quoteService.quote(INPUT)
      expect(q.flightId).toBe('big')
    })
  })

  describe('confirmCargoBooking', () => {
    const heldRow = { id: 'b1', quoted_charge: '200.00', hold_expires_at: new Date(NOW.getTime() + 60_000), payment_id: null }

    it('appends confirmed at authorisation and leaves the Air Waybill and its notice for the capture', async () => {
      tx.$queryRaw.mockResolvedValueOnce([heldRow])
      tx.cargo_shipment_event.findFirst.mockResolvedValue({ status_after: 'held' })

      await expect(service.confirmCargoBooking('CG-ABCDEF', 'pay-1', 200)).resolves.toEqual({ bookingId: 'b1', idempotent: false })

      expect(events.appendEvent).toHaveBeenCalledWith(tx, {
        bookingId: 'b1',
        eventType: 'confirmed',
        actorType: 'system',
        withoutNotice: true,
      })
      expect(tx.cargo_booking.update).not.toHaveBeenCalled()
    })

    it('answers yes again for a booking it already booked, without a second event', async () => {
      tx.$queryRaw.mockResolvedValueOnce([heldRow])
      tx.cargo_shipment_event.findFirst.mockResolvedValue({ status_after: 'booked' })

      await expect(service.confirmCargoBooking('CG-ABCDEF', 'pay-1', 200)).resolves.toEqual({ bookingId: 'b1', idempotent: true })
      expect(events.appendEvent).not.toHaveBeenCalled()
    })

    it('refuses a lapsed hold and a wrong amount, so 5a voids the card', async () => {
      tx.$queryRaw.mockResolvedValueOnce([{ ...heldRow, hold_expires_at: new Date(NOW.getTime() - 1) }]).mockResolvedValueOnce([heldRow])
      tx.cargo_shipment_event.findFirst.mockResolvedValue({ status_after: 'held' })

      await expect(service.confirmCargoBooking('CG-ABCDEF', 'pay-1', 200)).rejects.toMatchObject({
        response: { error: { code: 'HOLD_EXPIRED' } },
      })
      await expect(service.confirmCargoBooking('CG-ABCDEF', 'pay-1', 150)).rejects.toMatchObject({
        response: { error: { code: 'PAYMENT_MISMATCH' } },
      })
      expect(events.appendEvent).not.toHaveBeenCalled()
    })
  })

  describe('issueAirWaybill', () => {
    it('takes the AWB advisory lock before reading the next serial, sets the waybill with the payment, and writes the notice', async () => {
      tx.$queryRaw.mockResolvedValueOnce([{ id: 'b1', payment_id: null, awb_number: null }]).mockResolvedValueOnce([{ next_serial: 42 }])
      tx.cargo_shipment_event.findFirst
        .mockResolvedValueOnce({ status_after: 'booked' })
        .mockResolvedValueOnce({ id: 'ev-confirmed', event_type: 'confirmed' })

      const result = await service.issueAirWaybill('CG-ABCDEF', 'pay-1')

      expect(result).toEqual({ bookingId: 'b1', awbNumber: '99900000420', idempotent: false })
      const lockCall = tx.$executeRaw.mock.calls.findIndex(([sql]: [TemplateStringsArray]) => sql.join('').includes('cargo-awb-serial'))
      expect(lockCall).toBeGreaterThanOrEqual(0)
      expect(tx.$executeRaw.mock.invocationCallOrder[lockCall]).toBeLessThan(tx.$queryRaw.mock.invocationCallOrder[1])
      expect(tx.cargo_booking.update).toHaveBeenCalledWith({
        where: { id: 'b1' },
        data: { payment_id: 'pay-1', awb_number: '99900000420', awb_issued_at: NOW, updated_at: NOW },
      })
      expect(events.writeNotice).toHaveBeenCalledWith(tx, 'b1', { id: 'ev-confirmed', event_type: 'confirmed' })
    })

    it('a repeat capture answers the waybill it already has and never issues a second one', async () => {
      tx.$queryRaw.mockResolvedValueOnce([{ id: 'b1', payment_id: 'pay-1', awb_number: '99900000420' }])

      await expect(service.issueAirWaybill('CG-ABCDEF', 'pay-1')).resolves.toEqual({
        bookingId: 'b1',
        awbNumber: '99900000420',
        idempotent: true,
      })
      expect(tx.$executeRaw).not.toHaveBeenCalled()
      expect(tx.cargo_booking.update).not.toHaveBeenCalled()
      expect(events.writeNotice).not.toHaveBeenCalled()
    })

    it('refuses a booking whose waybill belongs to another payment, or that was never confirmed', async () => {
      tx.$queryRaw
        .mockResolvedValueOnce([{ id: 'b1', payment_id: 'pay-other', awb_number: '99900000420' }])
        .mockResolvedValueOnce([{ id: 'b1', payment_id: null, awb_number: null }])
      tx.cargo_shipment_event.findFirst.mockResolvedValueOnce({ status_after: 'booked' }).mockResolvedValueOnce(null)

      await expect(service.issueAirWaybill('CG-ABCDEF', 'pay-1')).rejects.toBeInstanceOf(ConflictException)
      await expect(service.issueAirWaybill('CG-ABCDEF', 'pay-1')).rejects.toBeInstanceOf(ConflictException)
      expect(tx.cargo_booking.update).not.toHaveBeenCalled()
    })
  })

  describe('issueAirWaybill for a booking closed before the capture', () => {
    it.each(['cancelled', 'expired', 'rejected'])('a %s booking gets no waybill and no notice (BOOKING_CLOSED)', async (status) => {
      tx.$queryRaw.mockResolvedValueOnce([{ id: 'b1', payment_id: null, awb_number: null }])
      tx.cargo_shipment_event.findFirst.mockResolvedValueOnce({ status_after: status })

      await expect(service.issueAirWaybill('CG-ABCDEF', 'pay-1')).rejects.toMatchObject({
        response: { error: { code: 'BOOKING_CLOSED', details: { status } } },
      })
      expect(tx.$executeRaw).not.toHaveBeenCalled()
      expect(tx.cargo_booking.update).not.toHaveBeenCalled()
      expect(events.writeNotice).not.toHaveBeenCalled()
    })

    it('a booking waiting for a new flight is still the shipper’s and gets its waybill', async () => {
      tx.$queryRaw.mockResolvedValueOnce([{ id: 'b1', payment_id: null, awb_number: null }]).mockResolvedValueOnce([{ next_serial: 7 }])
      tx.cargo_shipment_event.findFirst
        .mockResolvedValueOnce({ status_after: 'rebook_required' })
        .mockResolvedValueOnce({ id: 'ev-confirmed', event_type: 'confirmed' })

      await expect(service.issueAirWaybill('CG-ABCDEF', 'pay-1')).resolves.toMatchObject({ awbNumber: '99900000070' })
    })
  })

  describe('releaseCargoBooking', () => {
    it('ends a held booking with an expired event through the transition table', async () => {
      tx.cargo_booking.findUnique.mockResolvedValue({ id: 'b1' })
      const lockedStatus = jest.fn().mockResolvedValue('held')
      Object.assign(events, { lockedStatus })

      await expect(service.releaseCargoBooking('CG-ABCDEF')).resolves.toBe(true)
      expect(lockedStatus).toHaveBeenCalledWith(tx, 'b1')
      expect(events.appendEvent).toHaveBeenCalledWith(tx, { bookingId: 'b1', eventType: 'expired', actorType: 'system' })
    })

    it('leaves a booking that is no longer held, or does not exist, alone', async () => {
      tx.cargo_booking.findUnique.mockResolvedValueOnce({ id: 'b1' }).mockResolvedValueOnce(null)
      Object.assign(events, { lockedStatus: jest.fn().mockResolvedValue('booked') })

      await expect(service.releaseCargoBooking('CG-ABCDEF')).resolves.toBe(false)
      await expect(service.releaseCargoBooking('CG-NOPE22')).resolves.toBe(false)
      expect(events.appendEvent).not.toHaveBeenCalled()
    })
  })
})
