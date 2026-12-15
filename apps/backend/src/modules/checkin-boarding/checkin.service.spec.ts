import { Logger } from '@nestjs/common'
import type { Actor } from './actor'
import type { ScreeningProvider } from './providers/providers'
import { CheckInService } from './checkin.service'
import { SPECIMEN_LINE1, buildLine2, buildSpecimenLine2 } from './domain/mrz'
import { CheckInError } from './errors'
import { AIRPORTS, BOOKINGS, DEMO_NOW, FLIGHTS } from './providers/fixtures'
import {
  FixtureBookings,
  FixtureClock,
  FixtureFlights,
  FixturePassengers,
  FixturePayments,
  FixturePolice,
  FixturePricing,
  FixtureScreening,
  FixtureSeats,
  FixtureSettings,
  FixtureTiers,
  LoggerAudit,
  LoggerNotify,
} from './providers/fixture-providers'
import type { BookingPassenger, FlightRecord, PassengerProfile, PoliceProvider } from './providers/providers'
import { CheckInStore } from './store/checkin-store'

const cust: Actor = { userId: 'user-anna', staffId: null }
const staff: Actor = { userId: 'user-staff', staffId: 'staff-demo' }

/** The demo passenger Sara Lopez with a specimen passport: a different given name, so the name flags. */
const SARA_LINE1 = 'P<UTO' + 'LOPEZ'.padEnd(10, '<') + 'MARIA'.padEnd(29, '<')
const SARA_LINE2 = buildLine2({ number: 'UTO123456', nationality3: 'UTO', dob: '910829', sex: 'F', expiry: '300415' })

/** A second passenger with their own passport, for the seat hold ownership rule. */
const SECOND_LINE1 = 'P<UTO' + 'PASSENGER'.padEnd(10, '<') + 'SECOND'.padEnd(29, '<')
const SECOND_LINE2 = buildLine2({ number: 'SEC000001', nationality3: 'UTO', dob: '910829', sex: 'F', expiry: '300415' })

/** One extra passport holder, for the duplicate document rule. */
class PassengersWithExtra extends FixturePassengers {
  extra: PassengerProfile | null = null

  override async findByPassportNumber(n: string): Promise<PassengerProfile[]> {
    const rows = await super.findByPassportNumber(n)
    const extra = this.extra
    return extra && extra.passportNumber === n ? [...rows, extra] : rows
  }
}

/** The passport of the demo air marshal Narong Sukjai. */
const NARONG_LINE1 = 'P<THA' + 'SUKJAI<<NARONG'.padEnd(39, '<')
const NARONG_LINE2 = buildLine2({ number: 'TH1234567', nationality3: 'THA', dob: '850312', sex: 'M', expiry: '300415' })

function build(over: { police?: PoliceProvider; seats?: FixtureSeats; store?: CheckInStore; screening?: ScreeningProvider } = {}) {
  const clock = new FixtureClock()
  const store = over.store ?? new CheckInStore(clock)
  const passengers = new PassengersWithExtra()
  const seats = over.seats ?? new FixtureSeats(clock)
  const payments = new FixturePayments()
  const audit = new LoggerAudit()
  const notify = new LoggerNotify()
  const svc = new CheckInService(
    clock,
    new FixtureFlights(),
    new FixtureBookings(),
    passengers,
    seats,
    new FixturePricing(),
    payments,
    over.screening ?? new FixtureScreening(),
    over.police ?? new FixturePolice(),
    new FixtureTiers(),
    notify,
    audit,
    new FixtureSettings(),
    store,
  )
  return { svc, clock, store, passengers, payments, audit, notify, seats }
}

const addedBookings: BookingPassenger[] = []
const addedFlights: FlightRecord[] = []

function addBooking(booking: BookingPassenger): void {
  addedBookings.push(booking)
  BOOKINGS.push(booking)
}

function addFlight(flight: FlightRecord): void {
  addedFlights.push(flight)
  FLIGHTS.push(flight)
}

afterEach(() => {
  for (const booking of addedBookings.splice(0)) {
    const i = BOOKINGS.indexOf(booking)
    if (i >= 0) BOOKINGS.splice(i, 1)
  }
  for (const flight of addedFlights.splice(0)) {
    const i = FLIGHTS.indexOf(flight)
    if (i >= 0) FLIGHTS.splice(i, 1)
  }
  jest.restoreAllMocks()
})

