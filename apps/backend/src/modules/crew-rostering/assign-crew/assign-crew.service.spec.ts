import { ConflictException } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'
import { AssignCrewService, type Leg, type RuleLimitsRow, type RunPairing } from './assign-crew.service'
import type { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import type { AuditService } from '@backend/modules/admin-console/audit/audit.service'

// The services only need these for types; the real modules are ESM.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/db/generated/prisma/client', () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }))

const fakeClock = () => ({ now: () => new Date() })
const fakeAudit = () => ({
  resolveActor: jest.fn().mockResolvedValue({ type: 'staff', id: 'user-1', role: 'ops' }),
  write: jest.fn().mockResolvedValue({ id: 'a', seq: '1' }),
})

const RUN = '7c1b9d2e-3a44-4c1f-8f0a-5b6d7e8f9a00'
const HOUR = 3_600_000

const LIMITS: RuleLimitsRow = {
  minRestHours: 10,
  maxDutyHours: 14,
  maxFlightsPerDuty: 4,
  maxFlightHours28d: 100,
  minLocalCrew: 1,
  minPoliceInternational: 2,
  seatsPerCabinCrew: 50,
  cabinCrewPerLeg: 4,
  reportMinutes: 60,
  releaseMinutes: 30,
}

function leg(id: string, dep: string, arr: string, overrides: Partial<Leg> = {}): Leg {
  return {
    id,
    pairingId: 'p-1',
    pairingCode: 'P-1',
    flightId: `f-${id}`,
    flightNumber: `TG${id}`,
    serviceDate: dep.slice(0, 10),
    dep: new Date(dep),
    arr: new Date(arr),
    origin: 'BKK',
    destination: 'NRT',
    destinationCountry: 'jp',
    aircraftType: 'A320',
    international: true,
    localLanguages: ['ja'],
    localCrewRequired: 1,
    cabinCrewRequired: 4,
    ...overrides,
  }
}

function pairing(legs: Leg[]): RunPairing {
  return { id: 'p-1', code: 'P-1', legs, limits: LIMITS }
}

function crew(id: string, role: string, languages: string[] = []) {
  return {
    id,
    first_name: id,
    last_name: 'Test',
    role,
    languages,
    fleet_aircraft_type: role === 'police' ? '' : 'A320',
    licence_expires_on: new Date('2030-01-01T00:00:00Z'),
    crew_certification: [{ aircraft_type: 'A320', expires_on: new Date('2030-01-01T00:00:00Z') }],
  }
}

type CrewRow = ReturnType<typeof crew>

/** `planPairing` and the duty helpers are private; the tests call them directly, with no database. */
interface Internals {
  planPairing: (
    pairing: RunPairing,
    pool: CrewRow[],
    busy: Map<string, { legId: string; pairingId: string; dep: Date; arr: Date; blockDep: Date; blockArr: Date }[]>,
    options: { demoBreaks?: boolean; random?: () => number },
  ) => Record<'captain' | 'first_officer' | 'cabin_crew' | 'police', CrewRow[]>
  dutyDays: (legs: Leg[], limits: RuleLimitsRow) => Leg[][]
  personDuties: (
    legs: { legId: string; pairingId: string; dep: Date; arr: Date }[],
    context: { defaults: RuleLimitsRow },
  ) => { firstLegId: string; start: number; end: number }[]
}

function service() {
  return new AssignCrewService(
    {} as unknown as DbService,
    fakeClock() as unknown as SimulationClock,
    fakeAudit() as unknown as AuditService,
  )
}
const internals = (instance: AssignCrewService) => instance as unknown as Internals

describe('AssignCrewService auto-assign picks', () => {
  const pool = [
    crew('captain-ok', 'captain'),
    crew('captain-tired', 'captain'),
    crew('fo', 'first_officer'),
    crew('cabin-1', 'cabin_crew'),
    crew('cabin-2', 'cabin_crew'),
    crew('cabin-3', 'cabin_crew'),
    crew('cabin-4', 'cabin_crew'),
    crew('cabin-5', 'cabin_crew', ['ja']),
    crew('police-1', 'police'),
    crew('police-2', 'police'),
    crew('police-3', 'police'),
  ]
  const flight = pairing([leg('1', '2026-09-15T01:00:00Z', '2026-09-15T07:00:00Z')])
  // The second captain flies something else at the same time, so they are not legal for this pairing.
  const busy = () =>
    new Map([
      [
        'captain-tired',
        [
          {
            legId: 'other',
            pairingId: 'p-9',
            dep: new Date('2026-09-15T02:00:00Z'),
            arr: new Date('2026-09-15T06:00:00Z'),
            blockDep: new Date('2026-09-15T02:00:00Z'),
            blockArr: new Date('2026-09-15T06:00:00Z'),
          },
        ],
      ],
    ])
  // Every roll comes up 0, the roll that would trigger every demo break.
  const always = () => 0

  it('gives zero breaks by default when there is enough legal crew, whatever the dice say', () => {
    const plan = internals(service()).planPairing(flight, pool, busy(), { random: always })

    expect(plan.captain.map((member) => member.id)).toEqual(['captain-ok'])
    expect(plan.first_officer).toHaveLength(1)
    expect(plan.cabin_crew).toHaveLength(4)
    expect(plan.police).toHaveLength(2)
  })

  it('prefers a local-language speaker for the cabin when one is legal and free', () => {
    const plan = internals(service()).planPairing(flight, pool, busy(), { random: always })

    expect(plan.cabin_crew.map((member) => member.id)).toContain('cabin-5')
  })

  it('puts police who speak a language of the destination on first, and fills up with anyone free', () => {
    const officers = [crew('police-th', 'police', ['th']), crew('police-ja', 'police', ['ja', 'th']), crew('police-en', 'police', ['en'])]
    const plan = internals(service()).planPairing(flight, [...pool.filter((member) => member.role !== 'police'), ...officers], busy(), {
      random: always,
    })

    expect(plan.police).toHaveLength(2)
    expect(plan.police[0].id).toBe('police-ja')
  })

  it('does not count the flight home: on BKK-ICN-BKK the officer who speaks KO goes first, not everyone who speaks TH', () => {
    const seoulAndBack = pairing([
      leg('1', '2026-09-15T01:00:00Z', '2026-09-15T08:15:00Z', { destination: 'ICN', destinationCountry: 'kr', localLanguages: ['ko'] }),
      leg('2', '2026-09-16T03:00:00Z', '2026-09-16T05:45:00Z', {
        origin: 'ICN',
        destination: 'BKK',
        destinationCountry: 'th',
        localLanguages: ['th'],
      }),
    ])
    const officers = [
      crew('police-a', 'police', ['th', 'en']),
      crew('police-b', 'police', ['th', 'en']),
      crew('police-ko', 'police', ['ko']),
    ]
    const plan = internals(service()).planPairing(
      seoulAndBack,
      [...pool.filter((member) => member.role !== 'police'), ...officers],
      busy(),
      {
        random: always,
      },
    )

    expect(plan.police).toHaveLength(2)
    expect(plan.police[0].id).toBe('police-ko')
  })

  it('still fills the police seats when nobody speaks the language', () => {
    const korea = pairing([leg('1', '2026-09-15T01:00:00Z', '2026-09-15T07:00:00Z', { localLanguages: ['ko'] })])
    const plan = internals(service()).planPairing(korea, pool, busy(), { random: always })

    expect(plan.police).toHaveLength(2)
  })

  it('plants breaks only in demo mode', () => {
    const plan = internals(service()).planPairing(flight, pool, busy(), { demoBreaks: true, random: always })

    expect(plan.captain.map((member) => member.id)).toEqual(['captain-tired'])
    expect(plan.police).toHaveLength(1)
    expect(plan.cabin_crew.map((member) => member.id)).not.toContain('cabin-5')
  })

  it('asks for as many local speakers as the destination requires', () => {
    const speakers = [crew('s-1', 'cabin_crew', ['ja']), crew('s-2', 'cabin_crew', ['ja']), crew('s-3', 'cabin_crew', ['ja'])]
    const everyone = [...pool, ...speakers]
    const speakersOn = (required: number) => {
      const legs = pairing([leg('1', '2026-09-15T01:00:00Z', '2026-09-15T07:00:00Z', { localCrewRequired: required })])
      const plan = internals(service()).planPairing(legs, everyone, busy(), { random: always })
      return plan.cabin_crew.filter((member) => member.languages.includes('ja')).length
    }

    expect(speakersOn(1)).toBe(1)
    expect(speakersOn(2)).toBe(2)
    expect(speakersOn(3)).toBe(3)
  })

  it('keeps a person off a day trip that falls inside the days a multi-day pairing keeps them away', () => {
    // Out 2 Sep, back 4 Sep: no flight touches 3 Sep, and the night in Tokyo is far more than the 10 h rest either side.
    const away = new Map([
      [
        'captain-ok',
        [
          {
            legId: 'a-1',
            pairingId: 'p-9',
            dep: new Date('2026-09-02T01:00:00Z'),
            arr: new Date('2026-09-02T07:00:00Z'),
            blockDep: new Date('2026-09-02T01:00:00Z'),
            blockArr: new Date('2026-09-04T07:00:00Z'),
          },
          {
            legId: 'a-2',
            pairingId: 'p-9',
            dep: new Date('2026-09-04T01:00:00Z'),
            arr: new Date('2026-09-04T07:00:00Z'),
            blockDep: new Date('2026-09-02T01:00:00Z'),
            blockArr: new Date('2026-09-04T07:00:00Z'),
          },
        ],
      ],
    ])
    const dayTrip = pairing([
      leg('1', '2026-09-03T01:00:00Z', '2026-09-03T05:00:00Z'),
      leg('2', '2026-09-03T08:00:00Z', '2026-09-03T12:00:00Z'),
    ])

    const plan = internals(service()).planPairing(dayTrip, [crew('captain-ok', 'captain'), crew('captain-spare', 'captain')], away, {
      random: always,
    })

    expect(plan.captain.map((member) => member.id)).toEqual(['captain-spare'])
  })

  it('leaves a seat empty when nobody is legal', () => {
    const plan = internals(service()).planPairing(
      flight,
      pool.filter((member) => member.role !== 'first_officer'),
      busy(),
      { random: always },
    )

    expect(plan.first_officer).toEqual([])
  })
})

describe('AssignCrewService.evaluate pairing blocks', () => {
  const block = (legId: string, pairingId: string, dep: string, arr: string, blockDep: string, blockArr: string) => ({
    legId,
    pairingId,
    dep: new Date(dep),
    arr: new Date(arr),
    blockDep: new Date(blockDep),
    blockArr: new Date(blockArr),
  })
  const evaluate = (instance: AssignCrewService, ...args: unknown[]) =>
    (instance as unknown as { evaluate: (...a: unknown[]) => { rule: string; crewId: string | null }[] }).evaluate(...args)

  it('reports OVERLAP when a day trip falls inside the nights a multi-day pairing spends away', () => {
    const dayTrip = pairing([leg('1', '2026-09-03T01:00:00Z', '2026-09-03T05:00:00Z', { international: false, localLanguages: [] })])
    const captain = crew('c-1', 'captain')
    const busy = new Map([
      [
        'c-1',
        [
          block('1', 'p-1', '2026-09-03T01:00:00Z', '2026-09-03T05:00:00Z', '2026-09-03T01:00:00Z', '2026-09-03T05:00:00Z'),
          block('a-1', 'p-9', '2026-09-02T01:00:00Z', '2026-09-02T07:00:00Z', '2026-09-02T01:00:00Z', '2026-09-04T07:00:00Z'),
          block('a-2', 'p-9', '2026-09-04T01:00:00Z', '2026-09-04T07:00:00Z', '2026-09-02T01:00:00Z', '2026-09-04T07:00:00Z'),
        ],
      ],
    ])
    const context = { defaults: LIMITS, countryRules: new Map(), airportCountry: new Map(), countryLanguages: new Map(), timeZone: 'UTC' }

    const found = evaluate(
      service(),
      [dayTrip],
      [{ pairing_leg_id: '1', pairing_id: 'p-1', crew_id: 'c-1', role: 'captain', crew: captain }],
      busy,
      context,
    )

    expect(found.filter((item) => item.rule === 'OVERLAP' && item.crewId === 'c-1')).toHaveLength(1)
  })
})

describe('AssignCrewService.storeBreaks', () => {
  function setup() {
    const row = (id: string, pairingId: string) => ({
      id,
      pairing_id: pairingId,
      pairing_leg_id: `leg-${id}`,
      rule: 'REST_SHORT',
      crew_id: null,
      role: null,
      detail: 'x',
      resolved_at: null,
    })
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ status: 'draft' }]),
      rule_break: {
        findMany: jest.fn().mockResolvedValue([row('b-1', 'p-fixed'), row('b-2', 'p-left')]),
        updateMany: jest.fn(),
        deleteMany: jest.fn(),
        update: jest.fn(),
        createMany: jest.fn(),
      },
    }
    const db = { $transaction: jest.fn((run: (client: typeof tx) => Promise<unknown>) => run(tx)) }
    const instance = new AssignCrewService(
      db as unknown as DbService,
      fakeClock() as unknown as SimulationClock,
      fakeAudit() as unknown as AuditService,
    )
    const store = (draft: boolean) =>
      (instance as unknown as { storeBreaks: (...a: unknown[]) => Promise<void> }).storeBreaks('run-1', [], new Set(['p-fixed']), draft)
    return { tx, store }
  }

  it('closes a break as fixed only when its pairing is still judged; one whose pairing left the batch is deleted', async () => {
    const { tx, store } = setup()

    await store(true)

    expect(tx.rule_break.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['b-1'] } } }))
    expect(tx.rule_break.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['b-2'] } } })
  })

  it('still closes every break as fixed in a published run', async () => {
    const { tx, store } = setup()

    await store(false)

    expect(tx.rule_break.deleteMany).not.toHaveBeenCalled()
    expect(tx.rule_break.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['b-1', 'b-2'] } } }))
  })
})

