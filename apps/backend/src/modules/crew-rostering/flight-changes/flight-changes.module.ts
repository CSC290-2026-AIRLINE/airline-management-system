import { Module } from '@nestjs/common'
import { AssignCrewModule } from '@backend/modules/crew-rostering/assign-crew/assign-crew.module'
import { FlightSchedulingModule } from '@backend/modules/flight-scheduling/flight-scheduling.module'
import { FlightChangeListener } from './flight-change.listener'

/**
 * Feature 8 · Feature 2. The listener hears Feature 2's flight events (through its exported `FlightEventBus`) and re-checks the
 * roster the flight is on. The link starts from this side, so Feature 2 imports nothing of Feature 8.
 */
@Module({
  imports: [FlightSchedulingModule, AssignCrewModule],
  providers: [FlightChangeListener],
})
export class FlightChangesModule {}
