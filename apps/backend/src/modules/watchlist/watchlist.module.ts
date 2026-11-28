import { ScreeningModule } from '@backend/modules/screening/screening.module'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { Module } from '@nestjs/common'
import { WatchlistController } from './watchlist.controller'
import { WatchlistService } from './watchlist.service'
import { WatchlistAuditService } from './watchlist.audit'
import { WatchlistClock } from './watchlist.clock'

@Module({
  // AuditModule owns the one shared SimulationClock.
  imports: [ScreeningModule, AuditModule],
  controllers: [WatchlistController],
  providers: [WatchlistService, WatchlistAuditService, { provide: WatchlistClock, useExisting: SimulationClock }],
})
export class WatchlistModule {}