describe('AssignCrewService.evaluate police seats', () => {
  const evaluate = (...args: unknown[]) =>
    (service() as unknown as { evaluate: (...a: unknown[]) => { rule: string; legId: string; detail: string }[] }).evaluate(...args)
  const flight = pairing([leg('1', '2026-09-03T01:00:00Z', '2026-09-03T05:00:00Z')])
  const context = { defaults: LIMITS, countryRules: new Map(), airportCountry: new Map(), countryLanguages: new Map(), timeZone: 'UTC' }
  const officers = ['p-1', 'p-2'].map((id) => ({
    pairing_leg_id: '1',
    pairing_id: 'p-1',
    crew_id: id,
    role: 'police',
    crew: crew(id, 'police'),
  }))
  const noSeat = (freeSeats?: Map<string, number>) =>
    evaluate([flight], officers, new Map(), context, freeSeats).filter((item) => item.rule === 'POLICE_NO_SEAT')

  it('raises POLICE_NO_SEAT when Feature 3 has fewer free front aisle seats than police on the leg', () => {
    const found = noSeat(new Map([['1', 1]]))

    expect(found).toHaveLength(1)
    expect(found[0].detail).toBe('TG1 has 1 free front aisle seat for 2 police.')
  })

  it('raises nothing when there is a seat for each officer', () => {
    expect(noSeat(new Map([['1', 2]]))).toHaveLength(0)
  })

  it('raises nothing when Feature 3 could not answer for the leg, or is not connected', () => {
    expect(noSeat(new Map())).toHaveLength(0)
    expect(noSeat(undefined)).toHaveLength(0)
  })
})

