import { Module } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { IntegrationsController } from './integrations.controller'
import { IntegrationsService } from './integrations.service'
import { RobotSessionSweeper } from './robot-session-sweeper'
import { RobotSessionsController } from './robot-sessions.controller'
import { RobotSessionsService } from './robot-sessions.service'
import { ApiKeyGuard } from './guards/api-key.guard'
import { RateLimitGuard } from './guards/rate-limit.guard'

/** Key-protected routes for outside devices (Feature 16's robot): read-only lookups, and saving its conversations. `AuditModule` supplies the one shared `SimulationClock`. */
@Module({
  imports: [AuditModule],
  controllers: [IntegrationsController, RobotSessionsController],
  providers: [IntegrationsService, RobotSessionsService, RobotSessionSweeper, ApiKeyGuard, RateLimitGuard],
})
export class IntegrationsModule {}