describe('CheckInService.start', () => {
  it('a return trip is one passenger, checked in for the flight that is open now', async () => {
    const { svc, clock } = build()
    const anna = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    addBooking({ ...anna, flightId: 'flt-fy318' })
    // Both flights are open: the one departing first is checked in, with no "several passengers" question.
    const out = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(out.flight.id).toBe('flt-fy204')
    // FY 204 closed at 02:25Z, FY 318 is open until 02:40Z: the same passenger now checks in for the return.
    clock.set(new Date('2026-11-11T02:30:00.000Z'))
    const back = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(back.flight.id).toBe('flt-fy318')
    expect(back.id).not.toBe(out.id)
  })

  it('two flights open at once: once the first has its boarding pass, the second is the one to check in', async () => {
    const { svc } = build()
    const anna = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    addBooking({ ...anna, flightId: 'flt-fy318' })
    const first = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(first.flight.id).toBe('flt-fy204')
    // Not finished yet: coming back resumes the same check-in.
    expect((await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).id).toBe(first.id)
    await svc.submitDocument(cust, first.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    await svc.complete(cust, first.id)
    const second = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(second.flight.id).toBe('flt-fy318')
    expect(second.status).toBe('started')
    // The fixture asks a visa for Korea.
    await svc.submitDocument(cust, second.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2(), visaNumber: 'V1234567' })
    await svc.complete(cust, second.id)
    // Both done: the passenger gets the pass of the flight that leaves first.
    expect((await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).id).toBe(first.id)
  })

  it('a finished check-in is reopened for its pass, and its steps say it is already complete', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    await svc.complete(cust, c.id)
    const again = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(again).toMatchObject({ id: c.id, status: 'checked_in' })
    await expect(svc.boardingPass(cust, c.id)).resolves.toBeTruthy()
    const error = await svc
      .submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
      .catch((e: unknown) => e)
    expect((error as CheckInError).getResponse()).toMatchObject({
      error: { code: 'INVALID_STATE', message: 'This check-in is already complete' },
    })
  })

  it('a family on one PNR is told apart by the first name', async () => {
    const { svc } = build()
    const anna = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    addBooking({ ...anna, bookingPassengerId: 'bp-er224f-2', passengerId: 'pax-er224f-2', firstName: 'Lars' })
    await expect(svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).rejects.toMatchObject({
      code: 'VALIDATION',
      details: { reason: 'several_passengers', firstNames: [anna.firstName, 'Lars'] },
    })
    const lars = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson', firstName: 'lars' })
    expect(lars.passenger.firstName).toBe('Lars')
    await expect(svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson', firstName: 'Nobody' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('start creates a started check-in for a paid booking in the window', async () => {
    const { svc } = build()
    const view = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(view).toMatchObject({
      status: 'started',
      steps: { document: false, seat: false, baggage: false, boardingPass: false },
      window: { isOpen: true },
    })
    expect(view.booking).toEqual({ pnr: 'ER224F', bookingPassengerId: 'bp-er224f' })
  })

  it('customer view carries the bag and carry-on allowance', async () => {
    const { svc } = build()
    const view = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(view.allowance).toEqual({ freeKg: 20, tierBonusKg: 0, ratePerKg: 500, maxBagKg: 32, maxLinearCm: 158 })
    expect(view.carryOn).toEqual({ maxKg: 7, maxLengthCm: 56, maxWidthCm: 36, maxHeightCm: 23 })
  })

  it('start is idempotent and returns the checked-in passenger as-is', async () => {
    const { svc } = build()
    const a = await svc.start(cust, { pnr: 'EC224G', lastName: 'Saetang' })
    expect(a.status).toBe('checked_in')
    expect(await svc.start(cust, { pnr: 'EC224G', lastName: 'Saetang' })).toMatchObject({ id: a.id })
  })

  it('start rejects unknown PNR, unpaid booking, cancelled flight and a closed window', async () => {
    const { svc, clock } = build()
    addFlight({
      id: 'flt-test-cancelled',
      flightNumber: 'FY 999',
      serviceDate: '2026-11-11',
      depAt: new Date('2026-11-11T04:00:00.000Z'),
      status: 'cancelled',
      origin: AIRPORTS.BKK,
      destination: AIRPORTS.NRT,
      routeId: 'rt-bkk-nrt',
    })
    addBooking({
      bookingPassengerId: 'bp-test-unpaid',
      bookingId: 'bk-test-unpaid',
      pnr: 'XX000U',
      paid: false,
      flightId: 'flt-fy204',
      passengerId: 'pax-test-unpaid',
      firstName: 'Test',
      lastName: 'Unpaid',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    })
    addBooking({
      bookingPassengerId: 'bp-test-cancelled',
      bookingId: 'bk-test-cancelled',
      pnr: 'XX000C',
      paid: true,
      flightId: 'flt-test-cancelled',
      passengerId: 'pax-test-cancelled',
      firstName: 'Test',
      lastName: 'Cancelled',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    })

    await expect(svc.start(cust, { pnr: 'ZZ9999', lastName: 'Nobody' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(svc.start(cust, { pnr: 'XX000U', lastName: 'Unpaid' })).rejects.toMatchObject({
      code: 'NOT_ELIGIBLE',
      details: { reason: 'unpaid' },
    })
    await expect(svc.start(cust, { pnr: 'XX000C', lastName: 'Cancelled' })).rejects.toMatchObject({
      code: 'NOT_ELIGIBLE',
      details: { reason: 'flight_cancelled' },
    })

    clock.set(new Date(DEMO_NOW.getTime() + 2 * 3600_000))
    await expect(svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).rejects.toMatchObject({
      code: 'WINDOW_CLOSED',
      details: { closesAt: '2026-11-11T02:25:00.000Z' },
    })
  })

  /** A second coupon of a passenger: the other leg of a return trip. */
  const leg = (pnr: string, flightId: string, over: Partial<BookingPassenger> = {}): BookingPassenger => ({
    bookingPassengerId: `bp-${pnr.toLowerCase()}`,
    bookingId: `bk-${pnr.toLowerCase()}`,
    pnr,
    paid: true,
    cancelled: false,
    flightId,
    passengerId: `pax-${pnr.toLowerCase()}`,
    firstName: 'Test',
    lastName: 'Legs',
    cabin: 'economy',
    fareClass: 'Y',
    specialAssistance: [],
    isPolice: false,
    customerUserId: null,
    ...over,
  })

  it('a cancelled return leg does not stop the paid outbound flight', async () => {
    const { svc } = build()
    addBooking(leg('XX100A', 'flt-fy204'))
    addBooking(leg('XX100A', 'flt-fy318', { paid: false, cancelled: true }))
    const out = await svc.start(cust, { pnr: 'XX100A', lastName: 'Legs' })
    expect(out.flight.id).toBe('flt-fy204')
  })

  it('a cancelled first leg is skipped: the check-in starts on the leg that still flies', async () => {
    const { svc } = build()
    addBooking(leg('XX100B', 'flt-fy204', { paid: false, cancelled: true }))
    addBooking(leg('XX100B', 'flt-fy318'))
    const out = await svc.start(cust, { pnr: 'XX100B', lastName: 'Legs' })
    expect(out.flight.id).toBe('flt-fy318')
  })

  it('a leg on a cancelled flight is skipped when another leg still flies', async () => {
    const { svc } = build()
    addFlight({ ...FLIGHTS.find((f) => f.id === 'flt-fy204')!, id: 'flt-test-gone', status: 'cancelled' })
    addBooking(leg('XX100C', 'flt-test-gone'))
    addBooking(leg('XX100C', 'flt-fy318'))
    const out = await svc.start(cust, { pnr: 'XX100C', lastName: 'Legs' })
    expect(out.flight.id).toBe('flt-fy318')
  })

  it('a check-in started on a leg that was cancelled since is cancelled when the passenger comes back', async () => {
    const { svc, store } = build()
    const outbound = leg('XX100F', 'flt-fy204')
    addBooking(outbound)
    addBooking(leg('XX100F', 'flt-fy318'))
    const first = await svc.start(cust, { pnr: 'XX100F', lastName: 'Legs' })
    expect(first.flight.id).toBe('flt-fy204')
    // Feature 3 cancels the outbound leg; nobody tells feature 6.
    outbound.cancelled = true
    outbound.paid = false
    const second = await svc.start(cust, { pnr: 'XX100F', lastName: 'Legs' })
    expect(second.flight.id).toBe('flt-fy318')
    expect((await store.getCheckIn(first.id))?.status).toBe('cancelled')
  })

  it('a refused cancelled booking leaves no open check-in behind', async () => {
    const { svc, store } = build()
    const only = leg('XX100G', 'flt-fy204')
    addBooking(only)
    const first = await svc.start(cust, { pnr: 'XX100G', lastName: 'Legs' })
    only.cancelled = true
    await expect(svc.start(cust, { pnr: 'XX100G', lastName: 'Legs' })).rejects.toMatchObject({ details: { reason: 'booking_cancelled' } })
    expect((await store.getCheckIn(first.id))?.status).toBe('cancelled')
  })

  it('the payment is checked on the flight that is checked in, not on another leg', async () => {
    const { svc } = build()
    addBooking(leg('XX100D', 'flt-fy204', { paid: false }))
    addBooking(leg('XX100D', 'flt-fy318'))
    await expect(svc.start(cust, { pnr: 'XX100D', lastName: 'Legs' })).rejects.toMatchObject({
      code: 'NOT_ELIGIBLE',
      details: { reason: 'unpaid' },
    })
  })

  it('a cancelled booking is refused as cancelled, not as unpaid', async () => {
    const { svc } = build()
    addBooking(leg('XX100E', 'flt-fy204', { paid: false, cancelled: true }))
    const error = await svc.start(cust, { pnr: 'XX100E', lastName: 'Legs' }).catch((e: CheckInError) => e)
    expect(error).toMatchObject({ code: 'NOT_ELIGIBLE', details: { reason: 'booking_cancelled' } })
    expect((error as CheckInError).getResponse()).toMatchObject({ error: { message: 'The booking is cancelled' } })
  })

  it('start hands an existing check-in to the caller who proved the booking', async () => {
    const { svc, store, audit } = build()
    const other: Actor = { userId: 'user-other', staffId: null }
    const a = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    const spy = jest.spyOn(audit, 'record')
    const b = await svc.start(other, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(b.id).toBe(a.id)
    expect((await store.getCheckIn(a.id))!.status).toBe('started')
    // The alpha has no owner column: the check-in id is the only wall, so the old caller may still act on it.
    await expect(svc.get(cust, a.id)).resolves.toMatchObject({ id: a.id })
    await expect(svc.submitDocument(other, a.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })).resolves.toBeTruthy()
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ action: 'check_in.start', summary: 'resumed' }))
  })

  it('start audits the sensitive view of an existing check-in', async () => {
    const { svc, audit } = build()
    const other: Actor = { userId: 'user-other', staffId: null }
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const spy = jest.spyOn(audit, 'record')
    await svc.start(other, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ action: 'view_sensitive', isSensitive: true }))
  })

  it('start audits the new check-in', async () => {
    const { svc, audit } = build()
    const spy = jest.spyOn(audit, 'record')
    await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ action: 'check_in.start' }))
  })
})

