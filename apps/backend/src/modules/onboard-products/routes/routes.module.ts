import { Module } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { RoutesController } from './routes.controller'

@Module({ imports: [AuditModule], controllers: [RoutesController] })
export class RoutesModule {}
