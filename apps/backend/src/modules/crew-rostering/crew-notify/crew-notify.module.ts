import { Module } from '@nestjs/common'
import { CustomerServiceModule } from '@backend/modules/customer-service/customer-service.module'
import { CrewNotifier } from './crew-notifier'

/**
 * Feature 8 · Feature 13. Gives Build pairings and Fix & publish the crew emails, sent through Feature 13's exported
 * `NotificationService`. Feature 13 imports nothing of Feature 8, so there is no cycle.
 */
@Module({
  imports: [CustomerServiceModule],
  providers: [CrewNotifier],
  exports: [CrewNotifier],
})
export class CrewNotifyModule {}