describe('CheckInService owner rule', () => {
  const owned = () => {
    const anna = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    addBooking({ ...anna, pnr: 'OW224F', bookingPassengerId: 'bp-owned', passengerId: 'pax-owned', customerUserId: cust.userId })
  }

  it('a check-in on a booking with an owner is only open to that owner and to staff', async () => {
    owned()
    const { svc } = build()
    const other: Actor = { userId: 'user-other', staffId: null }
    const c = await svc.start(cust, { pnr: 'OW224F', lastName: 'Eriksson' })
    await expect(svc.get(other, c.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(svc.get(cust, c.id)).resolves.toMatchObject({ id: c.id })
    await expect(svc.get(staff, c.id)).resolves.toMatchObject({ id: c.id })
  })

  it('a stranger can neither start nor resume a check-in on a booking with an owner', async () => {
    owned()
    const { svc, store } = build()
    const other: Actor = { userId: 'user-other', staffId: null }
    await expect(svc.start(other, { pnr: 'OW224F', lastName: 'Eriksson' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await store.findActiveCheckInByBookingPassenger('bp-owned', 'flt-fy204')).toBeNull()
    const c = await svc.start(cust, { pnr: 'OW224F', lastName: 'Eriksson' })
    await expect(svc.start(other, { pnr: 'OW224F', lastName: 'Eriksson' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(svc.start(staff, { pnr: 'OW224F', lastName: 'Eriksson' })).resolves.toMatchObject({ id: c.id })
  })

  it('only the owner may give a seat hold back', async () => {
    owned()
    const { svc, seats } = build()
    const other: Actor = { userId: 'user-other', staffId: null }
    const c = await svc.start(cust, { pnr: 'OW224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    await expect(svc.releaseSeat(other, lock.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await seats.lock(lock.id)).not.toBeNull()
    await svc.releaseSeat(cust, lock.id)
    expect(await seats.lock(lock.id)).toBeNull()
    await expect(svc.releaseSeat(other, 'lock-unknown')).resolves.toBeUndefined()
  })
})

describe('CheckInService cancellation', () => {
  it('a cancelled flight cancels the check-in on its next read and offloads the bags', async () => {
    const { svc, store } = build()
    const pim = (await store.listCheckInsByFlight('flt-fy204')).find((c) => c.booking_passenger_id === 'bp-ec224g')!
    const bag = await store.createBag({
      check_in_id: pim.id,
      weight_kg: 10,
      excess_kg: 0,
      rate_per_kg: 500,
      excess_fee: 0,
      weighed_by: 'staff-demo',
      tag_number: '0402000009',
      status: 'tagged',
    })
    const flight = FLIGHTS.find((f) => f.id === 'flt-fy204')!
    flight.status = 'cancelled'
    try {
      expect((await svc.get(staff, pim.id)).status).toBe('cancelled')
    } finally {
      flight.status = 'scheduled'
    }
    expect((await store.getBag(bag.id))?.status).toBe('offloaded')
    expect((await store.getCheckIn(pim.id))?.status).toBe('cancelled')
  })

  it('a cancelled flight leaves a weighed bag with no tag as it is, and still tells the passenger', async () => {
    const { svc, store, notify } = build()
    const pim = (await store.listCheckInsByFlight('flt-fy204')).find((c) => c.booking_passenger_id === 'bp-ec224g')!
    const bag = await store.createBag({
      check_in_id: pim.id,
      weight_kg: 30,
      excess_kg: 10,
      rate_per_kg: 500,
      excess_fee: 5000,
      weighed_by: 'staff-demo',
    })
    const sent = jest.spyOn(notify, 'send')
    const flight = FLIGHTS.find((f) => f.id === 'flt-fy204')!
    flight.status = 'cancelled'
    try {
      expect((await svc.get(staff, pim.id)).status).toBe('cancelled')
    } finally {
      flight.status = 'scheduled'
    }
    expect((await store.getBag(bag.id))?.status).toBe('weighed')
    expect(sent).toHaveBeenCalledWith('check_in_cancelled', expect.objectContaining({ checkInId: pim.id }))
  })

  it('a cancelled booking cancels the check-in on its next read', async () => {
    const { svc, store } = build()
    const nok = (await store.listCheckInsByFlight('flt-fy204')).find((c) => c.booking_passenger_id === 'bp-pl224a')!
    const booking = BOOKINGS.find((b) => b.pnr === 'PL224A')!
    booking.cancelled = true
    try {
      expect((await svc.get(staff, nok.id)).status).toBe('cancelled')
    } finally {
      booking.cancelled = false
    }
  })
})

describe('CheckInService.get', () => {
  it('answers NOT_FOUND for an unknown check-in and a staff member may read it', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    // The alpha has no owner column: a customer who knows the check-in id may read it.
    await expect(svc.get({ userId: 'user-other', staffId: null }, c.id)).resolves.toMatchObject({ id: c.id })
    await expect(svc.get(cust, 'ci-unknown')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(svc.get(staff, c.id)).resolves.toBeTruthy()
  })

  it('get audits view_sensitive once a document exists', async () => {
    const { svc, audit } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    const spy = jest.spyOn(audit, 'record')
    await svc.get(cust, c.id)
    expect(spy).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'view_sensitive' }))
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    spy.mockClear()
    await svc.get(cust, c.id)
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ action: 'view_sensitive', isSensitive: true }))
  })
})

describe('CheckInService.submitDocument', () => {
  it('accepts the specimen, flags nothing for Anna, fills her profile, stores only last4', async () => {
    const { svc, store, passengers } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    const v = await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    expect(v.document).toMatchObject({ numberLast4: '02C3', nameMismatch: false, visaRequired: false, issuingCountry: 'ut' })
    expect(v.steps.document).toBe(true)
    expect(JSON.stringify(await store.getDocumentByCheckIn(c.id))).not.toContain('L898902C3')
    expect(await passengers.byId('pax-er224f')).toMatchObject({ passportNumber: 'L898902C3', nationality: 'ut' })
  })

  it('reads the date of birth century from the clock, not from a fixed year', async () => {
    const { svc, clock, passengers } = build()
    clock.set(new Date('2025-06-01T00:00:00.000Z'))
    addFlight({
      id: 'flt-test-2025',
      flightNumber: 'FY 998',
      serviceDate: '2025-06-01',
      depAt: new Date('2025-06-01T12:00:00.000Z'),
      status: 'scheduled',
      origin: AIRPORTS.BKK,
      destination: AIRPORTS.NRT,
      routeId: 'rt-bkk-nrt',
    })
    addBooking({
      bookingPassengerId: 'bp-test-1926',
      bookingId: 'bk-test-1926',
      pnr: 'YR204F',
      paid: true,
      flightId: 'flt-test-2025',
      passengerId: 'pax-test-1926',
      firstName: 'Anna',
      lastName: 'Eriksson',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    })
    // The passport holder was born in 1926: with the clock on 2025 the MRZ year 26 must read 1926, not 2026.
    passengers.extra = {
      id: 'pax-other',
      firstName: 'Anna',
      lastName: 'Eriksson',
      dateOfBirth: '1926-01-15',
      gender: 'F',
      nationality: 'ut',
      passportNumber: 'L898902C3',
    }
    const c = await svc.start(cust, { pnr: 'YR204F', lastName: 'Eriksson' })
    const l2 = buildLine2({ number: 'L898902C3', nationality3: 'UTO', dob: '260115', sex: 'F', expiry: '300415' })
    await expect(svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: l2 })).resolves.toBeTruthy()
  })

  it('names the failed MRZ check', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    const l2 = buildSpecimenLine2()
    await expect(
      svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: l2.slice(0, 21) + '310415' + l2.slice(27) }),
    ).rejects.toMatchObject({ code: 'MRZ_INVALID', details: { failedCheck: 'expiry' } })
  })

  it('blocks a passport expiring within 6 months', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    const l2 = buildLine2({ number: 'L898902C3', nationality3: 'UTO', dob: '740812', sex: 'F', expiry: '270401' })
    await expect(svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: l2 })).rejects.toMatchObject({
      code: 'PASSPORT_EXPIRING',
    })
  })

  it('requires a visa number when the table says so', async () => {
    const { svc } = build()
    addBooking({
      bookingPassengerId: 'bp-test-visa',
      bookingId: 'bk-test-visa',
      pnr: 'VS318X',
      paid: true,
      flightId: 'flt-fy318',
      passengerId: 'pax-ec338d',
      firstName: 'Sara',
      lastName: 'Lopez',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    })
    const c = await svc.start(cust, { pnr: 'VS318X', lastName: 'Lopez' })
    await expect(svc.submitDocument(cust, c.id, { mrzLine1: SARA_LINE1, mrzLine2: SARA_LINE2 })).rejects.toMatchObject({
      code: 'VISA_REQUIRED',
    })
    const v = await svc.submitDocument(cust, c.id, { mrzLine1: SARA_LINE1, mrzLine2: SARA_LINE2, visaNumber: 'V123' })
    expect(v.document).toMatchObject({ visaRequired: true, visaNumber: 'V123', nameMismatch: true })
  })

  it('blocks a duplicate passport with a different identity and passes the same identity', async () => {
    const { svc, passengers } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    passengers.extra = {
      id: 'pax-other',
      firstName: 'Someone',
      lastName: 'Else',
      dateOfBirth: '1974-08-12',
      gender: 'F',
      nationality: 'ut',
      passportNumber: 'L898902C3',
    }
    await expect(svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })).rejects.toMatchObject({
      code: 'DUPLICATE_DOCUMENT',
    })
    passengers.extra = {
      id: 'pax-other',
      firstName: 'Anna',
      lastName: 'Eriksson',
      dateOfBirth: '1974-08-12',
      gender: 'F',
      nationality: 'ut',
      passportNumber: 'L898902C3',
    }
    await expect(svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })).resolves.toMatchObject({
      document: { numberLast4: '02C3' },
    })
  })

  it('a hyphen in the booking name is not another passenger', async () => {
    const { svc, passengers } = build()
    addBooking({
      bookingPassengerId: 'bp-test-hyphen',
      bookingId: 'bk-test-hyphen',
      pnr: 'HY204F',
      paid: true,
      flightId: 'flt-fy204',
      passengerId: 'pax-test-hyphen',
      firstName: 'Anne-Marie',
      lastName: 'Eriksson',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    })
    passengers.extra = {
      id: 'pax-other',
      firstName: 'Anne Marie',
      lastName: 'Eriksson',
      dateOfBirth: '1974-08-12',
      gender: 'F',
      nationality: 'ut',
      passportNumber: 'L898902C3',
    }
    const c = await svc.start(cust, { pnr: 'HY204F', lastName: 'Eriksson' })
    await expect(svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })).resolves.toBeTruthy()
  })

  it('puts a held passenger on hold and later steps say ON_HOLD', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    const l2 = buildLine2({ number: 'HLD000000', nationality3: 'UTO', dob: '740812', sex: 'F', expiry: '300415' })
    const v = await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: l2 })
    expect(v.status).toBe('on_hold')
    await expect(svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '7E' })).rejects.toMatchObject({ code: 'ON_HOLD' })
    await expect(svc.complete(cust, c.id)).rejects.toMatchObject({ code: 'ON_HOLD' })
  })

  describe('a held check-in follows feature 7', () => {
    /** Holds at the passport step, then answers whatever the test sets as the current status. */
    class ScriptedScreening implements ScreeningProvider {
      checks = 0
      current: 'clear' | 'held' | 'denied' | 'not_screened' = 'held'
      recheck: 'clear' | 'held' = 'held'
      check(): Promise<{ runId: string; outcome: 'clear' | 'held' }> {
        this.checks += 1
        return Promise.resolve({
          runId: `00000000-0000-4000-8000-00000000000${this.checks}`,
          outcome: this.checks === 1 ? 'held' : this.recheck,
        })
      }
      status(): Promise<'clear' | 'held' | 'denied' | 'not_screened'> {
        return Promise.resolve(this.current)
      }
    }

    async function heldCheckIn(screening: ScriptedScreening) {
      const built = build({ screening })
      const c = await built.svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
      await built.svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
      return { ...built, id: c.id }
    }

    it('stays on hold while feature 7 still holds the passenger', async () => {
      const screening = new ScriptedScreening()
      const { svc, id } = await heldCheckIn(screening)
      expect((await svc.get(cust, id)).status).toBe('on_hold')
    })

    it('opens again once security released the passenger, so the seat step works', async () => {
      const screening = new ScriptedScreening()
      const { svc, id } = await heldCheckIn(screening)
      screening.current = 'clear'
      expect((await svc.get(cust, id)).status).toBe('started')
      await expect(svc.holdSeat(cust, 'flt-fy204', { checkInId: id, seatCode: '7E' })).resolves.toBeTruthy()
    })

    it('goes back to checked in when the hold came after the boarding pass', async () => {
      const { svc, store } = build()
      const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
      await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
      await svc.complete(cust, c.id)
      // Feature 7 screened again after the pass and held the passenger; the fixture has no hold on record, so the
      // next read screens again and security lets the passenger go.
      await store.updateCheckIn(c.id, { status: 'on_hold' })
      expect((await svc.get(cust, c.id)).status).toBe('checked_in')
    })

    it('is denied once security confirmed the match', async () => {
      const screening = new ScriptedScreening()
      const { svc, id } = await heldCheckIn(screening)
      screening.current = 'denied'
      expect((await svc.get(cust, id)).status).toBe('denied')
    })

    it('screens again a passenger who was held because screening could not run', async () => {
      const screening = new ScriptedScreening()
      const { svc, store, id } = await heldCheckIn(screening)
      screening.current = 'not_screened'
      screening.recheck = 'clear'
      expect((await svc.get(cust, id)).status).toBe('started')
      expect(screening.checks).toBe(2)
      expect((await store.getCheckIn(id))?.screening_run_id).toBe('00000000-0000-4000-8000-000000000002')
    })

    it('keeps the hold, and its run id, when screening still cannot run', async () => {
      const screening = new ScriptedScreening()
      const { svc, store, id } = await heldCheckIn(screening)
      screening.current = 'not_screened'
      expect((await svc.get(cust, id)).status).toBe('on_hold')
      expect((await store.getCheckIn(id))?.screening_run_id).toBe('00000000-0000-4000-8000-000000000001')
    })
  })

  it('never logs an MRZ line', async () => {
    const { svc } = build()
    const log = jest.spyOn(Logger.prototype, 'log')
    const warn = jest.spyOn(Logger.prototype, 'warn')
    const error = jest.spyOn(Logger.prototype, 'error')
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    for (const spy of [log, warn, error]) {
      for (const call of spy.mock.calls) {
        expect(String(call[0])).not.toContain(SPECIMEN_LINE1)
        expect(JSON.stringify(call)).not.toContain('L898902C3')
      }
    }
  })

  it('refuses a passport whose issuing country cannot be mapped', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await expect(
      svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1.replace('UTO', 'XXA'), mrzLine2: buildSpecimenLine2() }),
    ).rejects.toMatchObject({ code: 'MRZ_INVALID', details: { failedCheck: 'issuing_country' } })
  })

  it('stores the visa number only when the destination needs a visa', async () => {
    const { svc } = build()
    // Anna flies to NRT (jp) and her passport is 'ut': no visa is needed, so the number is not kept.
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    const v = await svc.submitDocument(cust, c.id, {
      mrzLine1: SPECIMEN_LINE1,
      mrzLine2: buildSpecimenLine2(),
      visaNumber: 'V999',
    })
    expect(v.document).toMatchObject({ visaNumber: null, visaRequired: false })
  })
})

