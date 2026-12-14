import { ConflictException } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'
import type { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'
import type { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import type { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import type { AssignCrewService } from '@backend/modules/crew-rostering/assign-crew/assign-crew.service'
import type { CrewNotifier } from '@backend/modules/crew-rostering/crew-notify/crew-notifier'
import { Prisma } from '@backend/db/generated/prisma/client'
import { FixPublishService, groupSeatBreaks, inFlightOrder } from './fix-publish.service'

// The services only need these for types; the real modules are ESM.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/db/generated/prisma/client', () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }))

const RUN = '7c1b9d2e-3a44-4c1f-8f0a-5b6d7e8f9a00'

const fakeClock = () => ({ now: () => new Date() })

/** Stands in for Feature 15's audit reader: no flight of these runs was cancelled. */
const noAuditLog = { listAudit: () => Promise.resolve({ items: [], next_cursor: null, has_more: false }) }

/** Stands in for Feature 15's `AuditService`: the actor is resolved up front and every row goes through `write`. */
function fakeAudit() {
  return {
    resolveActor: jest.fn().mockResolvedValue({ type: 'staff', id: 'user-1', role: 'ops' }),
    write: jest.fn().mockResolvedValue({ id: 'audit-1', seq: '1' }),
  }
}

/** Stands in for the crew emails: `collect` answers one notice named after its type, and `send` is only recorded. */
function fakeNotifier() {
  return {
    collect: jest.fn((_client: unknown, type: string) => Promise.resolve([{ type, sourceEventId: `${type}:row` }])),
    send: jest.fn(),
  }
}

/** Just enough of `DbService` for `publish`, with the order of lock, re-check and writes recorded. */
function setupPublish(
  options: {
    locked?: { status: string }
    open?: number
    pairings?: number
    flipped?: number
    inRun?: string[]
    crewed?: string[]
    notifier?: ReturnType<typeof fakeNotifier>
  } = {},
) {
  const { locked = { status: 'draft' }, open = 0, pairings = 3, flipped = 1, inRun = ['p-1', 'p-2', 'p-3'], crewed = inRun } = options
  const calls: string[] = []
  const tx = {
    $queryRaw: jest.fn(() => {
      calls.push('lock')
      return Promise.resolve([locked])
    }),
    roster_run_pairing: {
      count: jest.fn().mockResolvedValue(pairings),
      findMany: jest.fn().mockResolvedValue(inRun.map((id) => ({ pairing_id: id }))),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    rule_break: { count: jest.fn().mockResolvedValue(open), deleteMany: jest.fn().mockResolvedValue({ count: 0 }) },
    roster_run: {
      updateMany: jest.fn().mockResolvedValue({ count: flipped }),
      findUniqueOrThrow: jest
        .fn()
        .mockResolvedValue({ base_airport: 'BKK', date_from: new Date('2026-09-15'), date_to: new Date('2026-09-19') }),
      create: jest.fn().mockResolvedValue({ id: 'next-run' }),
    },
  }
  const db = {
    roster_run: { findUnique: jest.fn().mockResolvedValue({ id: RUN, status: 'draft' }) },
    $transaction: jest.fn(async (run: (client: typeof tx) => Promise<void>) => run(tx)),
  }
  const assign = {
    check: jest.fn(() => {
      calls.push('check')
      return Promise.resolve()
    }),
    scopeIds: jest.fn().mockResolvedValue(new Set(crewed)),
  }
  const audit = fakeAudit()
  const service = new FixPublishService(
    db as unknown as DbService,
    assign as unknown as AssignCrewService,
    audit as unknown as AuditService,
    fakeClock() as unknown as SimulationClock,
    noAuditLog as unknown as AdminConsoleService,
    options.notifier as unknown as CrewNotifier,
  )
  jest
    .spyOn(service as unknown as { buildState: () => Promise<unknown> }, 'buildState')
    .mockResolvedValue({ rosterRun: { status: 'published' } })
  return { service, tx, calls, audit, assign }
}

/**
 * `swap` with the world and plan stubbed, and the transaction recorded. `resolvedUnderLock` is what the break looks like
 * when it is read again under the run lock: closed if another operator got there first.
 */
function swapSetup(
  world: unknown,
  plan: unknown,
  options: {
    resolvedUnderLock?: boolean
    named?: Record<string, unknown>
    openSibling?: Record<string, unknown>
    runStatus?: string
    notifier?: ReturnType<typeof fakeNotifier>
  } = {},
) {
  const named = {
    id: 'brk-1',
    roster_run_id: 'run-1',
    pairing_id: 'p-1',
    pairing_leg_id: 'leg-1',
    rule: 'NO_LOCAL_CREW',
    role: null,
    crew_id: null,
    detail: 'x',
    resolved_at: null,
    ...options.named,
  }
  const closedUnderLock = { ...named, resolved_at: options.resolvedUnderLock ? new Date() : named.resolved_at }
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ status: options.runStatus ?? 'draft' }]),
    rule_break: {
      findUnique: jest.fn().mockResolvedValue(closedUnderLock),
      findFirst: jest.fn().mockResolvedValue(options.resolvedUnderLock ? null : (options.openSibling ?? null)),
    },
    pairing_leg_assignment: { updateMany: jest.fn(), createMany: jest.fn() },
  }
  const db = {
    rule_break: { findUnique: jest.fn().mockResolvedValue(named), findFirst: jest.fn().mockResolvedValue(options.openSibling ?? null) },
    $transaction: jest.fn((write: (client: typeof tx) => Promise<unknown>) => write(tx)),
  }
  const audit = fakeAudit()
  const service = new FixPublishService(
    db as unknown as DbService,
    {} as AssignCrewService,
    audit as unknown as AuditService,
    fakeClock() as unknown as SimulationClock,
    noAuditLog as unknown as AdminConsoleService,
    options.notifier as unknown as CrewNotifier,
  )
  const internals = service as unknown as Record<'readBreak' | 'loadWorld' | 'planFor' | 'candidateFor', unknown>
  jest.spyOn(internals as { readBreak: () => Promise<unknown> }, 'readBreak').mockResolvedValue(named)
  jest.spyOn(internals as { loadWorld: () => Promise<unknown> }, 'loadWorld').mockResolvedValue(world)
  jest.spyOn(internals as { planFor: () => unknown }, 'planFor').mockReturnValue(plan)
  jest.spyOn(service, 'check').mockResolvedValue({ breaks: [] } as never)
  return { service, tx, db, audit }
}

