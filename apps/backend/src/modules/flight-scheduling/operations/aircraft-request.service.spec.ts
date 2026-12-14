import { ConflictException, UnprocessableEntityException } from '@nestjs/common'
import { parseAircraftRequestBody, parseAircraftResponseBody } from '../dto/aircraft-request.dto'
import { AircraftRequestController } from './aircraft-request.controller'
import { AircraftRequestService } from './aircraft-request.service'
import { type AircraftRequestRow, type AircraftRequestStore, DbAircraftRequestStore } from './aircraft-requests'
import { StaffGuard } from './staff.guard'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('../settings.service', () => ({ SettingsService: class {} }))

const STAFF = '00000000-0000-0000-0000-0000000000a1'
const FLIGHT = '00000000-0000-0000-0000-0000000000f1'
const OLD = '00000000-0000-0000-0000-0000000000c1'
const NEW = '00000000-0000-0000-0000-0000000000c2'
const NOW = new Date('2026-12-05T00:00:00Z')
const DEP = new Date('2026-12-10T03:00:00Z')

const flight = (over: object = {}) => ({
  id: FLIGHT,
  route_id: 'r',
  flight_number: 'XX101',
  service_date: new Date('2026-12-10T00:00:00Z'),
  status: 'scheduled',
  aircraft_id: OLD,
  scheduled_dep_at: DEP,
  dep_at: DEP,
  arr_at: new Date('2026-12-10T04:15:00Z'),
  actual_destination: null,
  route: { origin: 'BKK', destination: 'CNX', distance_km: 600 },
  ...over,
})

// The rules are proven against an in-memory store; no database is needed.
class MemoryStore implements AircraftRequestStore {
  rows: AircraftRequestRow[] = []
  find = (id: string) => Promise.resolve(this.rows.find((r) => r.id === id) ?? null)
  list = () => Promise.resolve([...this.rows].reverse())
  findOpen = (n: string) =>
    Promise.resolve(
      this.rows.find(
        (r) =>
          r.flight_number === n && (['pending', 'offered'].includes(r.status) || (r.status === 'accepted' && r.purpose === 'new_flight')),
      ) ?? null,
    )
  create: AircraftRequestStore['create'] = (data) => {
    const row: AircraftRequestRow = {
      ...data,
      id: `00000000-0000-0000-0000-00000000000${this.rows.length + 1}`,
      status: 'pending',
      offered_aircraft_id: null,
      response_note: null,
      responded_by: null,
      responded_at: null,
      resulting_flight_id: null,
      closed_by: null,
      closed_at: null,
      updated_at: NOW,
    }
    this.rows.push(row)
    return Promise.resolve(row)
  }
  consume = () => Promise.resolve()
  update: AircraftRequestStore['update'] = (id, from, data) => {
    const row = this.rows.find((r) => r.id === id && r.status === from)
    if (row) Object.assign(row, data)
    return Promise.resolve(!!row)
  }
}

