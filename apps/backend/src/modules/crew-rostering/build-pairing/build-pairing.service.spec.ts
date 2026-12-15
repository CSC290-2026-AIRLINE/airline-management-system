import { BadRequestException, ConflictException } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'
import { BuildPairingService } from './build-pairing.service'
import type { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import type { CrewNotifier } from '@backend/modules/crew-rostering/crew-notify/crew-notifier'

// The service only needs these two for types and the unique-violation check; the real modules are ESM.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/db/generated/prisma/client', () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }))

/** Feature 15's audit writer, as the service only calls it. */
const fakeAudit = () => ({
  resolveActor: jest.fn().mockResolvedValue({ type: 'staff', id: 'user-1', role: 'ops' }),
  write: jest.fn().mockResolvedValue({ id: 'audit-1', seq: '1' }),
})

const HOUR = 3_600_000
const DAY0 = Date.UTC(2026, 8, 15)
const at = (hours: number) => new Date(DAY0 + hours * HOUR)
const params = { dateFrom: '2026-09-15', dateTo: '2026-09-19', base: 'BKK' }

function flight(id: string, origin: string, destination: string, dep: number, arr: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    flight_number: `FD${id}`,
    dep_at: at(dep),
    arr_at: at(arr),
    service_date: new Date(Date.UTC(2026, 8, 15 + Math.floor(dep / 24))),
    status: 'scheduled',
    route: { origin, destination },
    aircraft: { aircraft_type: { model: 'A320' } },
    pairing_leg: null,
    ...extra,
  }
}

/** Just enough of `DbService` for `commitPairings`, with every write recorded. */
function setup(options: { flights: ReturnType<typeof flight>[]; runs?: { id: string; status: string }[] }) {
  const created: { data: { code?: string; pairing_leg: { create: { flight_id: string; added_by: string }[] } } }[] = []
  // `pairing_code_seq`: the last number it handed out. `setval` moves it; `create` without a code takes the next one.
  let sequence = 200
  const tx = {
    $executeRaw: jest.fn().mockResolvedValue(0),
    $queryRaw: jest.fn((strings: TemplateStringsArray, ...values: unknown[]) => {
      if (strings.join('?').includes('setval')) {
        sequence = Number(values[0])
        return Promise.resolve([{ setval: BigInt(sequence) }])
      }
      return Promise.resolve([{ last_value: BigInt(sequence), is_called: true }])
    }),
    roster_run: {
      create: jest.fn().mockResolvedValue({ id: 'run-new', status: 'draft' }),
      update: jest.fn(),
      // Under the lock the run is read again; it is the same one the first read found.
      findFirst: jest.fn().mockResolvedValue((options.runs ?? []).find((run) => run.status === 'draft') ?? null),
    },
    pairing: {
      create: jest.fn((args: (typeof created)[number]) => {
        created.push(args)
        if (args.data.code) return Promise.resolve({ id: `pairing-${args.data.code.slice(2)}`, code: args.data.code })
        sequence += 1
        return Promise.resolve({ id: `pairing-${sequence}`, code: `P-${sequence}` })
      }),
    },
    roster_run_pairing: { createMany: jest.fn() },
  }
  const db = {
    crew_setting: { findMany: jest.fn().mockResolvedValue([]) },
    country_legality_rule: { findMany: jest.fn().mockResolvedValue([]) },
    airport: {
      findMany: jest.fn().mockResolvedValue([
        { iata_code: 'BKK', country: 'TH', timezone: 'Asia/Bangkok' },
        { iata_code: 'NRT', country: 'JP', timezone: 'Asia/Tokyo' },
        { iata_code: 'ICN', country: 'KR', timezone: 'Asia/Seoul' },
      ]),
    },
    roster_run: { findMany: jest.fn().mockResolvedValue(options.runs ?? []) },
    flight: { findMany: jest.fn().mockResolvedValue(options.flights) },
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  }
  const audit = fakeAudit()
  return { audit, service: new BuildPairingService(db as unknown as DbService, audit as unknown as AuditService), tx, created }
}

const leg = (flightId: string, addedManually = false) => ({ flightId, addedManually })

