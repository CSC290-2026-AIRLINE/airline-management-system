import { BookingsPort, StubBookingsPort, ScreeningRescreenService } from './screening-rescreen.service'
import { Module } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { ScreeningAudit, ScreeningClock, ScreeningContext } from './screening.context'
import { ScreeningMatcher } from './screening.matcher'
import { ScreeningCheckService } from './screening-check.service'
import { ScreeningService } from './screening.service'
import { ScreeningCheckController, ScreeningController } from './screening.controller'
import { Feature13ScreeningNotification, MockScreeningBooking, ScreeningBookingPort, ScreeningNotificationPort } from './screening.ports'
import { CheckPipe, QueuePipe, ReviewPipe } from './dto/screening.dto'

@Module({
  // AuditModule owns the one shared SimulationClock.
  imports: [AuditModule],
  controllers: [ScreeningController, ScreeningCheckController],
  providers: [
    ScreeningRescreenService,
    { provide: BookingsPort, useClass: StubBookingsPort },
    ScreeningAudit,
    ScreeningContext,
    ScreeningMatcher,
    ScreeningCheckService,
    ScreeningService,
    CheckPipe,
    QueuePipe,
    ReviewPipe,
    { provide: ScreeningClock, useExisting: SimulationClock },
    { provide: ScreeningBookingPort, useClass: MockScreeningBooking },
    // Feature 13 sends the alert to the authority; the review queues it in its own transaction.
    { provide: ScreeningNotificationPort, useClass: Feature13ScreeningNotification },
  ],
  exports: [ScreeningCheckService, ScreeningRescreenService],
})
export class ScreeningModule {}
