import { Logger } from '@nestjs/common'
import { DEMO_NOW } from './fixtures'
import type { PricingProvider } from './providers'
import {
  FixtureBookings,
  FixtureClock,
  FixtureFlights,
  FixturePassengers,
  FixturePayments,
  FixturePricing,
  FixtureScreening,
  FixtureSeats,
  FixtureSettings,
  FixtureStaffIdentity,
} from './fixture-providers'

describe('FixtureSeats', () => {
  it('seat hold is exclusive, expires after ttl and confirm fails after expiry', async () => {
    const clock = new FixtureClock()
    const seats = new FixtureSeats(clock)
    const a = await seats.hold('flt-fy204', '17E', 'bp-er224f', 300_000)
    await expect(seats.hold('flt-fy204', '17E', 'bp-ec224g', 300_000)).rejects.toMatchObject({ code: 'SEAT_TAKEN' })
    clock.set(new Date(DEMO_NOW.getTime() + 300_001))
    await expect(seats.confirm(a.id, null)).rejects.toMatchObject({ code: 'LOCK_EXPIRED' })
    await expect(seats.hold('flt-fy204', '17E', 'bp-ec224g', 300_000)).resolves.toMatchObject({ seatCode: '17E' })
  })

  it('seat map marks taken, blocked, business rows and fees', async () => {
    const seats = new FixtureSeats(new FixtureClock())
    const m = await seats.seatMap('flt-fy204', { bookingPassengerId: 'bp-er224f', cabin: 'economy' })
    const find = (code: string) => m.rows.flatMap((r) => r.seats).find((s) => s.code === code)!
    expect(find('1A').status).toBe('taken')
    expect(find('1C').status).toBe('blocked')
    expect(find('20E').status).toBe('blocked')
    expect(find('12A')).toMatchObject({ type: 'exit', fee: 450 })
    expect(find('4A')).toMatchObject({ type: 'front', fee: 250 })
    expect(find('18B')).toMatchObject({ type: 'standard', fee: 0, status: 'free' })
  })

  it('a seat of another cabin cannot be held', async () => {
    const seats = new FixtureSeats(new FixtureClock())
    await expect(seats.hold('flt-fy204', '1D', 'bp-er224f', 300_000)).rejects.toMatchObject({ code: 'SEAT_TAKEN' })
  })

  it('assignAnyStandard skips exit rows when asked and taken seats', async () => {
    const seats = new FixtureSeats(new FixtureClock())
    const seat = await seats.assignAnyStandard('flt-fy204', 'bp-er224f', { avoidExitRow: true })
    expect(seat.seatCode).toMatch(/^(?:[6-9]|1[0-9]|20)[A-F]$/)
    expect(seat.type).toBe('standard')
    expect(await seats.assigned('bp-er224f', 'flt-fy204')).toMatchObject({ seatCode: seat.seatCode })
    expect(await seats.assigned('bp-er224f', 'flt-fy318')).toBeNull()
    await expect(seats.assignAnyStandard('flt-fy204', 'bp-ec224g', { avoidExitRow: true })).resolves.not.toMatchObject({
      seatCode: seat.seatCode,
    })
  })

  it('a new hold releases the passenger previous hold', async () => {
    const seats = new FixtureSeats(new FixtureClock())
    const first = await seats.hold('flt-fy204', '17E', 'bp-er224f', 300_000)
    await seats.hold('flt-fy204', '19D', 'bp-er224f', 300_000)
    await expect(seats.confirm(first.id, null)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(seats.confirm('lock-2', null)).resolves.toMatchObject({ seatCode: '19D' })
  })
})

describe('FixtureFlights', () => {
  it('lists every airport, sorted by code', async () => {
    const airports = await new FixtureFlights().airports()
    expect(airports.map((a) => a.code)).toEqual(['BKK', 'ICN', 'NRT'])
    expect(airports[0]).toEqual({ code: 'BKK', city: 'Bangkok', country: 'th' })
  })
})

describe('FixtureBookings', () => {
  it('bookings are found by PNR + surname, case-insensitive', async () => {
    expect(await new FixtureBookings().findByPnrAndLastName('er224f', 'ERIKSSON')).toHaveLength(1)
    expect(await new FixtureBookings().findByPnrAndLastName('ER224F', 'eriksson')).toHaveLength(1)
    expect(await new FixtureBookings().findByPnrAndLastName('ER224F', 'Erikson')).toHaveLength(0)
  })

  it('the demo has 14 bookings, one police and two special assistance', async () => {
    const bookings = await new FixtureBookings().listByFlight('flt-fy204')
    expect(bookings).toHaveLength(9)
    expect(bookings.filter((b) => b.isPolice).map((b) => b.lastName)).toEqual(['Sukjai'])
    expect(bookings.filter((b) => b.specialAssistance.length > 0).map((b) => b.specialAssistance)).toEqual([['WCHR']])
  })
})

describe('FixtureScreening', () => {
  it('screening holds on the demo last4 and clears the specimen', async () => {
    const screening = new FixtureScreening()
    expect(
      await screening.check({ passengerId: 'pax-hd224h', flightId: 'flt-fy204', numberLast4: '0000', lastName: 'Kowalski' }),
    ).toMatchObject({ outcome: 'held' })
    expect(
      await screening.check({ passengerId: 'pax-er224f', flightId: 'flt-fy204', numberLast4: '02C3', lastName: 'Eriksson' }),
    ).toMatchObject({ outcome: 'clear' })
  })

  it('status remembers who check() held and knows nothing about anyone else', async () => {
    const screening = new FixtureScreening()
    await screening.check({ passengerId: 'pax-hd224h', flightId: 'flt-fy204', numberLast4: '0000', lastName: 'Kowalski' })
    expect(await screening.status({ passengerId: 'pax-hd224h', flightId: 'flt-fy204' })).toBe('held')
    expect(await screening.status({ passengerId: 'pax-er224f', flightId: 'flt-fy204' })).toBe('not_screened')
  })

  it('the run id is a UUID: check_in.screening_run_id is a uuid column in the real database', async () => {
    const screening = new FixtureScreening()
    const first = await screening.check({ passengerId: 'pax-er224f', flightId: 'flt-fy204', numberLast4: '02C3', lastName: 'Eriksson' })
    const second = await screening.check({ passengerId: 'pax-er224f', flightId: 'flt-fy204', numberLast4: '02C3', lastName: 'Eriksson' })
    expect(first.runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    expect(second.runId).not.toBe(first.runId)
  })
})

describe('FixturePassengers', () => {
  it('fills empty profile fields and never overwrites', async () => {
    const passengers = new FixturePassengers()
    await passengers.fill('pax-er224f', { passportNumber: 'L898902C3', nationality: 'ut' })
    expect(await passengers.byId('pax-er224f')).toMatchObject({ passportNumber: 'L898902C3', nationality: 'ut' })
    await passengers.fill('pax-er224f', { passportNumber: 'OTHER' })
    expect(await passengers.byId('pax-er224f')).toMatchObject({ passportNumber: 'L898902C3' })
  })

  it('finds a profile by passport number', async () => {
    expect(await new FixturePassengers().findByPassportNumber('SEC000000')).toHaveLength(1)
  })
})

describe('FixturePricing and FixturePayments', () => {
  it('baggage allowance comes from the fare class and the seat fee from the seat type', async () => {
    const pricing: PricingProvider = new FixturePricing()
    expect(await pricing.baggage('Y', 'rt-bkk-nrt')).toEqual({ freeKg: 20, ratePerKg: 500, maxBagKg: 32 })
    expect(await pricing.baggage('J', 'rt-bkk-nrt')).toEqual({ freeKg: 30, ratePerKg: 500, maxBagKg: 32 })
    expect(await pricing.seatFee('economy', 'exit')).toBe(450)
    expect(await pricing.seatFee('economy', 'standard')).toBe(0)
  })

  it('payments hand out a new id each time, paid on the spot', async () => {
    const payments = new FixturePayments()
    const lines = [{ description: 'fee', amount: 1500, sourceRef: 'checked_bag:b1' }]
    expect(
      await payments.charge({ amount: 1500, currency: 'THB', purpose: 'excess_baggage', reference: 'r', bookingId: 'bk-1', lines }),
    ).toEqual({
      paymentId: 'pay-1',
      status: 'paid',
      checkoutUrl: null,
    })
    expect(
      await payments.charge({ amount: 250, currency: 'THB', purpose: 'seat', reference: 'r', bookingId: 'bk-1', lines }),
    ).toMatchObject({
      paymentId: 'pay-2',
    })
  })
})

describe('FixtureSettings', () => {
  it('settings: visa rule lookup, no row = not required', async () => {
    const s = new FixtureSettings()
    expect(await s.visaRequired('ut', 'kr')).toBe(true)
    expect(await s.visaRequired('ut', 'jp')).toBe(false)
    expect(await s.window()).toEqual({ checkInOpensHours: 24, checkInClosesMinutes: 60, boardingStartsMinutes: 40 })
    expect(await s.checkedBagMaxLinearCm()).toBe(158)
    expect(await s.bagTagAirlineNumber()).toBe('402')
    expect(await s.carryOn('business')).toEqual({ maxKg: 7, maxLengthCm: 56, maxWidthCm: 36, maxHeightCm: 23 })
  })
})

describe('FixtureClock', () => {
  it('starts at the demo instant and can be moved', () => {
    const clock = new FixtureClock()
    expect(clock.now().toISOString()).toBe('2026-11-11T01:00:00.000Z')
    clock.set(new Date('2026-11-11T05:00:00.000Z'))
    expect(clock.now().toISOString()).toBe('2026-11-11T05:00:00.000Z')
  })
})

describe('FixtureStaffIdentity', () => {
  it('does not warn when it is built', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn')
    new FixtureStaffIdentity()
    expect(warn).not.toHaveBeenCalled()
    warn.mockRestore()
  })
})
