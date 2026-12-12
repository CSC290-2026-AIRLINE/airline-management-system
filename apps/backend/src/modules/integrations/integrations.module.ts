import { Module } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { IntegrationsController } from './integrations.controller'
import { IntegrationsService } from './integrations.service'
import { ApiKeyGuard } from './guards/api-key.guard'
import { RateLimitGuard } from './guards/rate-limit.guard'

/** Key-protected, read-only lookups for outside devices (Feature 16's robot). `AuditModule` supplies the one shared `SimulationClock`. */
@Module({
  imports: [AuditModule],
  controllers: [IntegrationsController],
  providers: [IntegrationsService, ApiKeyGuard, RateLimitGuard],
})
export class IntegrationsModule {}