describe('BuildPairingService.commitPairings', () => {
  // A closed day trip: out 12:30, back 19:30 (Bangkok time), well inside every limit.
  const out = flight('1', 'BKK', 'NRT', 5.5, 11.5)
  const back = flight('2', 'NRT', 'BKK', 12.5, 16.5)

  it('stores a valid draft, links it to a new run and reports the code it was given', async () => {
    const { service, tx, created } = setup({ flights: [out, back] })
    const result = await service.commitPairings(params, [{ ref: 'P-108', legs: [leg('1'), leg('2', true)] }])

    expect(result.committed).toEqual([{ ref: 'P-108', code: 'P-201' }])
    expect(result.skippedInvalid).toEqual([])
    expect(tx.roster_run.create).toHaveBeenCalledTimes(1)
    expect(created[0].data.pairing_leg.create).toEqual([
      { flight_id: '1', added_by: 'auto' },
      { flight_id: '2', added_by: 'ops' },
    ])
    expect(tx.roster_run_pairing.createMany).toHaveBeenCalledWith({ data: [{ roster_run_id: 'run-new', pairing_id: 'pairing-201' }] })
  })

  it('writes one audit row per pairing it stores, in the same transaction, with the flights and the run', async () => {
    const { service, tx, audit } = setup({ flights: [out, back] })

    await service.commitPairings(params, [{ ref: 'P-108', legs: [leg('1'), leg('2')] }], 'user-1')

    expect(audit.resolveActor).toHaveBeenCalledWith('user-1')
    expect(audit.write).toHaveBeenCalledTimes(1)
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceFeature: '8',
        action: 'create',
        entityType: 'pairing',
        entityId: 'pairing-201',
        after: { flights: ['FD1', 'FD2'], rosterRunId: 'run-new' },
      }),
      tx,
    )
  })

  it('writes no audit row for a draft it leaves out', async () => {
    const { service, audit } = setup({ flights: [out, back] })

    await service.commitPairings(params, [{ ref: 'P-108', legs: [leg('1')] }], 'user-1').catch(() => undefined)

    expect(audit.write).not.toHaveBeenCalled()
  })

  it('reuses the draft run for the window instead of creating another', async () => {
    const { service, tx } = setup({ flights: [out, back], runs: [{ id: 'run-1', status: 'draft' }] })
    const result = await service.commitPairings(params, [{ ref: 'P-108', legs: [leg('1'), leg('2')] }])
    expect(tx.roster_run.create).not.toHaveBeenCalled()
    expect(result.rosterRun.id).toBe('run-1')
  })

  it('re-checks legality and leaves out a draft that does not come home, without storing it', async () => {
    const { service, tx } = setup({ flights: [out, back] })
    const result = await service.commitPairings(params, [
      { ref: 'P-108', legs: [leg('1')] },
      { ref: 'P-109', legs: [leg('1'), leg('2')] },
    ])
    expect(result.skippedInvalid).toEqual(['P-108'])
    expect(result.committed.map((row) => row.ref)).toEqual(['P-109'])
    expect(tx.pairing.create).toHaveBeenCalledTimes(1)
  })

  it('leaves out a draft that mixes aircraft types, which nobody could crew', async () => {
    const otherType = flight('2', 'NRT', 'BKK', 12.5, 16.5, { aircraft: { aircraft_type: { model: 'ATR 72-600' } } })
    const { service, tx } = setup({ flights: [out, otherType] })

    const result = await service.commitPairings(params, [{ ref: 'P-108', legs: [leg('1'), leg('2')] }])

    expect(result.skippedInvalid).toEqual(['P-108'])
    expect(tx.pairing.create).not.toHaveBeenCalled()
  })

  it('skips a draft with a flight that is already in another pairing, and a flight claimed twice in one request', async () => {
    const taken = flight('1', 'BKK', 'NRT', 5.5, 11.5, { pairing_leg: { pairing_id: 'someone-else' } })
    const first = setup({ flights: [taken, back] })
    expect((await first.service.commitPairings(params, [{ ref: 'P-108', legs: [leg('1'), leg('2')] }])).skippedTaken).toEqual(['P-108'])

    const second = setup({ flights: [out, back] })
    const result = await second.service.commitPairings(params, [
      { ref: 'P-108', legs: [leg('1'), leg('2')] },
      { ref: 'P-109', legs: [leg('1'), leg('2')] },
    ])
    expect(result.committed.map((row) => row.ref)).toEqual(['P-108'])
    expect(result.skippedTaken).toEqual(['P-109'])
  })

  it('leaves out a valid draft that runs past the window', async () => {
    const { service, tx } = setup({ flights: [out, back] })
    const result = await service.commitPairings({ ...params, dateTo: '2026-09-14', dateFrom: '2026-09-14' }, [
      { ref: 'P-108', legs: [leg('1'), leg('2')] },
    ])
    expect(result.skippedOutsideWindow).toEqual(['P-108'])
    expect(tx.pairing.create).not.toHaveBeenCalled()
  })

  it('takes the lock on base and dates, then looks the run up again, so two commits at once share one draft run', async () => {
    const { service, tx } = setup({ flights: [out, back], runs: [{ id: 'run-7', status: 'draft' }] })

    await service.commitPairings(params, [{ ref: 'P-108', legs: [leg('1'), leg('2')] }])

    // One lock for the window's run, one for handing out pairing codes.
    expect(tx.$executeRaw).toHaveBeenCalledTimes(2)
    expect(tx.roster_run.findFirst).toHaveBeenCalled()
    expect(tx.roster_run.create).not.toHaveBeenCalled()
    expect(tx.roster_run_pairing.createMany).toHaveBeenCalledWith({ data: [{ roster_run_id: 'run-7', pairing_id: expect.any(String) }] })
  })

  it('keeps the code each proposal showed, so leaving one out does not renumber the rest', async () => {
    const third = flight('3', 'BKK', 'NRT', 29.5, 35.5)
    const fourth = flight('4', 'NRT', 'BKK', 36.5, 40.5)
    const { service, tx, created } = setup({ flights: [out, back, third, fourth] })

    // The sequence's next number is P-201. P-202 was proposed too but not committed.
    const result = await service.commitPairings(params, [
      { ref: 'P-201', legs: [leg('1'), leg('2')] },
      { ref: 'P-203', legs: [leg('3'), leg('4')] },
    ])

    expect(result.committed).toEqual([
      { ref: 'P-201', code: 'P-201' },
      { ref: 'P-203', code: 'P-203' },
    ])
    expect(created.map((row) => row.data.code)).toEqual(['P-201', 'P-203'])
    // The sequence is moved past each kept code, so the next commit cannot hand it out again.
    expect(tx.$queryRaw).toHaveBeenCalledWith(expect.anything(), 203)
  })

  it('falls back to the sequence for a proposal whose code another commit already passed', async () => {
    const { service, created } = setup({ flights: [out, back] })

    const result = await service.commitPairings(params, [{ ref: 'P-150', legs: [leg('1'), leg('2')] }])

    expect(result.committed).toEqual([{ ref: 'P-150', code: 'P-201' }])
    expect(created[0].data.code).toBeUndefined()
  })

  it('refuses an empty commit', async () => {
    await expect(setup({ flights: [] }).service.commitPairings(params, [])).rejects.toBeInstanceOf(BadRequestException)
  })

  it('opens a new draft run beside a published one, so pairings made later can still be crewed and published', async () => {
    const { service, tx } = setup({ flights: [out, back], runs: [{ id: 'run-1', status: 'published' }] })

    const result = await service.commitPairings(params, [{ ref: 'P-108', legs: [leg('1'), leg('2')] }])

    expect(result.committed).toHaveLength(1)
    expect(tx.roster_run.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ status: 'draft' }) }))
    expect(tx.roster_run.create).toHaveBeenCalledTimes(1)
    expect(tx.roster_run_pairing.createMany).toHaveBeenCalledWith({ data: [{ roster_run_id: 'run-new', pairing_id: expect.any(String) }] })
  })
})

