import { Module } from '@nestjs/common'
import { PaymentEventsService } from './payment-events.service'

@Module({
  providers: [PaymentEventsService],
  // Feature 5 reports a paid or failed order through it, in process.
  exports: [PaymentEventsService],
})
export class PaymentEventsModule {}