describe('AssignCrewService aircraft type', () => {
  const RATED = new Date('2030-01-01T00:00:00Z')
  const onA333 = (id: string, role: string) => ({
    ...crew(id, role),
    fleet_aircraft_type: 'A333',
    crew_certification: [{ aircraft_type: 'A333', expires_on: RATED }],
  })
  const a333 = pairing([leg('1', '2026-09-15T01:00:00Z', '2026-09-15T07:00:00Z', { aircraftType: 'A333' })])

  it('ties only pilots to the aircraft type: cabin crew and police on the A320 still crew an A333', () => {
    const pool = [
      crew('captain-320', 'captain'),
      onA333('captain-333', 'captain'),
      onA333('fo-333', 'first_officer'),
      ...['1', '2', '3', '4'].map((id) => crew(`cabin-${id}`, 'cabin_crew')),
      crew('police-1', 'police'),
      crew('police-2', 'police'),
    ]

    const plan = internals(service()).planPairing(a333, pool, new Map(), { random: () => 0 })

    expect(plan.captain.map((member) => member.id)).toEqual(['captain-333'])
    expect(plan.first_officer.map((member) => member.id)).toEqual(['fo-333'])
    expect(plan.cabin_crew).toHaveLength(4)
    expect(plan.police).toHaveLength(2)
  })

  it('raises WRONG_FLEET for a pilot on another type, never for cabin crew', () => {
    const evaluate = (...args: unknown[]) =>
      (service() as unknown as { evaluate: (...a: unknown[]) => { rule: string; crewId: string | null }[] }).evaluate(...args)
    const context = { defaults: LIMITS, countryRules: new Map(), airportCountry: new Map(), countryLanguages: new Map(), timeZone: 'UTC' }
    const seat = (id: string, role: string) => ({ pairing_leg_id: '1', pairing_id: 'p-1', crew_id: id, role, crew: crew(id, role) })

    const found = evaluate([a333], [seat('captain-320', 'captain'), seat('cabin-320', 'cabin_crew')], new Map(), context)
    const wrongFleet = found.filter((item) => item.rule === 'WRONG_FLEET').map((item) => item.crewId)

    expect(wrongFleet).toEqual(['captain-320'])
  })
})