describe('the check-in id', () => {
  it('is a v4 UUID', async () => {
    const { svc } = build()
    const view = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(view.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  })
})

describe('the seat map', () => {
  it('shows the seat of the check-in the caller passes and hides the other cabin', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '18B' })
    await svc.confirmSeat(cust, c.id, { lockId: lock.id })

    const map = await svc.seatMap(cust, 'flt-fy204', c.id)
    const seats = map.rows.flatMap((row) => row.seats)
    expect(seats.find((seat) => seat.code === '18B')?.status).toBe('mine')
    expect(seats.find((seat) => seat.code === '1C')?.status).toBe('blocked')

    // Without the check-in there is no viewer: no seat is mine and no cabin is hidden.
    const plain = await svc.seatMap(cust, 'flt-fy204')
    const plainSeats = plain.rows.flatMap((row) => row.seats)
    expect(plainSeats.some((seat) => seat.status === 'mine')).toBe(false)
    expect(plainSeats.find((seat) => seat.code === '1C')?.status).not.toBe('blocked')
  })
})

describe('CheckInService notifications', () => {
  it('notifies with the F13 type codes', async () => {
    const { svc, notify } = build()
    const spy = jest.spyOn(notify, 'send')
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    await svc.complete(cust, c.id)
    expect(spy).toHaveBeenCalledWith('boarding_pass_issued', expect.objectContaining({ checkInId: c.id }))
    expect(spy).toHaveBeenCalledWith('check_in_completed', expect.objectContaining({ checkInId: c.id }))
  })
})

