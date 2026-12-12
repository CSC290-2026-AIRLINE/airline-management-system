import { BadRequestException, NotFoundException } from '@nestjs/common'
import { IntegrationsService, passStatusOf } from './integrations.service'

// The generated Prisma client is ESM only and these tests never talk to a database.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const WRITES = ['create', 'createMany', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany'] as const

/** Every model gets the write methods as spies, so a test can prove none was called. */
function model<T extends Record<string, jest.Mock>>(reads: T) {
  return { ...reads, ...Object.fromEntries(WRITES.map((name) => [name, jest.fn()])) } as T & Record<(typeof WRITES)[number], jest.Mock>
}

function setup() {
  const db = {
    flight: model({ findMany: jest.fn().mockResolvedValue([]) }),
    boarding_pass: model({ findUnique: jest.fn() }),
    boarding_event: model({}),
    check_in: model({}),
    check_in_setting: model({ findMany: jest.fn().mockResolvedValue([]) }),
  }
  // 2026-12-12 18:30 UTC is already 13 December in Bangkok.
  const clock = { now: () => new Date('2026-12-12T18:30:00Z') }
  const service = new IntegrationsService(db as never, clock as never)
  const expectNoWrites = () => {
    for (const table of Object.values(db)) for (const name of WRITES) expect(table[name]).not.toHaveBeenCalled()
  }
  return { db, service, expectNoWrites }
}

const flightRow = (over: Record<string, unknown> = {}) => ({
  flight_number: 'FY101',
  dep_at: new Date('2026-12-13T03:00:00Z'),
  scheduled_dep_at: new Date('2026-12-13T03:00:00Z'),
  status: 'scheduled',
  actual_destination: null,
  route: { origin: 'BKK', destination: 'CNX' },
  flight_boarding: { gate: { code: 'A3' } },
  ...over,
})

const passRow = (over: { checkIn?: Record<string, unknown>; flight?: Record<string, unknown> } = {}) => ({
  reference: 'K7M2QX9P',
  seat_code: '14C',
  boarding_group: 4,
  check_in: {
    status: 'checked_in',
    passenger: { first_name: 'Anna' },
    booking_coupon: { status: 'ticketed' },
    flight: flightRow(over.flight),
    ...over.checkIn,
  },
})

describe('IntegrationsService.flights', () => {
  it('asks for a flight number, or both airports', async () => {
    const { service, db } = setup()

    await expect(service.flights({})).rejects.toBeInstanceOf(BadRequestException)
    await expect(service.flights({ origin: 'BKK' })).rejects.toBeInstanceOf(BadRequestException)
    await expect(service.flights({ destination: 'CNX', service_date: '2026-12-13' })).rejects.toBeInstanceOf(BadRequestException)
    expect(db.flight.findMany).not.toHaveBeenCalled()
  })

  it('defaults to today in Bangkok, not in UTC', async () => {
    const { service, db } = setup()

    const result = await service.flights({ flight_number: 'FY101' })

    expect(result.service_date).toBe('2026-12-13')
    expect(db.flight.findMany.mock.calls[0][0].where.service_date).toEqual(new Date('2026-12-13T00:00:00Z'))
  })

  it('filters by flight number, by airports, and by an explicit date', async () => {
    const { service, db } = setup()

    await service.flights({ origin: 'BKK', destination: 'CNX', service_date: '2026-12-20' })

    expect(db.flight.findMany.mock.calls[0][0].where).toEqual({
      service_date: new Date('2026-12-20T00:00:00Z'),
      flight_number: undefined,
      route: { origin: 'BKK', destination: 'CNX' },
    })
  })

  it('does not filter on status, so departed, delayed and cancelled flights are listed', async () => {
    const { service, db } = setup()
    db.flight.findMany.mockResolvedValue([
      flightRow({ flight_number: 'FY101', status: 'departed' }),
      flightRow({ flight_number: 'FY102', status: 'delayed', dep_at: new Date('2026-12-13T04:15:00Z') }),
      flightRow({ flight_number: 'FY103', status: 'cancelled' }),
    ])

    const { flights } = await service.flights({ origin: 'BKK', destination: 'CNX' })

    expect(db.flight.findMany.mock.calls[0][0].where).not.toHaveProperty('status')
    expect(flights.map((flight) => [flight.flight_number, flight.status])).toEqual([
      ['FY101', 'departed'],
      ['FY102', 'delayed'],
      ['FY103', 'cancelled'],
    ])
  })

  it('reports the delay, the gate and the codes, and nothing else', async () => {
    const { service, db } = setup()
    db.flight.findMany.mockResolvedValue([
      flightRow({ status: 'delayed', dep_at: new Date('2026-12-13T04:15:00Z') }),
      flightRow({ flight_boarding: null }),
    ])

    const { flights } = await service.flights({ flight_number: 'FY101' })

    expect(flights[0]).toEqual({
      flight_number: 'FY101',
      origin: 'BKK',
      destination: 'CNX',
      diverted_to: null,
      departure_time: '2026-12-13T04:15:00.000Z',
      scheduled_departure_time: '2026-12-13T03:00:00.000Z',
      gate: 'A3',
      status: 'delayed',
      delay_minutes: 75,
    })
    expect(flights[1]).toMatchObject({ gate: null, delay_minutes: 0 })
  })

  it('names the airport a diverted flight went to', async () => {
    const { service, db } = setup()
    db.flight.findMany.mockResolvedValue([flightRow({ status: 'diverted', actual_destination: 'HKT' })])

    expect((await service.flights({ flight_number: 'FY101' })).flights[0]).toMatchObject({ destination: 'CNX', diverted_to: 'HKT' })
  })

  it('answers an empty list when nothing matches', async () => {
    const { service } = setup()

    expect(await service.flights({ flight_number: 'FY999' })).toEqual({ service_date: '2026-12-13', flights: [] })
  })
})