describe('AssignCrewService.check reads police seats from Feature 3', () => {
  it('asks only for international legs that have police on them', async () => {
    const asked: string[] = []
    const instance = new AssignCrewService(
      {} as unknown as DbService,
      fakeClock() as unknown as SimulationClock,
      fakeAudit() as unknown as AuditService,
      {
        freeSeats: (flightIds: readonly string[]) => {
          asked.push(...flightIds)
          return Promise.resolve(new Map(flightIds.map((id) => [id, 4])))
        },
      },
    )
    const domestic = leg('2', '2026-09-03T08:00:00Z', '2026-09-03T10:00:00Z', { international: false })
    const international = leg('1', '2026-09-03T01:00:00Z', '2026-09-03T05:00:00Z')
    const free = await (
      instance as unknown as { freePoliceSeats: (p: unknown, a: unknown) => Promise<Map<string, number>> }
    ).freePoliceSeats(
      [pairing([international, domestic])],
      [
        { pairing_leg_id: '1', role: 'police' },
        { pairing_leg_id: '2', role: 'police' },
        { pairing_leg_id: '1', role: 'captain' },
      ],
    )

    expect(asked).toEqual(['f-1'])
    expect([...free]).toEqual([['1', 4]])
  })
})

describe('AssignCrewService duties', () => {
  it('groups a late duty and an early one under minimum rest into one duty', () => {
    // Lands 23:45 and leaves 00:05 the next day: 0.3h apart, nowhere near the 10h rest.
    const late = leg('1', '2026-09-15T20:00:00Z', '2026-09-15T23:45:00Z')
    const early = leg('2', '2026-09-16T00:05:00Z', '2026-09-16T03:00:00Z')

    const days = internals(service()).dutyDays([late, early], LIMITS)

    expect(days).toHaveLength(1)
    expect(days[0].map((item) => item.id)).toEqual(['1', '2'])
  })

  it('starts a new duty when the rest between legs reaches the minimum', () => {
    const first = leg('1', '2026-09-15T01:00:00Z', '2026-09-15T05:00:00Z')
    const next = leg('2', '2026-09-16T01:00:00Z', '2026-09-16T05:00:00Z')

    expect(internals(service()).dutyDays([first, next], LIMITS)).toHaveLength(2)
  })

  it('keeps a person’s legs of one pairing as one duty across midnight, and other pairings apart', () => {
    const own = [
      { legId: '1', pairingId: 'p-1', dep: new Date('2026-09-15T20:00:00Z'), arr: new Date('2026-09-15T23:45:00Z') },
      { legId: '2', pairingId: 'p-1', dep: new Date('2026-09-16T00:05:00Z'), arr: new Date('2026-09-16T03:00:00Z') },
    ]
    const other = [{ legId: '3', pairingId: 'p-2', dep: new Date('2026-09-16T05:00:00Z'), arr: new Date('2026-09-16T08:00:00Z') }]

    const duties = internals(service()).personDuties([...own, ...other], { defaults: LIMITS })

    expect(duties.map((duty) => duty.firstLegId)).toEqual(['1', '3'])
    // The rest between the two pairings is short and is still visible to the REST_SHORT check.
    expect((duties[1].start - duties[0].end) / HOUR).toBeLessThan(LIMITS.minRestHours)
  })
})

