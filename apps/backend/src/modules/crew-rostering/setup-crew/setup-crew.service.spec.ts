import type { DbService } from '@backend/db/db.service'
import { SetupCrewService } from './setup-crew.service'
import type { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import type { SimulationClock } from '@backend/modules/admin-console/simulation-clock'

// The service only needs these two for types and the unique-violation check; the real modules are ESM.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/db/generated/prisma/client', () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }))

/** The audit writer and the simulation clock, as the services only call them. */
const fakeAudit = () => ({
  resolveActor: jest.fn().mockResolvedValue({ type: 'staff', id: 'user-1', role: 'ops' }),
  write: jest.fn().mockResolvedValue({ id: 'a', seq: '1' }),
})
const fakeClock = () => ({ now: () => new Date() })

function member(id: string, role = 'captain') {
  return {
    id,
    first_name: `First${id}`,
    last_name: `Last${id}`,
    employee_number: `EMP-${id}`,
    role,
    base_airport: 'BKK',
    airport: { country: 'th' },
    fleet_aircraft_type: 'A320',
    languages: ['th'],
    date_of_birth: null,
    email: null,
    phone: null,
    licence_number: `LIC-${id}`,
    licence_expires_on: new Date('2030-01-01'),
    crew_certification: [],
  }
}

/** A leg someone is assigned to: 08:00 to 09:30 Bangkok time, landing in Tokyo (UTC+9) at 17:00 local. */
function assignment(crewId: string, legId: string, depUtc = '2026-09-17T01:00:00Z', arrUtc = '2026-09-17T08:00:00Z') {
  return {
    crew_id: crewId,
    pairing_leg_id: legId,
    pairing_leg: {
      pairing: { code: 'P-1', roster_run_pairing: { roster_run: { status: 'published' } } },
      flight: {
        flight_number: 'TX301',
        service_date: new Date('2026-09-17'),
        dep_at: new Date(depUtc),
        arr_at: new Date(arrUtc),
        route: {
          origin: 'BKK',
          destination: 'XTK',
          airport_route_originToairport: { timezone: 'Asia/Bangkok' },
          airport_route_destinationToairport: { timezone: 'Asia/Tokyo' },
        },
      },
    },
  }
}

/** Just enough of `DbService` for `listCrew`. The two assignment reads are told apart by whether the window has an upper bound. */
function setup(crew: ReturnType<typeof member>[], assignments: ReturnType<typeof assignment>[]) {
  const reads: { where: { pairing_leg: { flight: { dep_at: { gte: Date; lte?: Date } } } } }[] = []
  const db = {
    crew: { findMany: jest.fn().mockResolvedValue(crew) },
    crew_setting: { findUnique: jest.fn().mockResolvedValue({ value: '100' }) },
    pairing_leg_assignment: {
      findMany: jest.fn((args: (typeof reads)[number]) => {
        reads.push(args)
        return Promise.resolve(assignments)
      }),
    },
  }
  return {
    db,
    reads,
    service: new SetupCrewService(
      db as unknown as DbService,
      fakeAudit() as unknown as AuditService,
      fakeClock() as unknown as SimulationClock,
    ),
  }
}

describe('SetupCrewService.listCrew', () => {
  it('reads hours and duties once for everyone, however many crew there are', async () => {
    const people = ['a', 'b', 'c', 'd', 'e'].map((id) => member(id))
    const { service, db } = setup(people, [assignment('a', 'leg-1')])

    const result = await service.listCrew({})

    expect(result.crew).toHaveLength(5)
    expect(db.crew.findMany).toHaveBeenCalledTimes(1)
    // One read for hours flown and one for upcoming duties, not two per person.
    expect(db.pairing_leg_assignment.findMany).toHaveBeenCalledTimes(2)
  })

  it('only counts flights that have already left in the window, not duties still to come', async () => {
    const { service, reads } = setup([member('a')], [])

    await service.listCrew({})

    const bounded = reads.filter((read) => read.where.pairing_leg.flight.dep_at.lte !== undefined)
    const upcoming = reads.filter((read) => read.where.pairing_leg.flight.dep_at.lte === undefined)
    expect(bounded).toHaveLength(1)
    expect(upcoming).toHaveLength(1)
    const { gte, lte } = bounded[0].where.pairing_leg.flight.dep_at
    expect(lte!.getTime() - gte.getTime()).toBe(28 * 86_400_000)
  })

  it('gives each person their own hours and duties', async () => {
    // 09:00 to 11:30 UTC is 2.5 h, and 01:00 to 08:00 UTC is 7 h.
    const { service } = setup(
      [member('a'), member('b')],
      [assignment('a', 'leg-1'), assignment('a', 'leg-2', '2026-09-18T09:00:00Z', '2026-09-18T11:30:00Z'), assignment('b', 'leg-3')],
    )

    const { crew } = await service.listCrew({})
    const byId = new Map(crew.map((row) => [row.id, row]))

    expect(byId.get('a')?.hours28d).toBe(9.5)
    expect(byId.get('a')?.upcomingDuties.map((duty) => duty.id)).toEqual(['leg-1', 'leg-2'])
    expect(byId.get('b')?.hours28d).toBe(7)
    expect(byId.get('b')?.upcomingDuties).toHaveLength(1)
  })

  it('prints each duty time on the clock of the airport it happens at', async () => {
    const { service } = setup([member('a')], [assignment('a', 'leg-1')])

    const { crew } = await service.listCrew({})

    expect(crew[0].upcomingDuties[0]).toMatchObject({ origin: 'BKK', departureLocal: '08:00', destination: 'XTK', arrivalLocal: '17:00' })
  })

  it('reads the live (delayed) times, the ones Assign crew checks, not the original schedule', async () => {
    // Scheduled 01:00 UTC; Feature 2 delayed it four hours, to 05:00 UTC (12:00 Bangkok), landing 12:00 UTC (21:00 Tokyo).
    const delayed = assignment('a', 'leg-1', '2026-09-17T05:00:00Z', '2026-09-17T12:00:00Z')
    const flight = { ...delayed.pairing_leg.flight, scheduled_dep_at: new Date('2026-09-17T01:00:00Z') }
    const { service, reads } = setup([member('a')], [{ ...delayed, pairing_leg: { ...delayed.pairing_leg, flight } }])

    const { crew } = await service.listCrew({})

    expect(reads.every((read) => 'dep_at' in read.where.pairing_leg.flight)).toBe(true)
    expect(crew[0].upcomingDuties[0]).toMatchObject({ departureLocal: '12:00', arrivalLocal: '21:00' })
    expect(crew[0].hours28d).toBe(7)
  })

  it('answers with no duties and 0 hours for someone with none', async () => {
    const { service } = setup([member('a')], [])

    const { crew } = await service.listCrew({})

    expect(crew[0]).toMatchObject({ hours28d: 0, upcomingDuties: [] })
  })
})

describe('SetupCrewService.createCrew', () => {
  const input = {
    firstName: 'Ann',
    lastName: 'Pilot',
    employeeNo: 'EMP-9',
    role: 'first_officer' as const,
    base: 'BKK',
    fleet: 'A320',
    languages: ['en'],
    licenceNumber: 'L-9',
    licenceExpiresOn: '2029-01-01',
    dateOfBirth: null,
    email: null,
    phone: null,
  }

  function createSetup() {
    const tx = {
      crew: { create: jest.fn().mockResolvedValue({ ...member('9', 'first_officer'), crew_certification: [] }) },
      crew_certification: {
        create: jest.fn((args: { data: { name: string; aircraft_type: string; expires_on: Date } }) =>
          Promise.resolve({ id: 'cert-1', name: args.data.name, aircraft_type: args.data.aircraft_type, expires_on: args.data.expires_on }),
        ),
      },
    }
    const db = { $transaction: jest.fn((write: (client: typeof tx) => Promise<unknown>) => write(tx)) }
    const audit = fakeAudit()
    const service = new SetupCrewService(
      db as unknown as DbService,
      audit as unknown as AuditService,
      fakeClock() as unknown as SimulationClock,
    )
    const internals = service as unknown as Record<string, unknown>
    for (const name of ['assertEmployeeNoFree', 'assertLicenceNumberFree', 'assertBaseActive']) {
      jest.spyOn(internals as Record<string, () => Promise<void>>, name).mockResolvedValue(undefined)
    }
    jest.spyOn(internals as { resolveFleet: () => Promise<string> }, 'resolveFleet').mockResolvedValue('A320')
    const memberRows = jest
      .spyOn(internals as { memberRows: (rows: unknown[]) => Promise<unknown[]> }, 'memberRows')
      .mockImplementation((rows) => Promise.resolve(rows))
    return { service, tx, audit, memberRows }
  }

  it('adds a type rating for the fleet with a new pilot, in the same write, and logs both', async () => {
    const { service, tx, audit, memberRows } = createSetup()

    await service.createCrew({ ...input, typeRatingExpiresOn: '2028-12-31' }, 'user-1')

    expect(tx.crew_certification.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { crew_id: '9', name: 'Type rating', aircraft_type: 'A320', expires_on: new Date('2028-12-31') },
      }),
    )
    expect(audit.write).toHaveBeenCalledTimes(2)
    // The profile the page gets back already carries the rating.
    expect(memberRows.mock.calls[0][0]).toEqual([
      expect.objectContaining({ crew_certification: [expect.objectContaining({ id: 'cert-1' })] }),
    ])
  })

  it('adds no rating without a date, or for crew who are not pilots', async () => {
    const withoutDate = createSetup()
    await withoutDate.service.createCrew(input, 'user-1')
    expect(withoutDate.tx.crew_certification.create).not.toHaveBeenCalled()

    const cabin = createSetup()
    await cabin.service.createCrew({ ...input, role: 'cabin_crew', typeRatingExpiresOn: '2028-12-31' }, 'user-1')
    expect(cabin.tx.crew_certification.create).not.toHaveBeenCalled()
  })
})
