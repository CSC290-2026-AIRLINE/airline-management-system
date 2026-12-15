import { ScreeningModule } from '@backend/modules/screening/screening.module'
import { Module } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { WatchlistController } from './watchlist.controller'
import { WatchlistService } from './watchlist.service'
import { WatchlistAuditService } from './watchlist.audit'
import { SystemWatchlistClock, WatchlistClock } from './watchlist.clock'

@Module({
  // AuditModule gives the screen guard the audit writer it needs to record a refused request.
  imports: [ScreeningModule, AuditModule],
  controllers: [WatchlistController],
  providers: [WatchlistService, WatchlistAuditService, { provide: WatchlistClock, useClass: SystemWatchlistClock }],
})
export class WatchlistModule {}
