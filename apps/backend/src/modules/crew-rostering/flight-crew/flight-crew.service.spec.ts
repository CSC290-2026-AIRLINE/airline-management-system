import type { DbService } from '@backend/db/db.service'
import { FlightCrewService } from './flight-crew.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const FLIGHT_ID = '00000000-0000-0000-0000-f00000000004'

function serviceWith(rows: unknown[]) {
  const findMany = jest.fn().mockResolvedValue(rows)
  const service = new FlightCrewService({ pairing_leg_assignment: { findMany } } as unknown as DbService)
  return { service, findMany }
}

describe('FlightCrewService.policeOnFlight', () => {
  it('asks only for police still on the flight, on a published roster, whose crew profile is not deleted', async () => {
    const { service, findMany } = serviceWith([])

    await service.policeOnFlight(FLIGHT_ID)

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          role: 'police',
          unassigned_at: null,
          crew: { deleted_at: null },
          pairing_leg: { flight_id: FLIGHT_ID },
          roster_run_pairing: { roster_run: { status: 'published' } },
        },
      }),
    )
  })

  it('returns each officer with crew id, full name, employee number and languages', async () => {
    const { service } = serviceWith([
      { crew: { id: 'crew-1', first_name: 'Arthit', last_name: 'Pongsa', employee_number: 'POL-001', languages: ['th', 'en'] } },
      { crew: { id: 'crew-2', first_name: 'Wong', last_name: 'Wong', employee_number: 'POL-011', languages: ['ko'] } },
    ])

    await expect(service.policeOnFlight(FLIGHT_ID)).resolves.toEqual([
      { crewId: 'crew-1', firstName: 'Arthit', lastName: 'Pongsa', employeeNumber: 'POL-001', languages: ['th', 'en'] },
      { crewId: 'crew-2', firstName: 'Wong', lastName: 'Wong', employeeNumber: 'POL-011', languages: ['ko'] },
    ])
  })

  it('answers an empty list for an id that is not a UUID, without asking the database', async () => {
    const { service, findMany } = serviceWith([])

    await expect(service.policeOnFlight('FY204')).resolves.toEqual([])
    expect(findMany).not.toHaveBeenCalled()
  })
})