/** Just enough of `DbService` for `saveLegs`. The pairing is in a draft run only when `inRun` is set. */
function setupEdit({ inRun = false, statusUnderLock = 'draft' }: { inRun?: boolean; statusUnderLock?: string } = {}) {
  const out = flight('1', 'BKK', 'NRT', 1, 7)
  const back = flight('2', 'NRT', 'BKK', 9, 15)
  const row = {
    id: 'pairing-1',
    code: 'P-1',
    base_airport: 'BKK',
    pairing_leg: [
      { id: 'leg-1', added_by: 'auto', flight: out },
      { id: 'leg-2', added_by: 'auto', flight: back },
    ],
    roster_run_pairing: inRun ? { roster_run: { id: 'run-1', status: 'draft' } } : null,
  }
  const tx = {
    // The run lock: the status as it is under the lock, which publish may have changed since the first read.
    $queryRaw: jest.fn().mockResolvedValue([{ status: statusUnderLock }]),
    rule_break: { deleteMany: jest.fn() },
    pairing_leg_assignment: { deleteMany: jest.fn() },
    roster_run_pairing: { deleteMany: jest.fn() },
    pairing_leg: { deleteMany: jest.fn(), createMany: jest.fn() },
    pairing: { update: jest.fn(), delete: jest.fn() },
  }
  const db = {
    crew_setting: { findMany: jest.fn().mockResolvedValue([]) },
    country_legality_rule: { findMany: jest.fn().mockResolvedValue([]) },
    airport: {
      findMany: jest.fn().mockResolvedValue([
        { iata_code: 'BKK', country: 'TH', timezone: 'Asia/Bangkok' },
        { iata_code: 'NRT', country: 'JP', timezone: 'Asia/Tokyo' },
      ]),
    },
    pairing: {
      findUnique: jest.fn().mockResolvedValue(row),
      findMany: jest.fn().mockResolvedValue([{ id: row.id, roster_run_pairing: { pairing_id: row.id } }]),
      deleteMany: jest.fn(),
    },
    flight: { findMany: jest.fn().mockResolvedValue([flight('1', 'BKK', 'NRT', 1, 7, { pairing_leg: { pairing_id: 'pairing-1' } })]) },
    $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
  }
  const audit = fakeAudit()
  return { audit, service: new BuildPairingService(db as unknown as DbService, audit as unknown as AuditService), tx, db }
}