describe('FixPublishService.publish', () => {
  it('locks the run, re-checks it under the lock, then flips it once', async () => {
    const { service, tx, calls, audit, assign } = setupPublish()

    await service.publish(RUN, 'user-1')

    expect(calls).toEqual(['lock', 'check'])
    // On the publish transaction, so the check and the flip see and commit the same roster.
    expect(assign.check).toHaveBeenCalledWith(RUN, tx)
    expect(assign.scopeIds).toHaveBeenCalledWith(RUN, tx)
    expect(tx.roster_run.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: RUN, status: 'draft' } }))
    expect(audit.resolveActor).toHaveBeenCalledWith('user-1')
    expect(audit.write).toHaveBeenCalledTimes(1)
    expect(audit.write).toHaveBeenCalledWith(expect.objectContaining({ sourceFeature: '8', action: 'status_change' }), tx)
  })

  it('publishes only the pairings somebody crewed and moves the rest into a new draft run for the same window', async () => {
    const { service, tx } = setupPublish({ inRun: ['p-1', 'p-2', 'p-3', 'p-4'], crewed: ['p-1', 'p-2'] })

    await service.publish(RUN, 'user-1')

    expect(tx.roster_run.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ base_airport: 'BKK', status: 'draft' }) }),
    )
    expect(tx.rule_break.deleteMany).toHaveBeenCalledWith({ where: { roster_run_id: RUN, pairing_id: { in: ['p-3', 'p-4'] } } })
    expect(tx.roster_run_pairing.updateMany).toHaveBeenCalledWith({
      where: { roster_run_id: RUN, pairing_id: { in: ['p-3', 'p-4'] } },
      data: { roster_run_id: 'next-run' },
    })
    expect(tx.roster_run.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: RUN, status: 'draft' } }))
  })

  it('makes no second run when every pairing in the run was crewed', async () => {
    const { service, tx } = setupPublish({ inRun: ['p-1', 'p-2'], crewed: ['p-1', 'p-2'] })

    await service.publish(RUN, 'user-1')

    expect(tx.roster_run.create).not.toHaveBeenCalled()
    expect(tx.roster_run_pairing.updateMany).not.toHaveBeenCalled()
  })

  it('refuses while a break is open, and does not flip the run', async () => {
    const { service, tx } = setupPublish({ open: 2 })

    await expect(service.publish(RUN, 'user-1')).rejects.toMatchObject({
      response: { error: { code: 'ROSTER_HAS_BREAKS', message: 'close 2 open breaks to publish' } },
    })
    expect(tx.roster_run.updateMany).not.toHaveBeenCalled()
  })

  it('finds a run published by someone else while it waited for the lock, and stops before re-checking', async () => {
    const { service, calls, audit } = setupPublish({ locked: { status: 'published' } })

    await expect(service.publish(RUN, 'user-1')).rejects.toThrow(ConflictException)
    expect(calls).toEqual(['lock'])
    expect(audit.write).not.toHaveBeenCalled()
  })

  it('writes no second audit line when the guarded flip changes nothing', async () => {
    const { service, audit } = setupPublish({ flipped: 0 })

    await expect(service.publish(RUN, 'user-1')).rejects.toThrow('already published')
    expect(audit.write).not.toHaveBeenCalled()
  })

  it('emails the crew of the published batch once it commits, read after the uncrewed pairings moved out', async () => {
    const notifier = fakeNotifier()
    const { service, tx } = setupPublish({ inRun: ['p-1', 'p-2', 'p-3'], crewed: ['p-1'], notifier })

    await service.publish(RUN, 'user-1')

    expect(notifier.collect).toHaveBeenCalledTimes(1)
    expect(notifier.collect).toHaveBeenCalledWith(tx, 'roster_published', { roster_run_pairing: { roster_run_id: RUN } })
    expect(notifier.collect.mock.invocationCallOrder[0]).toBeGreaterThan(tx.roster_run_pairing.updateMany.mock.invocationCallOrder[0])
    expect(notifier.send).toHaveBeenCalledWith([{ type: 'roster_published', sourceEventId: 'roster_published:row' }])
  })

  it('emails nobody when the publish is refused', async () => {
    const notifier = fakeNotifier()
    const { service } = setupPublish({ open: 1, notifier })

    await expect(service.publish(RUN, 'user-1')).rejects.toThrow(ConflictException)
    expect(notifier.send).not.toHaveBeenCalled()
  })
})

