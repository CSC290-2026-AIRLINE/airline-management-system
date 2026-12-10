import { Module } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { BookingPnrModule } from '@backend/modules/booking-pnr/booking-pnr.module'
import { AssignCrewController } from './assign-crew.controller'
import { AssignCrewService } from './assign-crew.service'
import { Feature3PoliceSeats, POLICE_SEATS } from './police-seats'

/**
 * Feature 8 · Step 3 — assign crew.
 *
 * Owns `pairing_leg_assignment` and the `rule_break` rows this step raises. It reads
 * the pairings Build pairings committed through `roster_run_pairing` rather than by
 * importing that step's service, so the two stay independently replaceable — the same
 * reason this module does not import `setup-crew` for the crew list. `DbModule` is
 * `@Global()`, so no import is needed for `DbService`. It imports Feature 15's `AuditModule` for the one simulation
 * clock, which stamps `assigned_at` and `resolved_at`, and for `AuditService`, which records each auto-assign run.
 *
 * Routes are authenticated by default via the global `JwtAuthGuard`; none is `@Public()`.
 */
@Module({
  // BookingPnrModule is Feature 3's: its seat map tells whether a front aisle seat is free for each police officer.
  imports: [AuditModule, BookingPnrModule],
  controllers: [AssignCrewController],
  providers: [AssignCrewService, { provide: POLICE_SEATS, useClass: Feature3PoliceSeats }],
  exports: [AssignCrewService],
})
export class AssignCrewModule {}