describe('BuildPairingService.deletePairing', () => {
  it('refuses, and deletes nothing, when publish got the run first, checked under the run lock', async () => {
    const { service, tx } = setupEdit({ inRun: true, statusUnderLock: 'published' })

    await expect(service.deletePairing('pairing-1')).rejects.toBeInstanceOf(ConflictException)
    expect(tx.$queryRaw).toHaveBeenCalled()
    expect(tx.pairing.delete).not.toHaveBeenCalled()
  })
})

describe('BuildPairingService.saveLegs', () => {
  it('replaces the legs of a pairing that is in no run', async () => {
    const { service, tx } = setupEdit()

    const result = await service.saveLegs('pairing-1', [leg('1')])

    expect(tx.pairing_leg.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['leg-2'] } } })
    expect(result.withdrawnFromRun).toBe(false)
  })

  it('refuses a pairing committed to a draft run, so it cannot skip the commit checks, and changes nothing', async () => {
    const { service, tx, db } = setupEdit({ inRun: true })

    // Taking the flight home off leaves a pairing that ends away from base, which commit would have refused.
    await expect(service.saveLegs('pairing-1', [leg('1')])).rejects.toBeInstanceOf(ConflictException)

    expect(db.flight.findMany).not.toHaveBeenCalled()
    expect(tx.pairing_leg.createMany).not.toHaveBeenCalled()
    expect(tx.pairing_leg.deleteMany).not.toHaveBeenCalled()
  })

  it('refuses flights on two aircraft types and changes nothing', async () => {
    const { service, tx, db } = setupEdit()
    db.flight.findMany.mockResolvedValue([
      flight('1', 'BKK', 'NRT', 1, 7, { pairing_leg: { pairing_id: 'pairing-1' } }),
      flight('3', 'NRT', 'BKK', 9, 15, { aircraft: { aircraft_type: { model: 'ATR 72-600' } } }),
    ])

    await expect(service.saveLegs('pairing-1', [leg('1'), leg('3')])).rejects.toBeInstanceOf(BadRequestException)

    expect(tx.pairing_leg.createMany).not.toHaveBeenCalled()
    expect(tx.pairing_leg.deleteMany).not.toHaveBeenCalled()
  })

  it('records which flights were added and taken off, in the transaction that changes them', async () => {
    const { service, tx, audit } = setupEdit()

    await service.saveLegs('pairing-1', [leg('1')], 'user-1')

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'update',
        entityType: 'pairing',
        entityId: 'pairing-1',
        summary: expect.stringContaining('removed FD2'),
        before: { flights: ['FD1', 'FD2'] },
        after: { flights: ['FD1'] },
      }),
      tx,
    )
  })
})