/** The rules a cover has to pass, called directly: the page filters on role and presence, so only a direct swap reaches them. */
describe('FixPublishService cover rules', () => {
  const leg = {
    id: 'leg-1',
    pairingId: 'p-1',
    flightNumber: 'TX103',
    serviceDate: '2026-09-17',
    aircraftType: 'A320',
    dep: new Date('2026-09-17T04:30:00Z'),
    arr: new Date('2026-09-17T05:55:00Z'),
  }
  const limits = { minRestHours: 10, maxFlightHours28d: 100, reportMinutes: 60, releaseMinutes: 0 }
  const captainSeat = { mode: 'add', role: 'captain', scope: [leg], languages: [] }

  function member(overrides: Record<string, unknown> = {}) {
    return {
      id: 'crew-1',
      first_name: 'Test',
      last_name: 'Captain',
      role: 'captain',
      licence_expires_on: new Date('2030-01-01'),
      fleet_aircraft_type: 'A320',
      languages: [],
      crew_certification: [{ aircraft_type: 'A320', expires_on: new Date('2030-01-01') }],
      ...overrides,
    }
  }

  function judge(who: ReturnType<typeof member>, world: Record<string, unknown> = {}) {
    const service = new FixPublishService(
      {} as DbService,
      {} as AssignCrewService,
      {} as AuditService,
      fakeClock() as unknown as SimulationClock,
      noAuditLog as unknown as AdminConsoleService,
    )
    const candidateFor = (
      service as unknown as {
        candidateFor: (m: unknown, p: unknown, w: unknown) => { allowed: boolean; checks: { ok: boolean; reason?: string }[] }
      }
    ).candidateFor
    const fullWorld = { pairings: [], context: { defaults: limits }, busy: new Map(), assignments: [], removed: new Map(), ...world }
    return candidateFor.call(service, who, captainSeat, fullWorld)
  }

  const reasonOf = (result: ReturnType<typeof judge>) => result.checks.find((check) => !check.ok)?.reason

  it('offers police who speak the destination language first, and keeps the others allowed, whatever aircraft they are on', () => {
    const service = new FixPublishService(
      {} as DbService,
      {} as AssignCrewService,
      {} as AuditService,
      fakeClock() as unknown as SimulationClock,
      noAuditLog as unknown as AdminConsoleService,
    )
    const seoul = { ...leg, international: true, destinationCountry: 'kr', localLanguages: ['ko'] }
    const home = { ...leg, id: 'leg-home', international: true, destinationCountry: 'th', localLanguages: ['th'] }
    const officer = (id: string, languages: string[]) =>
      member({ id, first_name: id, role: 'police', languages, fleet_aircraft_type: 'A333', crew_certification: [] })
    const world = {
      pairings: [],
      context: { defaults: limits, timeZone: 'Asia/Bangkok', airportCountry: new Map([['BKK', 'th']]) },
      busy: new Map(),
      assignments: [],
      removed: new Map(),
      base: 'BKK',
      pool: [officer('Anan', ['th', 'en']), officer('Mina', ['ko', 'en']), officer('Boon', ['th'])],
    }
    const internals = service as unknown as {
      replacementSet: (p: unknown, w: unknown) => { allowedCount: number; instruction: string; candidates: { member: { id: string } }[] }
      seatsToFill: () => number
    }
    internals.seatsToFill = () => 1

    // Both legs of the round trip: the flight home lands in Thailand, whose language every officer at BKK speaks.
    const set = internals.replacementSet({ mode: 'add', role: 'police', scope: [seoul, home], languages: [] }, world)

    expect(set.candidates.map((candidate) => candidate.member.id)).toEqual(['Mina', 'Anan', 'Boon'])
    expect(set.allowedCount).toBe(3)
    expect(set.instruction).toContain('Officers who speak KO are listed first.')

    const homeOnly = internals.replacementSet({ mode: 'add', role: 'police', scope: [home], languages: [] }, world)
    expect(homeOnly.instruction).not.toContain('listed first')
  })

  it('allows a free, rated captain', () => {
    expect(judge(member()).allowed).toBe(true)
  })

  it('refuses someone whose role is not the seat', () => {
    const result = judge(member({ role: 'cabin_crew' }))

    expect(result.allowed).toBe(false)
    expect(reasonOf(result)).toContain('not')
  })

  it('refuses someone already crewed on the flight', () => {
    const result = judge(member(), {
      assignments: [{ id: 'a-1', legId: 'leg-1', crewId: 'crew-1', pairingId: 'p-1', role: 'first_officer' }],
    })

    expect(result.allowed).toBe(false)
    expect(reasonOf(result)).toContain('already crewed')
  })

  it('refuses the person who came off the seat', () => {
    const removed = new Map([['leg-1|captain', { crewId: 'crew-1', name: 'T. Captain', role: 'captain', reason: 'Sick: fever' }]])
    const result = judge(member(), { removed })

    expect(result.allowed).toBe(false)
    expect(reasonOf(result)).toContain('came off this seat')
  })
})