describe('CheckInService seats', () => {
  it('refuses an exit row for special assistance', async () => {
    const { svc, store } = build()
    const somchai = (await store.listCheckInsByFlight('flt-fy204')).find((c) => c.booking_passenger_id === 'bp-sa224b')!
    await store.updateCheckIn(somchai.id, { status: 'started' })
    await expect(svc.holdSeat(staff, 'flt-fy204', { checkInId: somchai.id, seatCode: '12A' })).rejects.toMatchObject({
      code: 'VALIDATION',
      details: { reason: 'exit_row_special_assistance' },
    })
  })

  it('holdSeat refuses a check-in that belongs to another flight', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    await expect(svc.holdSeat(cust, 'flt-fy318', { checkInId: c.id, seatCode: '5C' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('confirmSeat refuses a seat hold that belongs to another check-in', async () => {
    const { svc, payments, seats } = build()
    addBooking({
      bookingPassengerId: 'bp-test-second',
      bookingId: 'bk-test-second',
      pnr: 'XX204B',
      paid: true,
      flightId: 'flt-fy204',
      passengerId: 'pax-test-second',
      firstName: 'Second',
      lastName: 'Passenger',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    })
    const other: Actor = { userId: 'user-other', staffId: null }
    const a = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, a.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const b = await svc.start(other, { pnr: 'XX204B', lastName: 'Passenger' })
    await svc.submitDocument(other, b.id, { mrzLine1: SECOND_LINE1, mrzLine2: SECOND_LINE2 })

    const lock = await svc.holdSeat(other, 'flt-fy204', { checkInId: b.id, seatCode: '4A' })
    await expect(svc.confirmSeat(cust, a.id, { lockId: lock.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(payments.charges).toHaveLength(0)
    expect(await seats.assigned('bp-test-second', 'flt-fy204')).toBeNull()
  })

  it('a seat hold survives a restart of the service', async () => {
    const first = build()
    const c = await first.svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await first.svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await first.svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    // A new service over the same seats and store: nothing may live in the old one.
    const second = build({ seats: first.seats, store: first.store })
    const view = await second.svc.confirmSeat(cust, c.id, { lockId: lock.id })
    expect(view.seat).toMatchObject({ code: '4A', fee: 250, paymentId: 'pay-1' })
  })

  it('confirmSeat answers ON_HOLD for a passenger security is holding', async () => {
    const { svc, seats, store } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '7E' })
    await store.updateCheckIn(c.id, { status: 'on_hold' })
    await expect(svc.confirmSeat(cust, c.id, { lockId: lock.id })).rejects.toMatchObject({ code: 'ON_HOLD' })
    expect(await seats.assigned('bp-er224f', 'flt-fy204')).toBeNull()
  })

  it('an expired seat hold is refused and nothing is charged', async () => {
    const { svc, clock, payments } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    clock.set(new Date(clock.now().getTime() + 6 * 60_000))
    await expect(svc.confirmSeat(cust, c.id, { lockId: lock.id })).rejects.toMatchObject({ code: 'LOCK_EXPIRED' })
    expect(payments.charges).toHaveLength(0)
  })

  it('a seat fee goes to feature 5 with one seat_fee line, and the hold is stretched to the 15-minute payment window', async () => {
    const { svc, payments, clock } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    // The plain hold is five minutes.
    expect(new Date(lock.expiresAt).getTime() - clock.now().getTime()).toBe(5 * 60_000)
    const deadline = new Date(clock.now().getTime() + 15 * 60_000)
    const view = await svc.confirmSeat(cust, c.id, { lockId: lock.id })
    expect(view.pendingPayment).toBeNull()
    expect(payments.charges).toEqual([
      {
        amount: 250,
        currency: 'THB',
        purpose: 'seat',
        reference: `seat_assignment:${lock.id}`,
        bookingId: 'bk-er224f',
        lines: [{ description: 'Seat 4A', amount: 250, sourceRef: `seat_assignment:${lock.id}` }],
        expiresAt: deadline,
      },
    ])
  })

  it('the stretched hold and the payment end at the same instant, and a second Pay keeps that instant', async () => {
    const { svc, payments, seats, clock } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    const charge = jest
      .spyOn(payments, 'charge')
      .mockResolvedValue({ paymentId: 'pay-9', status: 'pending', checkoutUrl: 'https://pay.example/9' })

    await svc.confirmSeat(cust, c.id, { lockId: lock.id })
    const deadline = charge.mock.calls[0][0].expiresAt
    expect(deadline).toEqual(new Date(clock.now().getTime() + 15 * 60_000))
    expect((await seats.lock(lock.id))?.expiresAt).toBe(deadline?.toISOString())

    // Six minutes on, the passenger presses Pay again: the hold is not stretched a second time.
    clock.set(new Date(clock.now().getTime() + 6 * 60_000))
    await svc.confirmSeat(cust, c.id, { lockId: lock.id })
    expect(charge.mock.calls[1][0].expiresAt).toEqual(deadline)
    expect((await seats.lock(lock.id))?.expiresAt).toBe(deadline?.toISOString())
  })

  it('a hold that cannot be stretched any more is LOCK_EXPIRED and nothing is charged', async () => {
    const { svc, payments, seats } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    // The lock goes between reading it and stretching it.
    jest.spyOn(seats, 'extendHold').mockResolvedValue(false)
    await expect(svc.confirmSeat(cust, c.id, { lockId: lock.id })).rejects.toMatchObject({ code: 'LOCK_EXPIRED' })
    expect(payments.charges).toHaveLength(0)
  })

  it('a seat without a fee keeps its five-minute hold and is confirmed without a payment', async () => {
    const { svc, payments, seats } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const extend = jest.spyOn(seats, 'extendHold')
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '18B' })
    expect(lock.fee).toBe(0)
    await svc.confirmSeat(cust, c.id, { lockId: lock.id })
    expect(extend).not.toHaveBeenCalled()
    expect(payments.charges).toHaveLength(0)
  })

  it("a seat paid on the provider page is not the passenger's until feature 5 reports it paid", async () => {
    const { svc, payments, seats } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    jest.spyOn(payments, 'charge').mockResolvedValue({ paymentId: 'pay-9', status: 'pending', checkoutUrl: 'https://pay.example/9' })

    const view = await svc.confirmSeat(cust, c.id, { lockId: lock.id })
    expect(view.pendingPayment).toEqual({ paymentId: 'pay-9', checkoutUrl: 'https://pay.example/9' })
    expect(view.seat).toBeNull()
    expect(await seats.assigned('bp-er224f', 'flt-fy204')).toBeNull()

    // Feature 5 asks once the card is authorised, and may ask again for the same payment.
    await expect(svc.seatFeePaid(lock.id, 'pay-9')).resolves.toBe(true)
    await expect(svc.seatFeePaid(lock.id, 'pay-9')).resolves.toBe(true)
    expect(await seats.assigned('bp-er224f', 'flt-fy204')).toMatchObject({ seatCode: '4A', paymentId: 'pay-9' })
    expect((await svc.get(cust, c.id)).seat).toMatchObject({ code: '4A', fee: 250, paymentId: 'pay-9' })
  })

  it('feature 5 is told no for a seat hold that ran out, so the card is never charged', async () => {
    const { svc, clock, seats } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    clock.set(new Date(clock.now().getTime() + 6 * 60_000))
    await expect(svc.seatFeePaid(lock.id, 'pay-9')).resolves.toBe(false)
    await expect(svc.seatFeePaid('lock-unknown', 'pay-9')).resolves.toBe(false)
    expect(await seats.assigned('bp-er224f', 'flt-fy204')).toBeNull()
  })

  it('a seat fee feature 5 could not take leaves the seat unassigned', async () => {
    const { svc, payments, seats } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    jest.spyOn(payments, 'charge').mockResolvedValue({ paymentId: 'pay-9', status: 'failed', checkoutUrl: null })
    await expect(svc.confirmSeat(cust, c.id, { lockId: lock.id })).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect(await seats.assigned('bp-er224f', 'flt-fy204')).toBeNull()
  })

  it('charges a paid seat, confirms, and a later change updates the pass in place', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })

    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    expect(lock.fee).toBe(250)
    const confirmed = await svc.confirmSeat(cust, c.id, { lockId: lock.id })
    expect(confirmed.seat).toMatchObject({ code: '4A', fee: 250, paymentId: 'pay-1' })

    const pass = await svc.complete(cust, c.id)
    expect(pass.seat).toBe('4A')

    const lock2 = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '18B' })
    await svc.confirmSeat(cust, c.id, { lockId: lock2.id })
    const after = await svc.boardingPass(cust, c.id)
    expect(after.seat).toBe('18B')
    expect(after.reference).toBe(pass.reference)
  })
})

