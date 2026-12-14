import { Module } from '@nestjs/common'
import { AssignCrewModule } from '@backend/modules/crew-rostering/assign-crew/assign-crew.module'
import { BuildPairingModule } from '@backend/modules/crew-rostering/build-pairing/build-pairing.module'
import { CrewNotifyModule } from '@backend/modules/crew-rostering/crew-notify/crew-notify.module'
import { FlightSchedulingModule } from '@backend/modules/flight-scheduling/flight-scheduling.module'
import { FlightChangeListener } from './flight-change.listener'

/**
 * Feature 8 · Feature 2. The listener hears Feature 2's flight events (through its exported `FlightEventBus`) and re-checks the
 * roster the flight is on; a cancelled flight first comes off its pairing. The crew of a published roster are emailed about a
 * delay, reschedule or diversion (CrewNotifyModule). The link starts from this side, so Feature 2 imports
 * nothing of Feature 8.
 */
@Module({
  imports: [FlightSchedulingModule, AssignCrewModule, BuildPairingModule, CrewNotifyModule],
  providers: [FlightChangeListener],
})
export class FlightChangesModule {}