/** Who a swap takes off the roster, and that a swap really takes off that many. */
describe('FixPublishService swap, who comes off', () => {
  const leg = {
    id: 'leg-1',
    pairingId: 'p-1',
    flightNumber: 'TX301',
    serviceDate: '2026-09-17',
    aircraftType: 'A320',
    destinationCountry: 'jp',
    dep: new Date('2026-09-17T01:00:00Z'),
    arr: new Date('2026-09-17T08:00:00Z'),
  }
  const limits = { minRestHours: 10, maxFlightHours28d: 100, reportMinutes: 60, releaseMinutes: 0 }

  const person = (id: string, last: string, role: string, languages: string[]) => ({
    id,
    first_name: 'T',
    last_name: last,
    role,
    languages,
    licence_expires_on: new Date('2030-01-01'),
    fleet_aircraft_type: 'A320',
    crew_certification: [{ aircraft_type: 'A320', expires_on: new Date('2030-01-01') }],
  })
  const row = (id: string, crewId: string, role: string) => ({ id, crewId, pairingId: 'p-1', legId: 'leg-1', role })

  // Four cabin crew, none of whom speak Japanese, and a captain who must never be touched.
  const crew = [
    person('c-zed', 'Zed', 'cabin_crew', ['th']),
    person('c-ann', 'Ann', 'cabin_crew', ['th']),
    person('c-bob', 'Bob', 'cabin_crew', ['th']),
    person('c-cat', 'Cat', 'cabin_crew', ['th']),
    person('c-cap', 'Aaron', 'captain', ['th']),
  ]
  const speaker = person('c-speaker', 'Sato', 'cabin_crew', ['ja', 'th'])
  const assignments = [
    row('a-zed', 'c-zed', 'cabin_crew'),
    row('a-ann', 'c-ann', 'cabin_crew'),
    row('a-bob', 'c-bob', 'cabin_crew'),
    row('a-cat', 'c-cat', 'cabin_crew'),
    row('a-cap', 'c-cap', 'captain'),
  ]
  const world = {
    pairings: [],
    context: { defaults: limits },
    legs: new Map([['leg-1', leg]]),
    pairingById: new Map([['p-1', { code: 'P-1' }]]),
    assignments,
    pool: [speaker],
    crewById: new Map([...crew, speaker].map((member) => [member.id, member])),
    busy: new Map(),
    removed: new Map(),
  }
  const nonSpeakerPlan = { mode: 'replace-non-speaker', role: 'cabin_crew', scope: [leg], languages: ['ja'] }

  type Internals = { leavingRows: (plan: unknown, world: unknown) => { id: string }[] }
  const leaving = (plan: unknown, over: Record<string, unknown> = {}) => {
    const service = new FixPublishService(
      {} as DbService,
      {} as AssignCrewService,
      {} as AuditService,
      fakeClock() as unknown as SimulationClock,
      noAuditLog as unknown as AdminConsoleService,
    )
    return (service as unknown as Internals).leavingRows(plan, { ...world, ...over }).map((item) => item.id)
  }

  it('takes one cabin crew member off, not every one who does not speak the language', () => {
    // Four do not speak it, one comes off: the first by name, so the same swap always lets the same person go.
    expect(leaving(nonSpeakerPlan)).toEqual(['a-ann'])
  })

  it('never takes a pilot off, and keeps people who do speak the language', () => {
    const withSpeaker = [...assignments, row('a-speaker', 'c-speaker', 'cabin_crew')]
    const crewById = new Map([...world.crewById, ['c-speaker', speaker]])

    expect(leaving(nonSpeakerPlan, { assignments: withSpeaker, crewById })).toEqual(['a-ann'])
    expect(leaving(nonSpeakerPlan, { assignments: [row('a-cap', 'c-cap', 'captain')] })).toEqual([])
  })

  it('takes off nobody when everyone already speaks it', () => {
    const allSpeak = new Map(world.crewById)
    for (const member of crew) allSpeak.set(member.id, { ...member, languages: ['ja'] })

    expect(leaving(nonSpeakerPlan, { crewById: allSpeak })).toEqual([])
  })

  it('takes off only the person a swap is replacing, and nobody when it only adds', () => {
    expect(leaving({ mode: 'replace-subject', role: 'cabin_crew', scope: [leg], languages: [], subjectId: 'c-bob' })).toEqual(['a-bob'])
    expect(leaving({ mode: 'add', role: 'cabin_crew', scope: [leg], languages: [] })).toEqual([])
  })

  it('writes one unassignment and one new seat when a NO_LOCAL_CREW swap is made', async () => {
    const { service, tx } = swapSetup(world, nonSpeakerPlan)

    await service.swap('brk-1', 'c-speaker', 'user-1')

    expect(tx.pairing_leg_assignment.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: { in: ['a-ann'] } } }))
    expect(tx.pairing_leg_assignment.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ pairing_leg_id: 'leg-1', crew_id: 'c-speaker', role: 'cabin_crew' })],
    })
  })

  it('on a published roster, emails who came off (read before the unassignment) and who went on (read after the insert)', async () => {
    const notifier = fakeNotifier()
    const { service, tx } = swapSetup(world, nonSpeakerPlan, { runStatus: 'published', notifier })

    await service.swap('brk-1', 'c-speaker', 'user-1')

    expect(notifier.collect).toHaveBeenNthCalledWith(1, tx, 'crew_duty_removed', { id: { in: ['a-ann'] } })
    expect(notifier.collect).toHaveBeenNthCalledWith(2, tx, 'crew_duty_added', { crew_id: 'c-speaker', pairing_leg_id: { in: ['leg-1'] } })
    const [removed, added] = notifier.collect.mock.invocationCallOrder
    expect(removed).toBeLessThan(tx.pairing_leg_assignment.updateMany.mock.invocationCallOrder[0])
    expect(added).toBeGreaterThan(tx.pairing_leg_assignment.createMany.mock.invocationCallOrder[0])
    expect(notifier.send).toHaveBeenCalledTimes(1)
    expect(notifier.send).toHaveBeenCalledWith([
      { type: 'crew_duty_removed', sourceEventId: 'crew_duty_removed:row' },
      { type: 'crew_duty_added', sourceEventId: 'crew_duty_added:row' },
    ])
  })

  it('emails nobody about a swap on a draft roster: its crew hear when it is published', async () => {
    const notifier = fakeNotifier()
    const { service } = swapSetup(world, nonSpeakerPlan, { runStatus: 'draft', notifier })

    await service.swap('brk-1', 'c-speaker', 'user-1')

    expect(notifier.collect).not.toHaveBeenCalled()
    expect(notifier.send).toHaveBeenCalledWith([])
  })

  it('emails nobody when the swap rolls back', async () => {
    const notifier = fakeNotifier()
    const { service, tx } = swapSetup(world, nonSpeakerPlan, { runStatus: 'published', notifier })
    const clash = Object.assign(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }), {
      code: 'P2002',
    })
    tx.pairing_leg_assignment.createMany.mockRejectedValue(clash)

    await expect(service.swap('brk-1', 'c-speaker', 'user-1')).rejects.toBeInstanceOf(ConflictException)
    expect(notifier.send).not.toHaveBeenCalled()
  })

  describe('two operators on one item', () => {
    /** A NO_LEGAL_CREW cabin seat on a leg that needs four cabin crew. */
    const addPlan = { mode: 'add', role: 'cabin_crew', scope: [{ ...leg, cabinCrewRequired: 4 }], languages: [] }
    const withCabin = (count: number) => ({
      ...world,
      pairings: [{ id: 'p-1', limits: { minPoliceInternational: 2 } }],
      assignments: Array.from({ length: count }, (_, index) => row(`a-${index}`, `c-${index}`, 'cabin_crew')),
    })

    it('refuses, and writes nothing, when the other operator closed the item first', async () => {
      const { service, tx } = swapSetup(withCabin(3), addPlan, { resolvedUnderLock: true })

      await expect(service.swap('brk-1', 'c-speaker', 'user-1')).rejects.toThrow('Someone else fixed this item')
      expect(tx.pairing_leg_assignment.createMany).not.toHaveBeenCalled()
    })

    it('refuses, and writes nothing, when the seat was filled while the item was still open', async () => {
      const { service, tx } = swapSetup(withCabin(4), addPlan)

      await expect(service.swap('brk-1', 'c-speaker', 'user-1')).rejects.toThrow('Someone else fixed this item')
      expect(tx.pairing_leg_assignment.createMany).not.toHaveBeenCalled()
    })

    it('turns a unique-index clash on a one-person seat into a 409, not a 500', async () => {
      const { service, tx } = swapSetup(withCabin(3), addPlan)
      const clash = Object.assign(new Prisma.PrismaClientKnownRequestError('unique', { code: 'P2002', clientVersion: 'test' }), {
        code: 'P2002',
      })
      tx.pairing_leg_assignment.createMany.mockRejectedValue(clash)

      await expect(service.swap('brk-1', 'c-speaker', 'user-1')).rejects.toBeInstanceOf(ConflictException)
    })
  })
})

