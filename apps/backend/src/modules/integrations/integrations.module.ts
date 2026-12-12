import { Module, type OnModuleInit } from '@nestjs/common'
import { AdminConsoleModule } from '@backend/modules/admin-console/admin-console.module'
import { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'
import { IntegrationsController } from './integrations.controller'
import { IntegrationsService } from './integrations.service'
import { F16_SCREENS } from './integrations.screens'
import { ApiKeyGuard } from './guards/api-key.guard'
import { RateLimitGuard } from './guards/rate-limit.guard'

/**
 * Key-protected, read-only lookups for outside devices (Feature 16's robot). It also registers Feature 16's staff screen
 * with the admin console. `AdminConsoleModule` re-exports `AuditModule`, which supplies the one shared `SimulationClock`.
 */
@Module({
  imports: [AdminConsoleModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, ApiKeyGuard, RateLimitGuard],
})
export class IntegrationsModule implements OnModuleInit {
  constructor(private readonly adminConsole: AdminConsoleService) {}

  async onModuleInit(): Promise<void> {
    // Idempotent upsert on `code`, so the reports screen appears in Role access without a manual insert.
    await this.adminConsole.registerSelfScreens(F16_SCREENS)
  }
}
