import { Module } from '@nestjs/common'
import { FlightCrewService } from './flight-crew.service'

/**
 * Feature 8 — who is rostered on a flight, for other features (Feature 6 reads the police on a flight).
 *
 * Imports nothing on purpose: `DbModule` is `@Global()`, and keeping Feature 2, 3 and 15 modules out means a feature that
 * imports this one never pulls in a module that could import it back. No controller, so it is not registered in `AppModule`;
 * the importing feature brings it in.
 */
@Module({
  providers: [FlightCrewService],
  exports: [FlightCrewService],
})
export class FlightCrewModule {}