describe('FixPublishService.moveToNextRound', () => {
  const crewedOn = (...pairingIds: string[]) => ({
    pairingById: new Map([
      ['p-1', { id: 'p-1', code: 'P-1' }],
      ['p-2', { id: 'p-2', code: 'P-2' }],
    ]),
    legs: new Map([['leg-1', { flightNumber: 'FX803' }]]),
    assignments: pairingIds.map((pairingId, index) => ({
      id: `a-${index}`,
      crewId: `c-${index}`,
      pairingId,
      legId: 'leg-1',
      role: 'captain',
    })),
  })

  function nextRoundSetup(world: unknown, options: { runStatus?: string; resolved?: boolean } = {}) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ status: options.runStatus ?? 'draft' }]),
      pairing_leg_assignment: { deleteMany: jest.fn().mockResolvedValue({ count: 3 }) },
    }
    const db = { $transaction: jest.fn((write: (client: typeof tx) => Promise<unknown>) => write(tx)) }
    const audit = fakeAudit()
    const service = new FixPublishService(
      db as unknown as DbService,
      {} as AssignCrewService,
      audit as unknown as AuditService,
      fakeClock() as unknown as SimulationClock,
      noAuditLog as unknown as AdminConsoleService,
    )
    const internals = service as unknown as Record<'readBreak' | 'loadWorld', unknown>
    jest.spyOn(internals as { readBreak: () => Promise<unknown> }, 'readBreak').mockResolvedValue({
      id: 'brk-1',
      roster_run_id: 'run-1',
      pairing_id: 'p-1',
      pairing_leg_id: 'leg-1',
      rule: 'NO_LEGAL_CREW',
      role: 'captain',
      crew_id: null,
      detail: 'FX803 has no legal captain.',
      resolved_at: options.resolved ? new Date() : null,
    })
    jest.spyOn(internals as { loadWorld: () => Promise<unknown> }, 'loadWorld').mockResolvedValue(world)
    const check = jest.spyOn(service, 'check').mockResolvedValue({ breaks: [], notCrewed: [{}] } as never)
    return { service, tx, audit, check }
  }

  it('takes everyone off the pairing, logs it, and re-checks so its breaks leave this round', async () => {
    const { service, tx, audit, check } = nextRoundSetup(crewedOn('p-1', 'p-2'))

    const outcome = await service.moveToNextRound('brk-1', 'user-1')

    expect(tx.pairing_leg_assignment.deleteMany).toHaveBeenCalledWith({ where: { pairing_id: 'p-1', unassigned_at: null } })
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'roster_run', summary: expect.stringContaining('P-1 moved to the next round') }),
      tx,
    )
    expect(check).toHaveBeenCalledWith('run-1')
    expect(outcome.closed).toBe(true)
    expect(outcome.banner).toContain('Crew the other 1')
  })

  it('refuses the only pairing with crew on it, and changes nothing', async () => {
    const { service, tx } = nextRoundSetup(crewedOn('p-1'))

    await expect(service.moveToNextRound('brk-1', 'user-1')).rejects.toThrow('only pairing with crew on it')
    expect(tx.pairing_leg_assignment.deleteMany).not.toHaveBeenCalled()
  })

  it('refuses a published roster, and a closed item', async () => {
    const published = nextRoundSetup(crewedOn('p-1', 'p-2'), { runStatus: 'published' })
    await expect(published.service.moveToNextRound('brk-1', 'user-1')).rejects.toBeInstanceOf(ConflictException)
    expect(published.tx.pairing_leg_assignment.deleteMany).not.toHaveBeenCalled()

    const closed = nextRoundSetup(crewedOn('p-1', 'p-2'), { resolved: true })
    await expect(closed.service.moveToNextRound('brk-1', 'user-1')).rejects.toThrow('already closed')
  })

  it('offers the move only on an open item of a draft run whose pairing and another one are crewed', () => {
    type Internals = { otherCrewedPairing: (pairingId: string, world: unknown) => string | null }
    const service = new FixPublishService(
      {} as DbService,
      {} as AssignCrewService,
      {} as AuditService,
      fakeClock() as never,
      noAuditLog as unknown as AdminConsoleService,
    )
    const other = (pairingId: string, world: unknown) => (service as unknown as Internals).otherCrewedPairing(pairingId, world)

    expect(other('p-1', crewedOn('p-1', 'p-2'))).toBe('p-2')
    expect(other('p-1', crewedOn('p-1'))).toBeNull()
    // Nobody is on p-1 already, so there is nothing to move.
    expect(other('p-1', crewedOn('p-2'))).toBeNull()
  })
})

describe('FixPublishService.raiseSickCall', () => {
  const NOW = new Date('2026-11-21T00:00:00Z')

  function sickCallSetup(depAt: Date, options: { runStatus?: string; notifier?: ReturnType<typeof fakeNotifier> } = {}) {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ status: options.runStatus ?? 'draft' }]),
      pairing_leg_assignment: { update: jest.fn() },
    }
    const db = {
      pairing_leg_assignment: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'a-1',
          role: 'cabin_crew',
          crew: { first_name: 'Ann', last_name: 'Lee' },
          pairing_leg: { flight: { flight_number: 'FD210', dep_at: depAt } },
        }),
      },
      $transaction: jest.fn((write: (client: typeof tx) => Promise<unknown>) => write(tx)),
    }
    const service = new FixPublishService(
      db as unknown as DbService,
      {} as AssignCrewService,
      fakeAudit() as unknown as AuditService,
      { now: () => NOW } as unknown as SimulationClock,
      noAuditLog as unknown as AdminConsoleService,
      options.notifier as unknown as CrewNotifier,
    )
    jest.spyOn(service, 'check').mockResolvedValue({} as never)
    return { service, tx }
  }
  const input = { legId: 'leg-1', memberId: 'c-1', reason: 'Sick' }

  it('refuses a leg that departed before the simulation clock’s now, and changes nothing', async () => {
    const { service, tx } = sickCallSetup(new Date('2026-11-02T12:30:00Z'))

    await expect(service.raiseSickCall(RUN, input, 'user-1')).rejects.toThrow('FD210 has already departed')
    expect(tx.pairing_leg_assignment.update).not.toHaveBeenCalled()
  })

  it('takes the person off a leg that has not left yet', async () => {
    const { service, tx } = sickCallSetup(new Date('2026-11-22T12:30:00Z'))

    await service.raiseSickCall(RUN, input, 'user-1')
    expect(tx.pairing_leg_assignment.update).toHaveBeenCalledWith({
      where: { id: 'a-1' },
      data: expect.objectContaining({ reason: 'Sick' }),
    })
  })

  it('on a published roster, emails the person taken off, reading their row before it is unassigned', async () => {
    const notifier = fakeNotifier()
    const { service, tx } = sickCallSetup(new Date('2026-11-22T12:30:00Z'), { runStatus: 'published', notifier })

    await service.raiseSickCall(RUN, input, 'user-1')

    expect(notifier.collect).toHaveBeenCalledWith(tx, 'crew_duty_removed', { id: 'a-1' })
    expect(notifier.collect.mock.invocationCallOrder[0]).toBeLessThan(tx.pairing_leg_assignment.update.mock.invocationCallOrder[0])
    expect(notifier.send).toHaveBeenCalledWith([{ type: 'crew_duty_removed', sourceEventId: 'crew_duty_removed:row' }])
  })

  it('emails nobody about a sick call on a draft roster', async () => {
    const notifier = fakeNotifier()
    const { service } = sickCallSetup(new Date('2026-11-22T12:30:00Z'), { runStatus: 'draft', notifier })

    await service.raiseSickCall(RUN, input, 'user-1')

    expect(notifier.collect).not.toHaveBeenCalled()
  })
})

