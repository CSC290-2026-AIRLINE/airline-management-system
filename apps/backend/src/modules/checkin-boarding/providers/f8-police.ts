import { Injectable } from '@nestjs/common'
// Value import on purpose: `import type` is erased and Nest would see `Function` instead of the class to inject.
import { FlightCrewService } from '@backend/modules/crew-rostering/flight-crew/flight-crew.service'
import { FixturePolice } from './fixture-providers'
import type { PoliceProvider, RosteredOfficer } from './providers'

/**
 * The air marshals of feature 8's published roster, read through its `FlightCrewService`.
 *
 * Feature 8's officers are crew with no passenger record, so `policePassengerIds` keeps the fixture's answer (the
 * prototype marshal recognised by passport); the rostered officers come from `rosteredOfficers` and are listed apart.
 */
@Injectable()
export class F8Police extends FixturePolice implements PoliceProvider {
  constructor(private readonly flightCrew: FlightCrewService) {
    super()
  }

  async rosteredOfficers(flightId: string): Promise<RosteredOfficer[]> {
    const officers = await this.flightCrew.policeOnFlight(flightId)
    return officers.map((officer) => ({ crewId: officer.crewId, name: `${officer.firstName} ${officer.lastName}` }))
  }
}
