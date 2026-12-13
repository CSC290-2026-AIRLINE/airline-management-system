import { Module } from '@nestjs/common'
import { AdminConsoleModule } from '@backend/modules/admin-console/admin-console.module'
import { BookingPnrModule } from '@backend/modules/booking-pnr/booking-pnr.module'
import { CargoModule } from '@backend/modules/cargo/cargo.module'
import { CheckinBoardingModule } from '@backend/modules/checkin-boarding/checkin-boarding.module'
import { PaymentsCheckoutModule } from '@backend/modules/payments-checkout/payments-checkout.module'
import { PaymentsRefundsModule } from '@backend/modules/payments-refunds/payments-refunds.module'
import { BookingCheckoutService } from './booking-checkout.service'
import { CargoSellerService } from './cargo-seller.service'
import { CheckinSellerService } from './checkin-seller.service'
import { OnboardSellerService } from './onboard-seller.service'
import { PaymentEventsModule } from '@backend/modules/onboard-products/payment-events/payment-events.module'
import { CheckoutController, StaffCheckoutController } from './checkout.controller'
import { ScreenAccessGuard } from '@backend/modules/payments-checkout/guards/screen-access.guard'

/**
 * Feature 5a's side of a flight booking's checkout. It is its own module so the dependency runs one way: it imports
 * Feature 3's `BookingPnrModule` (which exports `ConfirmService` and `ReleaseService`) and 5a, and neither of them imports
 * it. Feature 3 reaches Feature 5 the other way round, through its own `REFUND_PORT`. Feature 6's module is here for the
 * same reason: 5a asks its services about a paid seat or bag (`register('db')` answers the one instance `AppModule` imports
 * too). Feature 17's `CargoModule` likewise: 5a confirms and releases a cargo booking through its `CargoBookingService`.
 */
@Module({
  imports: [
    AdminConsoleModule,
    BookingPnrModule,
    CargoModule,
    CheckinBoardingModule.register('db'),
    PaymentsCheckoutModule,
    // 5b's `CargoRefundAdapter`: a captured cargo payment whose booking closed before its waybill is refunded through it.
    PaymentsRefundsModule,
    PaymentEventsModule,
  ],
  controllers: [CheckoutController, StaffCheckoutController],
  providers: [BookingCheckoutService, CargoSellerService, CheckinSellerService, OnboardSellerService, ScreenAccessGuard],
})
export class PaymentsBookingModule {}