describe('FixPublishService.seatsToFill', () => {
  const service = new FixPublishService(
    {} as unknown as DbService,
    {} as unknown as AssignCrewService,
    fakeAudit() as unknown as AuditService,
    fakeClock() as unknown as SimulationClock,
    noAuditLog as unknown as AdminConsoleService,
  )
  const seatsToFill = (plan: unknown, world: unknown): number =>
    (service as unknown as { seatsToFill: (plan: unknown, world: unknown) => number }).seatsToFill(plan, world)

  const world = (assigned: { role: string }[]) => ({
    pairings: [{ id: 'p-1', limits: { cabinCrewPerLeg: 4, minPoliceInternational: 2 } }],
    assignments: assigned.map((item) => ({ legId: 'leg-1', role: item.role })),
  })
  const plan = (role: string, languages: string[] = [], cabinCrewRequired = 4) => ({
    mode: 'add',
    role,
    scope: [{ id: 'leg-1', pairingId: 'p-1', cabinCrewRequired }],
    languages,
  })

  it('counts the cabin crew a leg is short, so three can be added in one go', () => {
    expect(seatsToFill(plan('cabin_crew'), world([{ role: 'cabin_crew' }]))).toBe(3)
    expect(seatsToFill(plan('cabin_crew'), world([]))).toBe(4)
  })

  it("goes by the leg's own aircraft, not the biggest one in the pairing", () => {
    expect(seatsToFill(plan('cabin_crew', [], 2), world([]))).toBe(2)
    expect(seatsToFill(plan('cabin_crew', [], 2), world([{ role: 'cabin_crew' }]))).toBe(1)
  })

  it('swaps a speaker in when the leg is full, even if a bigger leg in the pairing needs more', () => {
    const leg = { id: 'leg-1', pairingId: 'p-1', cabinCrewRequired: 2, localLanguages: ['ja'] }
    const planFor = (service as unknown as { planFor: (row: unknown, world: unknown) => { mode: string } }).planFor.bind(service)
    const result = planFor(
      { rule: 'NO_LOCAL_CREW', pairing_leg_id: 'leg-1', pairing_id: 'p-1' },
      {
        ...world([{ role: 'cabin_crew' }, { role: 'cabin_crew' }]),
        legs: new Map([['leg-1', leg]]),
        pairingById: new Map([['p-1', { id: 'p-1', limits: { cabinCrewPerLeg: 4 } }]]),
      },
    )
    expect(result.mode).toBe('replace-non-speaker')
  })

  it('offers no swap for too few police seats, since adding an officer needs one more seat', () => {
    const leg = { id: 'leg-1', pairingId: 'p-1', cabinCrewRequired: 4, flightNumber: 'XX1' }
    const planFor = (
      service as unknown as { planFor: (row: unknown, world: unknown) => { mode: string; blockedNote?: string } }
    ).planFor.bind(service)
    const result = planFor(
      { rule: 'POLICE_NO_SEAT', pairing_leg_id: 'leg-1', pairing_id: 'p-1' },
      {
        ...world([{ role: 'police' }, { role: 'police' }]),
        legs: new Map([['leg-1', leg]]),
        pairingById: new Map([['p-1', { id: 'p-1' }]]),
      },
    )
    expect(result.mode).toBe('none')
    expect(result.blockedNote).toContain('override')
  })

  it('counts the police a leg is short', () => {
    expect(seatsToFill(plan('police'), world([{ role: 'police' }]))).toBe(1)
    expect(seatsToFill(plan('police'), world([]))).toBe(2)
  })

  it('is one seat for a pilot, a local-language speaker, or a swap', () => {
    expect(seatsToFill(plan('captain'), world([]))).toBe(1)
    expect(seatsToFill(plan('cabin_crew', ['th']), world([]))).toBe(1)
    expect(seatsToFill({ ...plan('cabin_crew'), mode: 'replace-subject' }, world([]))).toBe(1)
  })
})

describe('FixPublishService history', () => {
  function setupHistory(runs: unknown[], counts: unknown[], found: unknown = { id: RUN }) {
    const db = {
      roster_run: { findMany: jest.fn().mockResolvedValue(runs), findUnique: jest.fn().mockResolvedValue(found) },
      rule_break: { groupBy: jest.fn().mockResolvedValue(counts) },
    }
    const service = new FixPublishService(
      db as unknown as DbService,
      {} as unknown as AssignCrewService,
      fakeAudit() as unknown as AuditService,
      fakeClock() as unknown as SimulationClock,
      noAuditLog as unknown as AdminConsoleService,
    )
    return { service, db }
  }

  it('lists published runs with their legs and how each break was closed', async () => {
    const { service, db } = setupHistory(
      [
        {
          id: RUN,
          base_airport: 'BKK',
          date_from: new Date('2026-09-15'),
          date_to: new Date('2026-09-19'),
          published_at: new Date('2026-09-14T02:00:00Z'),
          roster_run_pairing: [{ pairing: { _count: { pairing_leg: 2 } } }, { pairing: { _count: { pairing_leg: 2 } } }],
        },
      ],
      [
        { roster_run_id: RUN, resolution: 'fixed', _count: { _all: 2 } },
        { roster_run_id: RUN, resolution: 'overridden', _count: { _all: 1 } },
      ],
    )

    const [row] = await service.listPublished()

    expect(db.roster_run.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'published' } }))
    expect(row).toEqual({
      id: RUN,
      base: 'BKK',
      dateFrom: '2026-09-15',
      dateTo: '2026-09-19',
      publishedAt: '2026-09-14T02:00:00.000Z',
      pairings: 2,
      legs: 4,
      fixed: 2,
      overridden: 1,
      open: 0,
    })
  })

  it('asks for no break counts when nothing is published', async () => {
    const { service, db } = setupHistory([], [])

    expect(await service.listPublished()).toEqual([])
    expect(db.rule_break.groupBy).not.toHaveBeenCalled()
  })

  it('refuses a run id that does not exist', async () => {
    const { service } = setupHistory([], [], null)

    await expect(service.getRun(RUN)).rejects.toThrow('not found')
  })
})