/** An auto-assign run over one domestic pairing, with the transaction and the audit writer recorded. */
function autoAssignSetup(options: { statusUnderLock?: string } = {}) {
  const flight = pairing([leg('1', '2026-09-15T01:00:00Z', '2026-09-15T07:00:00Z', { international: false, localLanguages: [] })])
  const tx = {
    // Both locks (run, then crew) go through here; only the run lock reads the row it returns.
    $queryRaw: jest.fn().mockResolvedValue([{ status: options.statusUnderLock ?? 'draft' }]),
    pairing_leg_assignment: {
      count: jest.fn().mockResolvedValue(0),
      deleteMany: jest.fn().mockResolvedValue({ count: 3 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    rule_break: { deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
  }
  const db = {
    crew: { findMany: jest.fn().mockResolvedValue([crew('captain-ok', 'captain')]) },
    pairing_leg_assignment: { findMany: jest.fn().mockResolvedValue([]) },
    $transaction: jest.fn(async (run: (client: typeof tx) => Promise<void>) => run(tx)),
  }
  const audit = fakeAudit()
  const instance = new AssignCrewService(
    db as unknown as DbService,
    fakeClock() as unknown as SimulationClock,
    audit as unknown as AuditService,
  )
  const loose = instance as unknown as { loadRun: unknown; check: unknown }
  loose.loadRun = jest.fn().mockResolvedValue({ run: { status: 'draft', base_airport: 'BKK' }, pairings: [flight], context: {} })
  loose.check = jest.fn().mockResolvedValue({})
  return { instance, tx, audit }
}

describe('AssignCrewService.autoAssign re-run', () => {
  it('clears the re-crewed pairings\' open and fixed breaks, so the last round is not listed as "Fixed", and keeps overrides', async () => {
    const { instance, tx } = autoAssignSetup()

    await instance.autoAssign(RUN, [])

    expect(tx.rule_break.deleteMany).toHaveBeenCalledWith({
      where: { roster_run_id: RUN, pairing_id: { in: ['p-1'] }, OR: [{ resolved_at: null }, { resolution: 'fixed' }] },
    })
  })

  it('refuses, and writes nothing, when publish flipped the run after the first read', async () => {
    const { instance, tx } = autoAssignSetup({ statusUnderLock: 'published' })

    await expect(instance.autoAssign(RUN, [])).rejects.toBeInstanceOf(ConflictException)
    expect(tx.pairing_leg_assignment.deleteMany).not.toHaveBeenCalled()
    expect(tx.pairing_leg_assignment.createMany).not.toHaveBeenCalled()
  })

  it('replaces only live automatic rows, so a sick call keeps its history row', async () => {
    const { instance, tx } = autoAssignSetup()

    await instance.autoAssign(RUN, [])

    expect(tx.pairing_leg_assignment.deleteMany).toHaveBeenCalledWith({
      where: { pairing_id: { in: ['p-1'] }, assigned_by: 'auto', unassigned_at: null },
    })
  })

  it('records the run in the audit log, in the same transaction, as the signed-in staff member', async () => {
    const { instance, tx, audit } = autoAssignSetup()

    await instance.autoAssign(RUN, [], {}, 'user-1')

    expect(audit.resolveActor).toHaveBeenCalledWith('user-1')
    expect(audit.write).toHaveBeenCalledTimes(1)
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceFeature: '8',
        action: 'update',
        entityType: 'roster_run',
        entityId: RUN,
        summary: 'Auto-assigned 1 seat on 1 pairing: P-1',
        before: { autoSeats: 3 },
        after: { autoSeats: 1, pairings: ['P-1'] },
      }),
      tx,
    )
  })
})

/** `storeBreaks` with one open NO_LEGAL_CREW break (null crew) already stored, and its writes recorded. */
function storeBreaksSetup() {
  const calls: string[] = []
  const tx = {
    $queryRaw: jest.fn(() => {
      calls.push('lock')
      return Promise.resolve([{ status: 'draft' }])
    }),
    rule_break: {
      findMany: jest.fn(() => {
        calls.push('read')
        return Promise.resolve([
          {
            id: 'b-1',
            pairing_id: 'p-1',
            pairing_leg_id: 'leg-1',
            rule: 'NO_LEGAL_CREW',
            crew_id: null,
            role: 'captain',
            detail: 'x',
            resolved_at: null,
          },
        ])
      }),
      updateMany: jest.fn(),
      update: jest.fn(),
      createMany: jest.fn(),
    },
  }
  const db = { $transaction: jest.fn(async (write: (client: typeof tx) => Promise<void>) => write(tx)) }
  const instance = new AssignCrewService(
    db as unknown as DbService,
    fakeClock() as unknown as SimulationClock,
    fakeAudit() as unknown as AuditService,
  )
  const storeBreaks = (found: unknown[], client?: unknown) =>
    (instance as unknown as { storeBreaks: (...a: unknown[]) => Promise<void> }).storeBreaks(RUN, found, new Set(['p-1']), true, client)
  return { db, tx, calls, storeBreaks }
}

describe('AssignCrewService.storeBreaks, run lock', () => {
  const sameBreak = { pairingId: 'p-1', legId: 'leg-1', rule: 'NO_LEGAL_CREW', crewId: null, role: 'captain', detail: 'x' }

  it('locks the run before reading what is stored, so two checks of one run cannot both insert the same break', async () => {
    const { tx, calls, storeBreaks } = storeBreaksSetup()

    await storeBreaks([sameBreak])

    expect(calls).toEqual(['lock', 'read'])
    expect(tx.rule_break.createMany).not.toHaveBeenCalled()
  })

  it('writes on the caller’s transaction when given one, instead of opening a second', async () => {
    const { db, tx, storeBreaks } = storeBreaksSetup()

    await storeBreaks([], tx)

    expect(db.$transaction).not.toHaveBeenCalled()
    expect(tx.rule_break.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['b-1'] } },
      data: expect.objectContaining({ resolution: 'fixed' }),
    })
  })
})