describe('BuildPairingService.flightImpact', () => {
  const FLIGHT = '11111111-1111-4111-8111-111111111111'
  function impactService(options: { pairing?: boolean }) {
    const db = {
      flight: {
        findUnique: jest.fn().mockResolvedValue({
          id: FLIGHT,
          flight_number: 'FD1',
          pairing_leg: options.pairing
            ? { pairing: { id: 'pairing-1', code: 'P-1', roster_run_pairing: { roster_run: { id: 'run-1', status: 'draft' } } } }
            : null,
        }),
      },
      pairing_leg_assignment: {
        findMany: jest.fn().mockResolvedValue([
          { role: 'captain', crew: { id: 'c-1', first_name: 'Somchai', last_name: 'Kittipong' } },
          // The same person on the next leg of the pairing counts once.
          { role: 'captain', crew: { id: 'c-1', first_name: 'Somchai', last_name: 'Kittipong' } },
          { role: 'police', crew: { id: 'c-2', first_name: 'Anan', last_name: 'Sukhum' } },
        ]),
      },
    }
    const audit = fakeAudit()
    return { audit, service: new BuildPairingService(db as unknown as DbService, audit as unknown as AuditService), db }
  }

  it('counts the pairings that use the flight and the crew on them once each', async () => {
    const { service, db } = impactService({ pairing: true })

    const result = await service.flightImpact(FLIGHT)

    expect(result).toMatchObject({ flightNumber: 'FD1', pairingCount: 1, crewCount: 2 })
    expect(result.pairings[0]).toMatchObject({ code: 'P-1', rosterRunId: 'run-1', rosterRunStatus: 'draft' })
    expect(db.pairing_leg_assignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { pairing_id: 'pairing-1', unassigned_at: null } }),
    )
  })

  it('reports nothing affected for a flight in no pairing, and does not read assignments', async () => {
    const { service, db } = impactService({ pairing: false })

    expect(await service.flightImpact(FLIGHT)).toMatchObject({ pairings: [], pairingCount: 0, crewCount: 0 })
    expect(db.pairing_leg_assignment.findMany).not.toHaveBeenCalled()
  })
})