describe('inFlightOrder', () => {
  const at = (hhmm: string) => ({ dep: new Date(`2026-11-20T${hhmm}:00Z`) })
  const legs = new Map([
    ['early', at('01:00')],
    ['late', at('09:00')],
  ])
  const pairings = new Map([
    ['p9', { code: 'P-9' }],
    ['p10', { code: 'P-10' }],
  ])
  const row = (id: string, leg: string, pairing: string) => ({ id, pairing_leg_id: leg, pairing_id: pairing })

  it('lists breaks by departure, then pairing code in number order, keeping ties as found', () => {
    const rows = [row('a', 'late', 'p9'), row('b', 'early', 'p10'), row('c', 'early', 'p9'), row('d', 'early', 'p10')]
    expect(inFlightOrder(rows, legs, pairings).map((item) => item.id)).toEqual(['c', 'b', 'd', 'a'])
  })

  it('puts a break whose leg is gone last', () => {
    const rows = [row('gone', 'missing', 'p9'), row('a', 'late', 'p9')]
    expect(inFlightOrder(rows, legs, pairings).map((item) => item.id)).toEqual(['a', 'gone'])
  })
})

describe('FixPublishService.flightChanges', () => {
  const paired = new Date('2026-11-24T10:00:00Z')
  const event = (over: object) => ({
    flight_id: 'flight-1',
    type: 'delayed',
    delay_minutes: 30,
    old_dep_at: null,
    new_dep_at: null,
    new_destination: null,
    old_aircraft_id: null,
    new_aircraft_id: null,
    disruption_reason_code: 'WX',
    occurred_at: new Date('2026-11-24T12:00:00Z'),
    ...over,
  })
  const world = (inScope = true) => ({
    scope: new Set(inScope ? ['p-1'] : []),
    legs: new Map([
      [
        'leg-1',
        { id: 'leg-1', pairingId: 'p-1', pairingCode: 'P-1', flightId: 'flight-1', flightNumber: 'XX302', serviceDate: '2026-11-27' },
      ],
    ]),
  })
  function setup(events: object[]) {
    const db = {
      pairing_leg: { findMany: jest.fn().mockResolvedValue([{ id: 'leg-1', created_at: paired }]) },
      flight_event: { findMany: jest.fn().mockResolvedValue(events) },
      aircraft: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'ac-1', tail_number: 'HS-DM4' },
          { id: 'ac-2', tail_number: 'HS-O01' },
        ]),
      },
    }
    const service = new FixPublishService(
      db as unknown as DbService,
      {} as AssignCrewService,
      fakeAudit() as unknown as AuditService,
      fakeClock() as unknown as SimulationClock,
      noAuditLog as unknown as AdminConsoleService,
    )
    const run = (w: unknown) =>
      (service as unknown as { flightChanges: (w: unknown) => Promise<Record<string, unknown>[]> }).flightChanges(w)
    return { db, run }
  }

  it('lists a delay made after the flight was paired, tied to the leg a break would name', async () => {
    const { run } = setup([event({})])

    const changes = await run(world())

    expect(changes).toEqual([
      expect.objectContaining({
        legId: 'leg-1',
        pairingCode: 'P-1',
        flightNumber: 'XX302',
        serviceDate: '2026-11-27',
        type: 'delayed',
        delayMinutes: 30,
        reasonCode: 'WX',
      }),
    ])
  })

  it('leaves out a change from before the pairing, because the flight times already include it', async () => {
    const { run } = setup([event({ occurred_at: new Date('2026-11-24T09:00:00Z') })])

    expect(await run(world())).toEqual([])
  })

  it('names the tail numbers of an aircraft change', async () => {
    const { run } = setup([event({ type: 'aircraft_changed', delay_minutes: null, old_aircraft_id: 'ac-1', new_aircraft_id: 'ac-2' })])

    expect(await run(world())).toEqual([
      expect.objectContaining({ type: 'aircraft_changed', fromAircraft: 'HS-DM4', toAircraft: 'HS-O01' }),
    ])
  })

  it('reads nothing when no pairing is in play', async () => {
    const { run, db } = setup([event({})])

    expect(await run(world(false))).toEqual([])
    expect(db.flight_event.findMany).not.toHaveBeenCalled()
  })
})