describe('AssignCrewService.scopeOf', () => {
  const service = new AssignCrewService(
    {} as unknown as DbService,
    fakeClock() as unknown as SimulationClock,
    fakeAudit() as unknown as AuditService,
  )
  const pairings = ['p-1', 'p-2', 'p-3', 'p-4'].map((id) => ({ id })) as unknown as RunPairing[]

  it('is the pairings somebody is crewed on, so the rest raise nothing', () => {
    const scope = service.scopeOf(pairings, [{ pairing_id: 'p-1' }, { pairing_id: 'p-1' }, { pairing_id: 'p-3' }])
    expect([...scope].sort()).toEqual(['p-1', 'p-3'])
  })

  it('leaves out a pairing nobody could be put on, the same as Fix & publish and publish do', () => {
    // p-2 was sent to auto-assign and came out empty: it goes to the next round, so it raises no breaks here either.
    const scope = service.scopeOf(pairings, [{ pairing_id: 'p-1' }])
    expect([...scope].sort()).toEqual(['p-1'])
  })

  it('is the whole run while nobody is crewed, so an untouched run never looks ready to publish', () => {
    expect([...service.scopeOf(pairings, [])].sort()).toEqual(['p-1', 'p-2', 'p-3', 'p-4'])
  })
})

describe('AssignCrewService not-crewed pairings', () => {
  const run = { id: RUN, base_airport: 'BKK', date_from: new Date('2026-11-20'), date_to: new Date('2026-11-21'), status: 'draft' }
  const a320 = { ...pairing([leg('1', '2026-11-20T01:00:00Z', '2026-11-20T03:00:00Z', { aircraftType: 'A320-200' })]) }
  const atr = {
    ...pairing([leg('2', '2026-11-20T04:00:00Z', '2026-11-20T06:00:00Z', { pairingId: 'p-2', aircraftType: 'ATR 72-600' })]),
    id: 'p-2',
    code: 'P-2',
  }
  const onA320 = [{ pairing_id: 'p-1', pairing_leg_id: '1', role: 'captain', crew: crew('captain-ok', 'captain') }]
  const toResult = (instance: AssignCrewService) =>
    (instance as unknown as { toResult: (...args: unknown[]) => { notCrewed: unknown[] } }).toResult.bind(instance)

  it('lists a pairing with nobody on it, and says why when no crew at the base flies its aircraft', () => {
    const result = toResult(service())(run, [a320, atr], onA320, [], new Set(['A320-200']))
    expect(result.notCrewed).toEqual([{ pairingId: 'p-2', code: 'P-2', reason: 'Nobody at BKK flies the ATR 72-600.' }])
  })

  it('lists nothing while nobody is crewed at all, since the whole run is then judged', () => {
    expect(toResult(service())(run, [a320, atr], [], [], new Set(['A320-200'])).notCrewed).toEqual([])
  })
})
