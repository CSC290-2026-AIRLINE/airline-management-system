import { Module, type OnModuleInit } from '@nestjs/common'
import { AdminConsoleModule } from '@backend/modules/admin-console/admin-console.module'
import { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'
import { RobotReportsController } from './robot-reports.controller'
import { F16_SCREENS } from './robot-reports.screens'
import { RobotReportsService } from './robot-reports.service'
import { RobotStaffGuard } from './robot-staff.guard'

/**
 * Feature 16's staff reports on how passengers use the airport robot (`/api/reports/*`). It also registers the
 * `f16.reports` screen with the admin console. `AdminConsoleModule` re-exports `AuditModule`, which supplies the one
 * shared `SimulationClock`.
 */
@Module({
  imports: [AdminConsoleModule],
  controllers: [RobotReportsController],
  providers: [RobotReportsService, RobotStaffGuard],
})
export class RobotReportsModule implements OnModuleInit {
  constructor(private readonly adminConsole: AdminConsoleService) {}

  async onModuleInit(): Promise<void> {
    // Idempotent upsert on `code`, so the reports screen appears in Role access without a manual insert.
    await this.adminConsole.registerSelfScreens(F16_SCREENS)
  }
}
