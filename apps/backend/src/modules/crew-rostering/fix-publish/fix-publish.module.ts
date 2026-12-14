import { Module, type OnModuleInit } from '@nestjs/common'
import { AdminConsoleModule } from '@backend/modules/admin-console/admin-console.module'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'
import { AssignCrewModule } from '@backend/modules/crew-rostering/assign-crew/assign-crew.module'
import { BuildPairingModule } from '@backend/modules/crew-rostering/build-pairing/build-pairing.module'
import { CrewNotifyModule } from '@backend/modules/crew-rostering/crew-notify/crew-notify.module'
import { F08_SCREENS } from '@backend/modules/crew-rostering/crew-rostering.screens'
import { FixPublishController } from './fix-publish.controller'
import { FixPublishService } from './fix-publish.service'

/**
 * Feature 8 · Step 4 — fix and publish.
 *
 * Owns closing `rule_break` rows, the swaps and sick calls that change who is on a
 * roster, and flipping a `roster_run` to published; it is the only step that writes
 * `audit_log`, through Feature 15's `AuditService` (from `AdminConsoleModule`). That import
 * also registers Feature 8's screens at startup. It imports `AssignCrewModule` for one reason: the rules live in
 * `AssignCrewService.check`, and a second copy here would let the two steps disagree
 * about whether a swap fixed anything. `DbModule` is `@Global()`, so no import is needed
 * for `DbService`.
 *
 * Routes are authenticated by default via the global `JwtAuthGuard`; none is `@Public()`.
 */
@Module({
  // BuildPairingModule: a flight Feature 2 cancelled comes off its pairing before the check (see the controller's `check`).
  // CrewNotifyModule: crew of a published roster are emailed about it and its later changes, through Feature 13.
  imports: [AssignCrewModule, BuildPairingModule, AdminConsoleModule, AuditModule, CrewNotifyModule],
  controllers: [FixPublishController],
  providers: [FixPublishService],
  exports: [FixPublishService],
})
export class FixPublishModule implements OnModuleInit {
  constructor(private readonly adminConsole: AdminConsoleService) {}

  async onModuleInit(): Promise<void> {
    // Idempotent upsert on `code`, so the crew screens appear in Role access without a manual insert.
    await this.adminConsole.registerSelfScreens(F08_SCREENS)
  }
}