describe('AircraftRequestService', () => {
  let current = flight()
  const db = {
    $transaction: jest.fn((fn: (tx: object) => unknown) => fn({})),
    flight: {
      findUnique: jest.fn(() => Promise.resolve(current)),
      findMany: jest.fn(() => Promise.resolve([current])),
      findFirst: jest.fn(),
      count: jest.fn(),
    },
    flight_setting: { findUnique: jest.fn(() => Promise.resolve(null)) },
    flight_pattern: { findUnique: jest.fn() },
    route: {
      findUnique: jest.fn(() =>
        Promise.resolve({
          is_active: true,
          ...flight().route,
          airport_route_originToairport: { timezone: 'Asia/Bangkok', is_active: true },
          airport_route_destinationToairport: { is_active: true },
        }),
      ),
    },
  }
  const feasibility = { checkAircraftFeasibility: jest.fn() }
  const operations = {
    run: jest.fn((_id: string, fn: (tx: object, f: unknown) => unknown) => fn({}, current)),
    applyAircraftChange: jest.fn(),
  }
  const clock = { now: jest.fn(() => NOW) }
  let store: MemoryStore
  let service: AircraftRequestService

  beforeEach(() => {
    jest.clearAllMocks()
    current = flight()
    db.flight.count.mockResolvedValue(0)
    db.flight.findFirst.mockResolvedValue(null)
    clock.now.mockReturnValue(NOW)
    feasibility.checkAircraftFeasibility.mockResolvedValue({ status: 'feasible', violations: [], pending: [] })
    store = new MemoryStore()
    service = new AircraftRequestService(db as never, store, feasibility as never, operations as never, clock)
  })

  const request = () => service.create({ flight_id: FLIGHT, reason: ['not available'] }, STAFF)
  const offer = (id: string) => service.respond(id, { answer: 'offer', aircraft_id: NEW }, STAFF)

  it('allows one open request per flight number and date', async () => {
    await request()
    await expect(request()).rejects.toThrow(ConflictException)
    expect(store.rows).toHaveLength(1)
  })

  it('stores a stale request as expired before creating the next one', async () => {
    await newFlight()
    clock.now.mockReturnValue(new Date('2026-12-10T05:00:00Z'))
    await expect(
      service.create(
        {
          new_flight: {
            route_id: 'r',
            flight_number: 'XX901',
            service_date: flight().service_date,
            dep_at: new Date('2026-12-10T10:00:00Z'),
            arr_at: new Date('2026-12-10T11:15:00Z'),
          },
          reason: [],
        },
        STAFF,
      ),
    ).resolves.toMatchObject({ status: 'pending' })
    expect(store.rows.map((r) => r.status)).toEqual(['expired', 'pending'])
  })

  it('offers without congestion for a replacement, then changes the aircraft on accept', async () => {
    const { id } = await request()
    await expect(offer(id)).resolves.toMatchObject({ status: 'offered', responded_by: STAFF })
    expect(feasibility.checkAircraftFeasibility).toHaveBeenCalledWith(NEW, expect.anything(), db, { congestion: false })
    await expect(service.accept(id, 'scheduler')).resolves.toMatchObject({ status: 'accepted' })
    expect(operations.applyAircraftChange).toHaveBeenCalledWith({}, current, { aircraft_id: NEW }, 'scheduler')
  })

  it('does not offer an aircraft that fails a gate', async () => {
    const { id } = await request()
    feasibility.checkAircraftFeasibility.mockResolvedValue({ status: 'not_feasible', violations: [], pending: [] })
    await expect(offer(id)).rejects.toThrow(ConflictException)
    expect(store.rows[0].status).toBe('pending')
  })

  it.each([
    ['the flight is cancelled', { status: 'cancelled' }, 'cancelled'],
    ['the aircraft was changed another way', { aircraft_id: NEW }, 'cancelled'],
    ['the departure has passed', { dep_at: new Date('2026-12-01T00:00:00Z') }, 'expired'],
    ['the flight is retimed', { dep_at: new Date('2026-12-11T00:00:00Z') }, 'pending'],
  ])('reads as the right status when %s', async (_name, change, status) => {
    const { id } = await request()
    current = flight(change)
    await expect(service.get(id)).resolves.toMatchObject({ status })
  })

  it('refuses a replacement for a departed flight', async () => {
    current = flight({ dep_at: new Date('2026-12-01T00:00:00Z') })
    await expect(request()).rejects.toThrow(ConflictException)
  })

  it('refuses to offer the aircraft the flight already has', async () => {
    const { id } = await request()
    await expect(service.respond(id, { answer: 'offer', aircraft_id: OLD }, STAFF)).rejects.toThrow(UnprocessableEntityException)
  })

  const newFlight = () =>
    service.create(
      {
        new_flight: { route_id: 'r', flight_number: 'XX901', service_date: flight().service_date, dep_at: DEP, arr_at: flight().arr_at },
        reason: [],
      },
      STAFF,
    )

  it('refuses a new-flight request for a number and date that already have a flight', async () => {
    db.flight.count.mockResolvedValue(1)
    await expect(newFlight()).rejects.toThrow('flight XX901 already exists on 2026-12-10')
    expect(store.rows).toHaveLength(0)
  })

  it.each([
    ['origin', 'airport_route_originToairport', 'Airport BKK is not active'],
    ['destination', 'airport_route_destinationToairport', 'Airport CNX is not active'],
  ])('refuses a new-flight request when the %s airport is inactive', async (_name, airport, message) => {
    const route = await db.route.findUnique()
    db.route.findUnique.mockResolvedValueOnce({ ...route, [airport]: { timezone: 'Asia/Bangkok', is_active: false } })
    await expect(newFlight()).rejects.toThrow(message)
    expect(store.rows).toHaveLength(0)
  })

  it('accepts the older flight number of a saved pattern without storing the pattern', async () => {
    db.flight_setting.findUnique.mockResolvedValue({ value: 'PY' } as never)
    db.flight_pattern.findUnique.mockResolvedValue({ flight_number: 'XX901' })
    const body = {
      route_id: 'r',
      flight_number: 'XX901',
      service_date: flight().service_date,
      dep_at: DEP,
      arr_at: flight().arr_at,
    }
    await expect(service.create({ new_flight: body, reason: [] }, STAFF)).rejects.toThrow('flight_number must be PY')
    await expect(service.create({ new_flight: { ...body, pattern_id: 'p' }, reason: [] }, STAFF)).resolves.toMatchObject({
      status: 'pending',
    })
    expect(store.rows[0]).not.toHaveProperty('pattern_id')
    db.flight_setting.findUnique.mockResolvedValue(null)
  })

  it('does not read a day that does not exist as the next one', () => {
    const body = { route_id: FLIGHT, flight_number: 'XX901', dep_at: '2026-03-02T03:00:00Z', arr_at: '2026-03-02T04:00:00Z' }
    expect(() => parseAircraftRequestBody({ ...body, service_date: '2026-02-30' })).toThrow()
    expect(parseAircraftRequestBody({ ...body, service_date: '2026-03-02' }).new_flight?.service_date).toEqual(
      new Date('2026-03-02T00:00:00Z'),
    )
  })

  it('runs the gates again when a new-flight offer is accepted', async () => {
    const { id } = await newFlight()
    await offer(id)
    feasibility.checkAircraftFeasibility.mockResolvedValue({ status: 'not_feasible', violations: [], pending: [] })
    await expect(service.accept(id, STAFF)).rejects.toThrow(ConflictException)
    expect(store.rows[0].status).toBe('offered')
  })

  it('records who cancelled and when', async () => {
    const { id } = await request()
    await expect(service.cancel(id, STAFF)).resolves.toMatchObject({ status: 'cancelled', closed_by: STAFF, closed_at: NOW })
  })

  it('lets an accepted new-flight request be cancelled, but not an accepted replacement', async () => {
    const added = await newFlight()
    await offer(added.id)
    await service.accept(added.id, STAFF)
    await expect(service.cancel(added.id, STAFF)).resolves.toMatchObject({ status: 'cancelled', closed_by: STAFF })

    const swapped = await request()
    await offer(swapped.id)
    await service.accept(swapped.id, STAFF)
    await expect(service.cancel(swapped.id, STAFF)).rejects.toThrow(ConflictException)
  })

  it('expires an accepted new-flight request once its departure has passed', async () => {
    const { id } = await newFlight()
    await offer(id)
    await service.accept(id, STAFF)
    clock.now.mockReturnValue(new Date('2026-12-11T00:00:00Z'))
    await expect(service.get(id)).resolves.toMatchObject({ status: 'expired' })
  })

  it('refuses a second request while a new-flight one is accepted', async () => {
    const { id } = await newFlight()
    await offer(id)
    await service.accept(id, STAFF)
    await expect(newFlight()).rejects.toThrow('cancel it first')
    await service.cancel(id, STAFF)
    await expect(newFlight()).resolves.toMatchObject({ status: 'pending' })
  })

  it.each(['pending', 'accepted'])('closes the %s new-flight request whose flight was saved some other way', async (stored) => {
    const { id } = await newFlight()
    if (stored === 'accepted') {
      await offer(id)
      await service.accept(id, STAFF)
    }
    // A seed or test tool saved the flight, so consume() never ran.
    current = flight({ flight_number: 'XX901' })
    db.flight.findFirst.mockResolvedValue(current)
    await expect(service.get(id)).resolves.toMatchObject({ status: 'cancelled', dep_at: DEP })
    await expect(request()).resolves.toMatchObject({ purpose: 'replacement', status: 'pending' })
    expect(store.rows.map((r) => r.status)).toEqual(['cancelled', 'pending'])
  })

  it.each(['expired', 'cancelled'] as const)('reads accepted new flights, not replacements, when listing %s', async (status) => {
    const findMany = jest.fn(() => Promise.resolve([]))
    await new DbAircraftRequestStore({ aircraft_request: { findMany } } as never).list({ status, take: 1 })
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [{ status: { in: [status, 'pending', 'offered'] } }, { status: 'accepted', purpose: 'new_flight' }],
        }) as object,
      }),
    )
  })

  it('looks for accepted new-flight requests as well as open ones', async () => {
    const tx = { aircraft_request: { findFirst: jest.fn() } }
    await new DbAircraftRequestStore({} as never).findOpen('XX901', flight().service_date, tx as never)
    expect(tx.aircraft_request.findFirst.mock.calls[0][0].where.OR).toEqual([
      { status: { in: ['pending', 'offered'] } },
      { status: 'accepted', purpose: 'new_flight' },
    ])
  })

  it('closes unanswered requests too when the flight is confirmed', async () => {
    const tx = { aircraft_request: { updateMany: jest.fn() } }
    const flown = { id: FLIGHT, flight_number: 'XX901', service_date: flight().service_date }
    await new DbAircraftRequestStore({} as never).consume(flown, STAFF, NOW, tx as never)
    const changes = tx.aircraft_request.updateMany.mock.calls.map(([c]) => [c.where.status, c.data.status])
    expect(changes).toEqual([
      ['accepted', 'consumed'],
      [{ in: ['pending', 'offered'] }, 'cancelled'],
    ])
  })

  it('lets only staff read or change requests', () => {
    expect(Reflect.getMetadata('__guards__', AircraftRequestController)).toEqual([StaffGuard])
  })

  it('requires an aircraft to offer and a note to reject', () => {
    expect(() => parseAircraftResponseBody({ answer: 'offer' })).toThrow()
    expect(() => parseAircraftResponseBody({ answer: 'reject' })).toThrow()
    expect(parseAircraftRequestBody({ flight_id: FLIGHT })).toMatchObject({ flight_id: FLIGHT, reason: [] })
  })
})
