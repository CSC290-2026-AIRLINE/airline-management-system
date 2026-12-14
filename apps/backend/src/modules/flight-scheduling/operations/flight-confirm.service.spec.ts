import { ConflictException, UnprocessableEntityException } from '@nestjs/common'
import { FlightConfirmService } from './flight-confirm.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('../settings.service', () => ({ SettingsService: class {} }))

const ROUTE = '00000000-0000-0000-0000-0000000000r1'
const AIRCRAFT = '00000000-0000-0000-0000-0000000000a1'
const APPROVAL = '00000000-0000-0000-0000-0000000000b1'
const STAFF = 'staff-1'

// Origin in UTC+7: 18:00Z on 2 Nov is 01:00 on 3 Nov locally.
const input = (over: object = {}) => ({
  approval_id: APPROVAL,
  route_id: ROUTE,
  flight_number: 'ZZ101',
  service_date: new Date('2026-11-03T00:00:00Z'),
  aircraft_id: AIRCRAFT,
  scheduled_dep_at: new Date('2026-11-02T18:00:00Z'),
  scheduled_arr_at: new Date('2026-11-02T20:00:00Z'),
  ...over,
})

describe('FlightConfirmService.confirm', () => {
  const order: string[] = []
  const tx = {
    $executeRaw: jest.fn(() => order.push('lock')),
    flight: { create: jest.fn() },
  }
  const db = {
    route: { findUnique: jest.fn() },
    flight_setting: { findUnique: jest.fn() },
    flight_pattern: { findUnique: jest.fn() },
    $transaction: jest.fn(async (fn: (t: typeof tx) => unknown) => {
      const result = await fn(tx)
      order.push('commit')
      return result
    }),
  }
  const feasibility = { checkAircraftFeasibility: jest.fn() }
  const writer = { append: jest.fn() }
  const publisher = { publishCommitted: jest.fn(() => order.push('publish')) }
  const approvals = { consume: jest.fn(), markConsumed: jest.fn() }
  const requests = { consume: jest.fn() }
  const service = new FlightConfirmService(
    db as never,
    feasibility as never,
    writer as never,
    publisher as never,
    approvals,
    requests as never,
    { now: () => new Date('2026-01-01T00:00:00Z') },
  )

  beforeEach(() => {
    jest.clearAllMocks()
    order.length = 0
    db.flight_setting.findUnique.mockResolvedValue(null)
    db.route.findUnique.mockResolvedValue({
      is_active: true,
      origin: 'ZZB',
      destination: 'ZZC',
      distance_km: 800,
      airport_route_originToairport: { timezone: 'Asia/Bangkok', is_active: true },
      airport_route_destinationToairport: { is_active: true },
    })
    feasibility.checkAircraftFeasibility.mockImplementation(() => {
      order.push('gates')
      return Promise.resolve({ status: 'feasible', violations: [], pending: [] })
    })
    approvals.consume.mockImplementation(() => {
      order.push('approval')
      return Promise.resolve({ ok: true })
    })
    tx.flight.create.mockImplementation(() => {
      order.push('save')
      return Promise.resolve({ id: 'f-new' })
    })
    writer.append.mockImplementation(() => {
      order.push('event')
      return Promise.resolve({ id: 'e1', type: 'created', seq: 1n, occurred_at: new Date() })
    })
  })

  it('locks, re-runs the gates, checks the approval, saves and writes the event in one transaction, then publishes', async () => {
    const result = await service.confirm(input(), STAFF)

    expect(order).toEqual(['lock', 'gates', 'approval', 'save', 'event', 'commit', 'publish'])
    expect(feasibility.checkAircraftFeasibility).toHaveBeenCalledWith(
      AIRCRAFT,
      expect.objectContaining({ flightId: null, distanceKm: 800 }),
      tx,
      { congestion: true },
    )
    expect(approvals.consume).toHaveBeenCalledWith(tx, expect.objectContaining({ approvalId: APPROVAL, purpose: 'new_flight' }))
    // closed_at comes from the flight clock, not the machine clock.
    expect(requests.consume).toHaveBeenCalledWith({ id: 'f-new' }, STAFF, new Date('2026-01-01T00:00:00Z'), tx)
    expect(tx.flight.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ status: 'scheduled', aircraft_id: AIRCRAFT, dep_at: input().scheduled_dep_at, pattern_id: null }),
    })
    expect(writer.append).toHaveBeenCalledWith(
      tx,
      'f-new',
      expect.objectContaining({ columns: expect.objectContaining({ type: 'created' }) }),
      STAFF,
    )
    expect(publisher.publishCommitted).toHaveBeenCalledWith(['e1'])
    expect(result).not.toHaveProperty('warnings')
  })

  it('refuses a flight whose number does not use the airline code, and saves nothing', async () => {
    db.flight_setting.findUnique.mockResolvedValue({ key: 'airline_code', value: 'XX' })
    await expect(service.confirm(input({ flight_number: 'SD232' }), STAFF)).rejects.toBeInstanceOf(UnprocessableEntityException)
    expect(tx.flight.create).not.toHaveBeenCalled()
  })

  it("accepts a pattern's own number even when it predates the airline code", async () => {
    db.flight_setting.findUnique.mockResolvedValue({ key: 'airline_code', value: 'XX' })
    db.flight_pattern.findUnique.mockResolvedValueOnce({ flight_number: 'SD232' })

    await service.confirm(input({ flight_number: 'SD232', pattern_id: 'p1' }), STAFF)

    expect(tx.flight.create).toHaveBeenCalled()
  })

  it("refuses a number that is not the pattern's own and does not use the airline code", async () => {
    db.flight_setting.findUnique.mockResolvedValue({ key: 'airline_code', value: 'XX' })
    db.flight_pattern.findUnique.mockResolvedValueOnce({ flight_number: 'SD232' })

    await expect(service.confirm(input({ flight_number: 'SD999', pattern_id: 'p1' }), STAFF)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    )
  })

  it('is blocked with 409 while schedule_approval is missing; nothing is saved or published', async () => {
    approvals.consume.mockImplementation(() =>
      Promise.resolve({ ok: false, rule: 'approval_missing' as const, detail: 'Approval not found' }),
    )

    await expect(service.confirm(input(), STAFF)).rejects.toMatchObject({ response: expect.objectContaining({ rule: 'approval_missing' }) })
    expect(tx.flight.create).not.toHaveBeenCalled()
    expect(publisher.publishCommitted).not.toHaveBeenCalled()
  })

  it('does not save a flight that fails a gate, and does not use the approval', async () => {
    feasibility.checkAircraftFeasibility.mockResolvedValue({ status: 'not_feasible', violations: [{ rule: 'overlap' }], pending: [] })

    await expect(service.confirm(input(), STAFF)).rejects.toThrow(ConflictException)
    expect(approvals.consume).not.toHaveBeenCalled()
    expect(tx.flight.create).not.toHaveBeenCalled()
  })

  it('does not save a flight whose gates Feature 9 could not answer (502), and does not use the approval', async () => {
    feasibility.checkAircraftFeasibility.mockResolvedValue({ status: 'incomplete', violations: [], pending: ['range: pending'] })

    await expect(service.confirm(input(), STAFF)).rejects.toMatchObject({
      status: 502,
      response: expect.objectContaining({ pending: ['range: pending'] }),
    })
    expect(approvals.consume).not.toHaveBeenCalled()
    expect(tx.flight.create).not.toHaveBeenCalled()
    expect(publisher.publishCommitted).not.toHaveBeenCalled()
  })

  it('requires service_date to be the local origin date of departure', async () => {
    await expect(service.confirm(input({ service_date: new Date('2026-11-02T00:00:00Z') }), STAFF)).rejects.toThrow(
      /service_date must be 2026-11-03/,
    )
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('rejects an inactive route with 422', async () => {
    db.route.findUnique.mockResolvedValue({ is_active: false })
    await expect(service.confirm(input(), STAFF)).rejects.toThrow(UnprocessableEntityException)
  })

  it('rejects an inactive origin or destination airport with 422', async () => {
    const route = {
      is_active: true,
      origin: 'ZZB',
      destination: 'ZZC',
      distance_km: 800,
      airport_route_originToairport: { timezone: 'Asia/Bangkok', is_active: true },
      airport_route_destinationToairport: { is_active: true },
    }
    db.route.findUnique.mockResolvedValueOnce({
      ...route,
      airport_route_originToairport: { ...route.airport_route_originToairport, is_active: false },
    })
    await expect(service.confirm(input(), STAFF)).rejects.toThrow(/ZZB is not active/)
    db.route.findUnique.mockResolvedValueOnce({ ...route, airport_route_destinationToairport: { is_active: false } })
    await expect(service.confirm(input(), STAFF)).rejects.toThrow(/ZZC is not active/)
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('maps a duplicate flight number and date, and the exclusion constraint, to 409', async () => {
    tx.flight.create.mockRejectedValueOnce({ code: 'P2002' })
    await expect(service.confirm(input(), STAFF)).rejects.toThrow(/already exists/)

    tx.flight.create.mockRejectedValueOnce(
      new Error('conflicting key value violates exclusion constraint "flight_timetable_no_aircraft_overlap"'),
    )
    await expect(service.confirm(input(), STAFF)).rejects.toThrow(ConflictException)
    expect(publisher.publishCommitted).not.toHaveBeenCalled()
  })
})

describe('FlightConfirmService.confirmBatch', () => {
  const service = new FlightConfirmService({} as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never)
  const confirm = jest.spyOn(service, 'confirm')
  const flight = (number: string, dep: string) =>
    input({ approval_id: `approval-${number}`, flight_number: number, scheduled_dep_at: new Date(dep) })
  const done = (number: string) => ({
    flight: { id: `f-${number}` },
    event: { id: `e-${number}`, type: 'created', seq: 1, occurred_at: new Date() },
  })

  beforeEach(() => confirm.mockReset())

  it('confirms each flight on its own and keeps going after a failure', async () => {
    confirm.mockImplementation((f) => {
      if (f.flight_number === 'ZZ102') return Promise.reject(new ConflictException({ message: 'A gate failed', rule: 'x' }))
      return Promise.resolve(done(f.flight_number) as never)
    })

    const { results, summary } = await service.confirmBatch(
      {
        flights: [
          flight('ZZ101', '2026-11-02T01:00:00Z'),
          flight('ZZ102', '2026-11-02T02:00:00Z'),
          flight('ZZ103', '2026-11-02T03:00:00Z'),
        ],
      },
      STAFF,
    )
    expect(summary).toEqual({ ok: 2, failed: 1 })

    expect(results.map((r) => [r.flight_number, r.status])).toEqual([
      ['ZZ101', 201],
      ['ZZ102', 409],
      ['ZZ103', 201],
    ])
    expect(results[1]).toMatchObject({ error: { message: 'A gate failed', rule: 'x' }, approval_id: 'approval-ZZ102' })
    expect(results[0]).toMatchObject({ result: { flight: { id: 'f-ZZ101' } } })
    expect(confirm).toHaveBeenCalledTimes(3)
  })

  it('runs the flights in departure order, one at a time, and says where each was in the request', async () => {
    const started: string[] = []
    confirm.mockImplementation(async (f) => {
      started.push(f.flight_number)
      await new Promise((resolve) => setTimeout(resolve, 5))
      return done(f.flight_number) as never
    })

    const { results } = await service.confirmBatch(
      {
        flights: [
          flight('ZZ103', '2026-11-02T03:00:00Z'),
          flight('ZZ101', '2026-11-02T01:00:00Z'),
          flight('ZZ102', '2026-11-02T02:00:00Z'),
        ],
      },
      STAFF,
    )

    expect(started).toEqual(['ZZ101', 'ZZ102', 'ZZ103'])
    expect(results.map((r) => [r.flight_number, r.index])).toEqual([
      ['ZZ101', 1],
      ['ZZ102', 2],
      ['ZZ103', 0],
    ])
  })

  it('does not hide an unexpected error', async () => {
    confirm.mockRejectedValue(new Error('db down'))
    await expect(service.confirmBatch({ flights: [flight('ZZ101', '2026-11-02T01:00:00Z')] }, STAFF)).rejects.toThrow('db down')
  })
})
