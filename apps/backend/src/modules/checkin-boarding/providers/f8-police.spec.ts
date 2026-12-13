import type { FlightCrewService } from '@backend/modules/crew-rostering/flight-crew/flight-crew.service'
import { F8Police } from './f8-police'

jest.mock('@backend/modules/crew-rostering/flight-crew/flight-crew.service', () => ({ FlightCrewService: class {} }))

describe('F8Police', () => {
  it("names each officer of feature 8's roster with their crew id", async () => {
    const policeOnFlight = jest
      .fn()
      .mockResolvedValue([{ crewId: 'crew-1', firstName: 'Arthit', lastName: 'Pongsa', employeeNumber: 'POL-001', languages: ['th'] }])
    const police = new F8Police({ policeOnFlight } as unknown as FlightCrewService)

    await expect(police.rosteredOfficers('flight-1')).resolves.toEqual([{ crewId: 'crew-1', name: 'Arthit Pongsa' }])
    expect(policeOnFlight).toHaveBeenCalledWith('flight-1')
  })

  it('keeps the fixture answer for police passengers', async () => {
    const police = new F8Police({ policeOnFlight: jest.fn() } as unknown as FlightCrewService)

    await expect(police.policePassengerIds('flight-with-no-fixture-booking')).resolves.toEqual([])
  })
})