describe('FixPublishService empty seats are per pairing', () => {
  // A day trip: out at 01:00, back at 10:00 UTC. One crew flies both legs.
  const out = {
    id: 'leg-out',
    pairingId: 'p-1',
    flightNumber: 'XX748',
    serviceDate: '2027-01-08',
    aircraftType: 'A320',
    cabinCrewRequired: 1,
    dep: new Date('2027-01-08T01:35:00Z'),
    arr: new Date('2027-01-08T03:25:00Z'),
  }
  const back = {
    ...out,
    id: 'leg-back',
    flightNumber: 'XX758',
    dep: new Date('2027-01-08T11:25:00Z'),
    arr: new Date('2027-01-08T12:45:00Z'),
  }
  const limits = { minRestHours: 10, maxFlightHours28d: 100, reportMinutes: 60, releaseMinutes: 0, minPoliceInternational: 2 }
  const pairing = { id: 'p-1', code: 'P-186', legs: [out, back], limits }
  const seat = (role: string, legId = 'leg-out') => ({
    id: `brk-${role}-${legId}`,
    roster_run_id: 'run-1',
    pairing_id: 'p-1',
    pairing_leg_id: legId,
    rule: 'NO_LEGAL_CREW',
    role,
    crew_id: null,
    detail: 'x',
    resolved_at: null as Date | null,
    resolution: null as string | null,
  })
  const captain = {
    id: 'cap-new',
    first_name: 'Adsd',
    last_name: 'Sfe',
    role: 'captain',
    licence_expires_on: new Date('2029-01-01'),
    fleet_aircraft_type: 'A320',
    languages: [],
    crew_certification: [{ aircraft_type: 'A320', expires_on: new Date('2028-12-31') }],
  }
  const onOut = { id: 'a-1', crewId: 'cap-new', pairingId: 'p-1', legId: 'leg-out', role: 'captain' }
  const world = (assignments: object[] = [], busy = new Map()) => ({
    base: 'BKK',
    pairings: [pairing],
    pairingById: new Map([['p-1', pairing]]),
    legs: new Map([
      ['leg-out', out],
      ['leg-back', back],
    ]),
    context: { defaults: limits, timeZone: 'Asia/Bangkok' },
    assignments,
    pool: [captain],
    crewById: new Map([['cap-new', captain]]),
    busy,
    removed: new Map(),
  })
  type Internals = {
    planFor: (row: unknown, world: unknown) => { mode: string; scope: { id: string }[] }
    candidateFor: (member: unknown, plan: unknown, world: unknown) => { allowed: boolean; checks: { label: string; ok: boolean }[] }
  }
  const internals = () =>
    new FixPublishService(
      {} as DbService,
      {} as AssignCrewService,
      {} as AuditService,
      fakeClock() as never,
      noAuditLog as unknown as AdminConsoleService,
    ) as unknown as Internals

  it('fills a seat on every leg of the pairing that is short of it, not on one flight', () => {
    expect(
      internals()
        .planFor(seat('captain'), world())
        .scope.map((leg) => leg.id),
    ).toEqual(['leg-out', 'leg-back'])
    // The outbound already has a captain: only the return is left.
    expect(
      internals()
        .planFor(seat('captain'), world([onOut]))
        .scope.map((leg) => leg.id),
    ).toEqual(['leg-back'])
  })

  it('does not count the wait between legs of the same pairing as rest, or as a clash', () => {
    const service = internals()
    const busyOnOut = new Map([
      [
        'cap-new',
        [
          {
            legId: 'leg-out',
            pairingId: 'p-1',
            pairingCode: 'P-186',
            flightNumber: 'XX748',
            dep: out.dep,
            arr: out.arr,
            blockDep: out.dep,
            blockArr: out.arr,
          },
        ],
      ],
    ])
    const plan = service.planFor(seat('captain', 'leg-back'), world([onOut], busyOnOut))
    const result = service.candidateFor(captain, plan, world([onOut], busyOnOut))

    expect(result.allowed).toBe(true)
    expect(result.checks.map((check) => check.label)).toEqual(expect.arrayContaining(['Rest clear', 'No overlap']))
  })

  it('still counts another pairing eight hours before as too little rest', () => {
    const service = internals()
    const earlier = {
      legId: 'other-leg',
      pairingId: 'p-9',
      pairingCode: 'P-9',
      flightNumber: 'XX700',
      dep: new Date('2027-01-07T15:00:00Z'),
      arr: new Date('2027-01-07T16:35:00Z'),
      blockDep: new Date('2027-01-07T15:00:00Z'),
      blockArr: new Date('2027-01-07T16:35:00Z'),
    }
    const busy = new Map([['cap-new', [earlier]]])
    const plan = service.planFor(seat('captain'), world([], busy))
    expect(service.candidateFor(captain, plan, world([], busy)).allowed).toBe(false)
  })

  it('shows the legs of one empty seat as one item, and keeps everything else apart', () => {
    const closedAt = new Date('2027-01-01T00:00:00Z')
    const groups = groupSeatBreaks([
      seat('captain', 'leg-out'),
      seat('first_officer', 'leg-out'),
      seat('captain', 'leg-back'),
      seat('first_officer', 'leg-back'),
      { ...seat('cabin_crew', 'leg-out'), resolved_at: closedAt, resolution: 'fixed' },
      { ...seat('cabin_crew', 'leg-back'), resolved_at: closedAt, resolution: 'fixed' },
      { ...seat('captain', 'leg-back'), id: 'brk-overlap', rule: 'OVERLAP', role: null },
    ])
    expect(groups.map((group) => group.map((row) => row.id))).toEqual([
      ['brk-captain-leg-out', 'brk-captain-leg-back'],
      ['brk-first_officer-leg-out', 'brk-first_officer-leg-back'],
      ['brk-cabin_crew-leg-out', 'brk-cabin_crew-leg-back'],
      ['brk-overlap'],
    ])
  })

  it('sends a later pick on a grouped seat to a leg of it that is still short, once the first leg is full', async () => {
    const plan = { mode: 'add', role: 'captain', scope: [back], languages: [] }
    const closedAt = new Date('2027-01-01T00:00:00Z')
    const { service, tx, audit } = swapSetup(world(), plan, {
      named: { ...seat('captain', 'leg-out'), resolved_at: closedAt, resolution: 'fixed' },
      openSibling: seat('captain', 'leg-back'),
    })

    const outcome = await service.swap('brk-captain-leg-out', 'cap-new', 'user-1')

    expect(tx.pairing_leg_assignment.createMany).toHaveBeenCalledWith({
      data: [expect.objectContaining({ pairing_leg_id: 'leg-back', crew_id: 'cap-new', role: 'captain' })],
    })
    expect(audit.write).toHaveBeenCalledWith(expect.objectContaining({ entityId: 'brk-captain-leg-back' }), tx)
    // The sibling is still open in the stub, so the item is not reported closed and the next pick can follow.
    expect(outcome.closed).toBe(false)
  })

  it('still refuses a grouped seat once every leg of it is closed', async () => {
    const plan = { mode: 'add', role: 'captain', scope: [back], languages: [] }
    const { service, tx } = swapSetup(world(), plan, {
      named: { ...seat('captain', 'leg-out'), resolved_at: new Date('2027-01-01T00:00:00Z'), resolution: 'fixed' },
    })

    await expect(service.swap('brk-captain-leg-out', 'cap-new', 'user-1')).rejects.toThrow('already closed')
    expect(tx.pairing_leg_assignment.createMany).not.toHaveBeenCalled()
  })

  it('puts the person on every short leg in one swap', async () => {
    const plan = { mode: 'add', role: 'captain', scope: [out, back], languages: [] }
    const { service, tx } = swapSetup(world(), plan)

    await service.swap('brk-1', 'cap-new', 'user-1')

    expect(tx.pairing_leg_assignment.createMany).toHaveBeenCalledWith({
      data: [
        expect.objectContaining({ pairing_leg_id: 'leg-out', crew_id: 'cap-new', role: 'captain' }),
        expect.objectContaining({ pairing_leg_id: 'leg-back', crew_id: 'cap-new', role: 'captain' }),
      ],
    })
  })
})