describe('CheckInService.complete', () => {
  it('assigns a free standard seat, sets checked_in_at, group 4 for Anna', async () => {
    const { svc, store } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const p = await svc.complete(cust, c.id)
    expect(p.seat).toMatch(/^(?:[6-9]|1[0-9]|20)[A-F]$/)
    expect(p.boardingGroup).toBe(4)
    expect(p.gate).toBe('A1')
    expect(p.boardingAt).toBe('2026-11-11T02:45:00.000Z')
    expect(p.reference).toMatch(/^[A-HJ-NP-Z2-9]{8}$/)
    expect(p.qrPayload).toBe(p.reference)
    expect((await svc.get(cust, c.id)).status).toBe('checked_in')
    expect((await store.getCheckIn(c.id))!.checked_in_at).toEqual(new Date(DEMO_NOW))
  })

  it('two completes at the same moment leave one pass, and it shows the seat the passenger really holds', async () => {
    const { svc, store, seats } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const [a, b] = await Promise.all([svc.complete(cust, c.id), svc.complete(cust, c.id)])
    expect(a.reference).toBe(b.reference)
    const record = (await store.getCheckIn(c.id))!
    const held = await seats.assigned(record.booking_passenger_id, record.flight_id)
    const passes = await store.passesForCheckIn(c.id)
    expect(passes).toHaveLength(1)
    // Otherwise the seat on the pass is free again and goes to the next passenger as well.
    expect(passes[0].seat_code).toBe(held!.seatCode)
    expect((await svc.boardingPass(cust, c.id)).seat).toBe(held!.seatCode)
  })

  it('a premium economy passenger who picks no seat gets a free one in their cabin', async () => {
    const { svc } = build()
    addBooking({
      ...BOOKINGS.find((b) => b.pnr === 'ER224F')!,
      bookingPassengerId: 'bp-test-premium',
      bookingId: 'bk-test-premium',
      pnr: 'XX200W',
      passengerId: 'pax-test-premium',
      cabin: 'premium_economy',
      fareClass: 'W',
    })
    const c = await svc.start(cust, { pnr: 'XX200W', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SECOND_LINE1, mrzLine2: SECOND_LINE2 })
    const pass = await svc.complete(cust, c.id)
    expect(pass.seat).toMatch(/^[89][A-F]$/)
  })

  it('is idempotent', async () => {
    const { svc, store } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const a = await svc.complete(cust, c.id)
    const b = await svc.complete(cust, c.id)
    expect(b.reference).toBe(a.reference)
    expect(await store.listPasses()).toHaveLength(14)
  })

  it('two concurrent completes issue one pass', async () => {
    const { svc, store } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const [a, b] = await Promise.all([svc.complete(cust, c.id), svc.complete(cust, c.id)])
    expect(b.reference).toBe(a.reference)
    expect(await store.passesForCheckIn(c.id)).toHaveLength(1)
  })

  it('the air marshal boards first, also when the police service knows nothing', async () => {
    const { svc, store } = build({ police: { policePassengerIds: () => Promise.resolve([]) } })
    // The memory mode seeds a pass for every demo booking, the database demo seeds none: the marshal cancels his
    // first check-in and starts a new one, the way the demo of the database goes.
    const seeded = (await store.listCheckInsByFlight('flt-fy204')).find((c) => c.booking_passenger_id === 'bp-pl224a')
    if (!seeded) throw new Error('the air marshal is not seeded')
    await store.cancelCheckIn(seeded.id)
    const c = await svc.start(cust, { pnr: 'PL224A', lastName: 'Sukjai' })
    await svc.submitDocument(cust, c.id, { mrzLine1: NARONG_LINE1, mrzLine2: NARONG_LINE2 })
    const pass = await svc.complete(cust, c.id)
    expect(pass.boardingGroup).toBe(1)
  })

  it('without a document is INVALID_STATE', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await expect(svc.complete(cust, c.id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })
})

describe('a closed gate', () => {
  it('no check-in starts and no boarding pass is issued once the gate of the flight is closed', async () => {
    const { svc, store, clock } = build()
    const anna = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, anna.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    // The agent closed the gate early: the window is still open.
    await store.updateFlightBoarding('flt-fy204', { closed_at: clock.now(), closed_by: 'staff-demo', boarded_count: 0, manual_count: 0 })
    const refused = { code: 'NOT_ELIGIBLE', details: { reason: 'gate_closed' } }
    await expect(svc.complete(cust, anna.id)).rejects.toMatchObject(refused)
    const booked = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    addBooking({ ...booked, pnr: 'NW224N', bookingPassengerId: 'bp-nw224n', passengerId: 'pax-nw224n', lastName: 'Nilsson' })
    await expect(svc.start(cust, { pnr: 'NW224N', lastName: 'Nilsson' })).rejects.toMatchObject(refused)
    // She can still open what she started.
    await expect(svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).resolves.toMatchObject({ id: anna.id })
  })

  it('two flights open at once: a flight whose gate is closed does not stand in the way of the other', async () => {
    const { svc, store, clock } = build()
    const anna = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    addBooking({ ...anna, flightId: 'flt-fy318' })
    const closed = { closed_at: clock.now(), closed_by: 'staff-demo', boarded_count: 0, manual_count: 0 }
    await store.updateFlightBoarding('flt-fy204', closed)
    // The first flight takes nobody any more: the second is the one she checks in for.
    const second = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    expect(second.flight.id).toBe('flt-fy318')
  })

  it('two flights open at once: with a pass for the first and the gate of the second closed, she sees her pass', async () => {
    const { svc, store, clock } = build()
    const anna = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    addBooking({ ...anna, flightId: 'flt-fy318' })
    const first = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, first.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    await svc.complete(cust, first.id)
    await store.updateFlightBoarding('flt-fy318', { closed_at: clock.now(), closed_by: 'staff-demo', boarded_count: 0, manual_count: 0 })
    await expect(svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).resolves.toMatchObject({ id: first.id })
  })
})

describe('the check-in window', () => {
  it('a boarding pass is reopened by booking reference after the window closed: it is needed in the last hour', async () => {
    const { svc, clock } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    await svc.complete(cust, c.id)
    clock.set(new Date(new Date(c.flight.depAt).getTime() - 30 * 60_000))
    await expect(svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).resolves.toMatchObject({ id: c.id, status: 'checked_in' })
  })

  it('a check-in that was started and never finished is not reopened after the window closed', async () => {
    const { svc, clock } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    clock.set(new Date(new Date(c.flight.depAt).getTime() - 30 * 60_000))
    await expect(svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).rejects.toMatchObject({ code: 'WINDOW_CLOSED' })
  })

  it('two flights, both with a pass: in the last hour before the first, its pass is the one that opens', async () => {
    const { svc, clock } = build()
    const anna = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    addBooking({ ...anna, flightId: 'flt-fy318' })
    const first = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, first.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    await svc.complete(cust, first.id)
    const second = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, second.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2(), visaNumber: 'V1234567' })
    await svc.complete(cust, second.id)
    // The first flight closed its window five minutes ago, the second (15 minutes later) is still open.
    clock.set(new Date(new Date(first.flight.depAt).getTime() - 55 * 60_000))
    await expect(svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })).resolves.toMatchObject({ id: first.id })
  })

  it('holdSeat answers WINDOW_CLOSED once the window closed', async () => {
    const { svc, clock } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    clock.set(new Date(DEMO_NOW.getTime() + 2 * 3600_000))
    await expect(svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })).rejects.toMatchObject({
      code: 'WINDOW_CLOSED',
    })
  })

  it('confirmSeat answers WINDOW_CLOSED once the window closed', async () => {
    const { svc, clock } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await svc.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const lock = await svc.holdSeat(cust, 'flt-fy204', { checkInId: c.id, seatCode: '4A' })
    clock.set(new Date(DEMO_NOW.getTime() + 2 * 3600_000))
    await expect(svc.confirmSeat(cust, c.id, { lockId: lock.id })).rejects.toMatchObject({ code: 'WINDOW_CLOSED' })
  })

  it('declareBags answers WINDOW_CLOSED once the window closed', async () => {
    const { svc, clock } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    clock.set(new Date(DEMO_NOW.getTime() + 2 * 3600_000))
    await expect(svc.declareBags(cust, c.id, { declaredBags: 2 })).rejects.toMatchObject({ code: 'WINDOW_CLOSED' })
  })
})

describe('CheckInService.declareBags', () => {
  it('validates 0..10 integers', async () => {
    const { svc } = build()
    const c = await svc.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await expect(svc.declareBags(cust, c.id, { declaredBags: -1 })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(svc.declareBags(cust, c.id, { declaredBags: 11 })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(svc.declareBags(cust, c.id, { declaredBags: 1.5 })).rejects.toMatchObject({ code: 'VALIDATION' })
    await expect(svc.declareBags(cust, c.id, { declaredBags: 2 })).resolves.toMatchObject({ declaredBags: 2 })
  })
})