describe('IntegrationsService.boardingPass', () => {
  it('answers 404 for a reference nobody holds', async () => {
    const { service, db } = setup()
    db.boarding_pass.findUnique.mockResolvedValue(null)

    await expect(service.boardingPass('ZZZZZZZZ')).rejects.toBeInstanceOf(NotFoundException)
  })

  it('answers 400 for something that cannot be a reference, without asking the database', async () => {
    const { service, db } = setup()

    for (const bad of ['', 'SHORT', 'TOO-LONG-REFERENCE', 'K7M2QX9!']) {
      await expect(service.boardingPass(bad)).rejects.toBeInstanceOf(BadRequestException)
    }
    expect(db.boarding_pass.findUnique).not.toHaveBeenCalled()
  })

  it('reads the reference as typed or spoken: spaces and case do not matter', async () => {
    const { service, db } = setup()
    db.boarding_pass.findUnique.mockResolvedValue(passRow())

    await service.boardingPass(' k7m2 qx9p ')

    expect(db.boarding_pass.findUnique.mock.calls[0][0].where).toEqual({ reference: 'K7M2QX9P' })
  })

  it('returns the pass with the boarding time 40 minutes before departure by default, and the first name only', async () => {
    const { service, db } = setup()
    db.boarding_pass.findUnique.mockResolvedValue(passRow())

    expect(await service.boardingPass('K7M2QX9P')).toEqual({
      reference: 'K7M2QX9P',
      flight_number: 'FY101',
      origin: 'BKK',
      destination: 'CNX',
      departure_time: '2026-12-13T03:00:00.000Z',
      boarding_time: '2026-12-13T02:20:00.000Z',
      gate: 'A3',
      seat: '14C',
      boarding_group: 4,
      pass_status: 'checked_in',
      flight_status: 'scheduled',
      delay_minutes: 0,
      passenger_first_name: 'Anna',
    })
  })

  it('follows the boarding lead the staff set, and a delay moves the boarding time with the departure', async () => {
    const { service, db } = setup()
    db.check_in_setting.findMany.mockResolvedValue([{ key: 'boarding_starts_minutes', value: '30' }])
    db.boarding_pass.findUnique.mockResolvedValue(passRow({ flight: { status: 'delayed', dep_at: new Date('2026-12-13T04:15:00Z') } }))

    expect(await service.boardingPass('K7M2QX9P')).toMatchObject({
      boarding_time: '2026-12-13T03:45:00.000Z',
      flight_status: 'delayed',
      delay_minutes: 75,
    })
  })

  it('selects only the passenger first name, never the surname, passport or contact details', async () => {
    const { service, db } = setup()
    db.boarding_pass.findUnique.mockResolvedValue(passRow())

    await service.boardingPass('K7M2QX9P')

    const { select } = db.boarding_pass.findUnique.mock.calls[0][0]
    expect(select.check_in.select.passenger).toEqual({ select: { first_name: true } })
    expect(Object.keys(select.check_in.select).sort()).toEqual(['booking_coupon', 'flight', 'passenger', 'status'])
  })

  it('shows a cancelled flight as a cancelled pass', async () => {
    const { service, db } = setup()
    db.boarding_pass.findUnique.mockResolvedValue(passRow({ flight: { status: 'cancelled' } }))

    expect(await service.boardingPass('K7M2QX9P')).toMatchObject({ pass_status: 'cancelled', flight_status: 'cancelled' })
  })

  it('shows a cancelled check-in or a cancelled booking as a cancelled pass', async () => {
    const { service, db } = setup()
    db.boarding_pass.findUnique.mockResolvedValueOnce(passRow({ checkIn: { status: 'cancelled' } }))
    db.boarding_pass.findUnique.mockResolvedValueOnce(passRow({ checkIn: { booking_coupon: { status: 'cancelled' } } }))

    expect((await service.boardingPass('K7M2QX9P')).pass_status).toBe('cancelled')
    expect((await service.boardingPass('K7M2QX9P')).pass_status).toBe('cancelled')
  })

  it('records no scan and changes no data', async () => {
    const { service, db, expectNoWrites } = setup()
    db.boarding_pass.findUnique.mockResolvedValue(passRow())

    await service.boardingPass('K7M2QX9P')
    db.boarding_pass.findUnique.mockResolvedValue(null)
    await expect(service.boardingPass('ZZZZZZZZ')).rejects.toBeInstanceOf(NotFoundException)
    await service.flights({ flight_number: 'FY101' })

    expectNoWrites()
    expect(db.boarding_event.create).not.toHaveBeenCalled()
  })
})

describe('passStatusOf', () => {
  const base = { checkIn: 'checked_in', flight: 'scheduled', coupon: 'ticketed' }

  it('maps the pass to what the robot may say', () => {
    expect(passStatusOf(base)).toBe('checked_in')
    expect(passStatusOf({ ...base, checkIn: 'boarded' })).toBe('boarded')
    expect(passStatusOf({ ...base, checkIn: 'no_show' })).toBe('no_show')
    expect(passStatusOf({ ...base, flight: 'cancelled' })).toBe('cancelled')
    expect(passStatusOf({ ...base, coupon: 'cancelled' })).toBe('cancelled')
  })

  it('hides a screening hold or denial behind see_agent', () => {
    expect(passStatusOf({ ...base, checkIn: 'on_hold' })).toBe('see_agent')
    expect(passStatusOf({ ...base, checkIn: 'denied' })).toBe('see_agent')
    expect(passStatusOf({ ...base, checkIn: 'started' })).toBe('see_agent')
  })
})