describe('BuildPairingService.releaseCancelledFlights', () => {
  /** A pairing in a published run, with the flights it holds; the ones with `status: 'cancelled'` came off in Feature 2. */
  function setupCancel(
    flights: ReturnType<typeof flight>[],
    options: { runStatus?: string; notifier?: ReturnType<typeof fakeNotifier> } = {},
  ) {
    const row = {
      id: 'pairing-1',
      code: 'P-1',
      base_airport: 'BKK',
      pairing_leg: flights.map((item, index) => ({ id: `leg-${index + 1}`, added_by: 'auto', flight: item })),
      roster_run_pairing: { roster_run: { id: 'run-1', status: 'published' } },
    }
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ status: options.runStatus ?? 'published' }]),
      roster_run_pairing: { findUnique: jest.fn().mockResolvedValue({ roster_run_id: 'run-1' }), deleteMany: jest.fn() },
      rule_break: { deleteMany: jest.fn() },
      pairing_leg_assignment: { deleteMany: jest.fn() },
      pairing_leg: { deleteMany: jest.fn() },
      pairing: { findUnique: jest.fn().mockResolvedValue(row), update: jest.fn(), delete: jest.fn() },
    }
    const db = {
      crew_setting: { findMany: jest.fn().mockResolvedValue([]) },
      country_legality_rule: { findMany: jest.fn().mockResolvedValue([]) },
      airport: {
        findMany: jest.fn().mockResolvedValue([
          { iata_code: 'BKK', country: 'TH', timezone: 'Asia/Bangkok' },
          { iata_code: 'CNX', country: 'TH', timezone: 'Asia/Bangkok' },
          { iata_code: 'NRT', country: 'JP', timezone: 'Asia/Tokyo' },
        ]),
      },
      pairing_leg: {
        findMany: jest.fn().mockResolvedValue(flights.some((item) => item.status === 'cancelled') ? [{ pairing_id: 'pairing-1' }] : []),
      },
      pairing: { findUnique: jest.fn().mockResolvedValue({ base_airport: 'BKK' }) },
      $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)),
    }
    const audit = fakeAudit()
    const service = new BuildPairingService(
      db as unknown as DbService,
      audit as unknown as AuditService,
      options.notifier as unknown as CrewNotifier,
    )
    return { audit, tx, db, service }
  }

  /** Stands in for the crew emails: `collect` answers one notice named after its type, and `send` is only recorded. */
  function fakeNotifier() {
    return {
      collect: jest.fn((_client: unknown, type: string) => Promise.resolve([{ type, sourceEventId: `${type}:row` }])),
      send: jest.fn(),
    }
  }

  it('emails the crew of a published roster that the pairing is cancelled, reading their rows before they are deleted', async () => {
    const notifier = fakeNotifier()
    const { service, tx } = setupCancel([flight('1', 'BKK', 'CNX', 1, 2), flight('2', 'CNX', 'BKK', 4, 5, { status: 'cancelled' })], {
      notifier,
    })

    await service.releaseCancelledFlights({ flightId: '2' })

    expect(notifier.collect).toHaveBeenCalledWith(tx, 'crew_pairing_cancelled', { pairing_id: 'pairing-1' })
    expect(notifier.collect.mock.invocationCallOrder[0]).toBeLessThan(tx.pairing_leg_assignment.deleteMany.mock.invocationCallOrder[0])
    expect(notifier.send).toHaveBeenCalledWith([{ type: 'crew_pairing_cancelled', sourceEventId: 'crew_pairing_cancelled:row' }])
  })

  it('emails only the crew of the cancelled legs when the pairing keeps the rest', async () => {
    const notifier = fakeNotifier()
    const { service, tx } = setupCancel(
      [
        flight('1', 'BKK', 'NRT', 1, 6),
        flight('2', 'NRT', 'BKK', 7, 12),
        flight('3', 'BKK', 'CNX', 30, 31, { status: 'cancelled' }),
        flight('4', 'CNX', 'BKK', 33, 34, { status: 'cancelled' }),
      ],
      { notifier },
    )

    await service.releaseCancelledFlights({ rosterRunId: 'run-1' })

    expect(notifier.collect).toHaveBeenCalledWith(tx, 'crew_duty_removed', { pairing_leg_id: { in: ['leg-3', 'leg-4'] } })
    expect(notifier.collect.mock.invocationCallOrder[0]).toBeLessThan(tx.pairing_leg_assignment.deleteMany.mock.invocationCallOrder[0])
  })

  it('emails nobody when the roster is still a draft', async () => {
    const notifier = fakeNotifier()
    const { service, tx } = setupCancel([flight('1', 'BKK', 'CNX', 1, 2), flight('2', 'CNX', 'BKK', 4, 5, { status: 'cancelled' })], {
      runStatus: 'draft',
      notifier,
    })

    await service.releaseCancelledFlights({ flightId: '2' })

    expect(tx.pairing.delete).toHaveBeenCalled()
    expect(notifier.collect).not.toHaveBeenCalled()
    expect(notifier.send).toHaveBeenCalledWith([])
  })

  it('emails nobody when the change rolls back', async () => {
    const notifier = fakeNotifier()
    const { service, tx } = setupCancel([flight('1', 'BKK', 'CNX', 1, 2), flight('2', 'CNX', 'BKK', 4, 5, { status: 'cancelled' })], {
      notifier,
    })
    tx.pairing.delete.mockRejectedValue(new Error('lost the connection'))

    await expect(service.releaseCancelledFlights({ flightId: '2' })).rejects.toThrow('lost the connection')
    expect(notifier.send).not.toHaveBeenCalled()
  })

  it('takes the pairing out of its run when the way home is cancelled, so its other flight goes back to Build pairings', async () => {
    const { service, tx, audit } = setupCancel([flight('1', 'BKK', 'CNX', 1, 2), flight('2', 'CNX', 'BKK', 4, 5, { status: 'cancelled' })])

    const [outcome] = await service.releaseCancelledFlights({ flightId: '2' })

    expect(outcome).toEqual({
      pairingCode: 'P-1',
      rosterRunId: 'run-1',
      result: 'pairing-removed',
      cancelledFlightNumbers: ['FD2'],
      releasedFlightNumbers: ['FD1'],
    })
    // Under the run's lock, published or not; then breaks, crew and run link go, then the pairing.
    expect(tx.$queryRaw).toHaveBeenCalled()
    expect(tx.rule_break.deleteMany).toHaveBeenCalledWith({ where: { pairing_id: 'pairing-1' } })
    expect(tx.pairing_leg_assignment.deleteMany).toHaveBeenCalledWith({ where: { pairing_id: 'pairing-1' } })
    expect(tx.roster_run_pairing.deleteMany).toHaveBeenCalledWith({ where: { pairing_id: 'pairing-1' } })
    expect(tx.pairing.delete).toHaveBeenCalledWith({ where: { id: 'pairing-1' } })
    // Logged by the system, with the run, so Fix & publish can say what happened.
    expect(audit.resolveActor).toHaveBeenCalledWith(undefined)
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'delete',
        entityId: 'pairing-1',
        summary: expect.stringContaining('FD2 cancelled by Flight Scheduling, so pairing P-1 could no longer return to base'),
        before: { flights: ['FD1', 'FD2'], rosterRunId: 'run-1' },
      }),
      tx,
    )
  })

  it('keeps the pairing without the cancelled legs when the rest still returns to base', async () => {
    const { service, tx } = setupCancel([
      flight('1', 'BKK', 'NRT', 1, 6),
      flight('2', 'NRT', 'BKK', 7, 12),
      flight('3', 'BKK', 'CNX', 30, 31, { status: 'cancelled' }),
      flight('4', 'CNX', 'BKK', 33, 34, { status: 'cancelled' }),
    ])

    const [outcome] = await service.releaseCancelledFlights({ rosterRunId: 'run-1' })

    expect(outcome).toMatchObject({ result: 'leg-removed', cancelledFlightNumbers: ['FD3', 'FD4'], releasedFlightNumbers: [] })
    expect(tx.rule_break.deleteMany).toHaveBeenCalledWith({ where: { pairing_leg_id: { in: ['leg-3', 'leg-4'] } } })
    expect(tx.pairing_leg_assignment.deleteMany).toHaveBeenCalledWith({ where: { pairing_leg_id: { in: ['leg-3', 'leg-4'] } } })
    expect(tx.pairing_leg.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['leg-3', 'leg-4'] } } })
    expect(tx.pairing.delete).not.toHaveBeenCalled()
  })

  it('keeps a leg that already flew, so the crew keep the work they did', async () => {
    const { service, tx } = setupCancel([
      flight('1', 'BKK', 'CNX', 1, 2, { status: 'arrived' }),
      flight('2', 'CNX', 'BKK', 4, 5, { status: 'cancelled' }),
    ])

    const [outcome] = await service.releaseCancelledFlights({ flightId: '2' })

    expect(outcome).toMatchObject({ result: 'kept-flown', releasedFlightNumbers: [] })
    expect(tx.pairing_leg.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['leg-2'] } } })
    expect(tx.pairing.delete).not.toHaveBeenCalled()
  })

  it('does nothing when no flight of the run is cancelled', async () => {
    const { service, db } = setupCancel([flight('1', 'BKK', 'CNX', 1, 2), flight('2', 'CNX', 'BKK', 4, 5)])

    expect(await service.releaseCancelledFlights({ rosterRunId: 'run-1' })).toEqual([])
    expect(db.$transaction).not.toHaveBeenCalled()
  })
})
