import { Module, type OnModuleInit } from '@nestjs/common'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { PaymentsRefundsModule } from '@backend/modules/payments-refunds/payments-refunds.module'
import { CargoRefundAdapter } from '@backend/modules/payments-refunds/cargo-refund.adapter'
import { setCargoPaymentReleasePort, setCargoRefundPort } from './cargo-deps'
import { CargoController } from './cargo.controller'
import { CargoService } from './cargo.service'
import { CargoSettingsController } from './cargo-settings.controller'
import { CargoSettingsService } from './cargo-settings.service'
import { CargoEventsService } from './cargo-events.service'
import { CargoBookingService } from './cargo-booking.service'
import { CargoJobsRunner } from './cargo-jobs.runner'
import { CargoOperationsService } from './cargo-operations.service'
import { CargoDeskController } from './cargo-desk.controller'
import { CargoDeskService } from './cargo-desk.service'
import { CargoClaimsController } from './cargo-claims.controller'
import { CargoClaimsService } from './cargo-claims.service'
import { CargoCustomerController } from './cargo-customer.controller'
import { CargoCustomerService } from './cargo-customer.service'
import { CargoTestToolsController } from './cargo-test-tools.controller'

const devControllers = process.env.NODE_ENV !== 'production' ? [CargoTestToolsController] : []

@Module({
  // AuditModule owns the one shared SimulationClock, the same one Feature 5 checks its holds with.
  imports: [PaymentsRefundsModule, AuditModule],
  controllers: [
    CargoController,
    CargoSettingsController,
    CargoDeskController,
    CargoClaimsController,
    CargoCustomerController,
    ...devControllers,
  ],
  providers: [
    CargoService,
    CargoSettingsService,
    CargoEventsService,
    CargoOperationsService,
    CargoJobsRunner,
    CargoBookingService,
    CargoDeskService,
    CargoClaimsService,
    CargoCustomerService,
  ],
  exports: [
    CargoService,
    CargoSettingsService,
    CargoEventsService,
    CargoBookingService,
    CargoDeskService,
    CargoClaimsService,
    CargoCustomerService,
  ],
})
export class CargoModule implements OnModuleInit {
  constructor(private readonly cargoRefunds: CargoRefundAdapter) {}

  /**
   * Cancels and rejections refund through Feature 5 (the card, the credit note, the journal), not a recorded-only row. A booking
   * cancelled before its waybill (no `payment_id` yet) ends its live payment through the same adapter, found by the booking.
   */
  onModuleInit(): void {
    setCargoRefundPort((request) => this.cargoRefunds.refundForPayment(request))
    setCargoPaymentReleasePort((request) =>
      this.cargoRefunds.refund({
        cargoBookingId: request.cargoBookingId,
        reason: request.reason === 'flight' ? 'flight_cancelled' : 'cargo_cancel',
        amount: request.amount,
        note: `Cargo booking ${request.bookingRef}, cancelled before its Air Waybill`,
      }),
    )
  }
}
