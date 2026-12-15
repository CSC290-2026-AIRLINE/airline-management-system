import 'reflect-metadata'
import type { Type } from '@nestjs/common'
import { MENU_SCREENS } from './self-register'
import { F04_SCREENS } from '../pricing/pricing.screens'
import { F5_SCREENS } from '../payments-checkout/guards/f5-screens'
import { F06_SCREENS } from '../checkin-boarding/checkin-boarding.screens'
import { F08_SCREENS } from '../crew-rostering/crew-rostering.screens'
import { F10_SCREENS } from '../baggage/baggage.screens'
import { F11_SCREENS } from '../loyalty/screens'
import { F13_SCREENS } from '../customer-service/customer-service.constants'
import { REQUIRE_SCREEN_KEY, ScreenAccessGuard } from './guards/screen-access.guard'
import { AircraftController } from '../aircraft-management/aircraft.controller'
import { AircraftTypeController } from '../aircraft-management/aircraft-type.controller'
import { StaffGuard } from '../aircraft-management/staff.guard'
import { FleetController } from '../aircraft-management/fleet.controller'
import { TurnaroundController } from '../aircraft-management/turnaround.controller'
import { CargoController } from '../cargo/cargo.controller'
import { CargoClaimsController } from '../cargo/cargo-claims.controller'
import { CargoDeskController } from '../cargo/cargo-desk.controller'
import { CargoSettingsController } from '../cargo/cargo-settings.controller'
import { CargoTestToolsController } from '../cargo/cargo-test-tools.controller'
import { CrewPayController } from '../payments-crew-pay/crew-pay.controller'
import { StaffPaymentsController } from '../payments-checkout/staff-payments.controller'
import { StaffRefundsController } from '../payments-refunds/staff-refunds.controller'
import { StaffCheckoutController } from '../payments-booking/checkout.controller'
import { FlightSchedulingController } from '../flight-scheduling/flight-scheduling.controller'
import { AirportController } from '../flight-scheduling/airport.controller'
import { RouteController } from '../flight-scheduling/route.controller'
import { TimetableController } from '../flight-scheduling/timetable.controller'
import { ScheduleBuilderController } from '../flight-scheduling/schedule-builder.controller'
import { SettingsController } from '../flight-scheduling/settings.controller'
import { AirportFeeController } from '../flight-scheduling/airport-fee.controller'
import { CongestionController } from '../flight-scheduling/congestion.controller'
import { FlightOperationsController } from '../flight-scheduling/operations/flight-operations.controller'
import { ApprovalController } from '../flight-scheduling/operations/approval.controller'
import { ApprovalPolicyController } from '../flight-scheduling/operations/approval-policy.controller'
import { AircraftController as FlightAircraftController } from '../flight-scheduling/operations/aircraft.controller'
import { StaffBookingController } from '../booking-pnr/staff/staff-booking.controller'
import { CancelController } from '../booking-pnr/cancel/cancel.controller'
import { StaffAssistanceController } from '../booking-pnr/assistance/staff-assistance.controller'
import { BaggageRateController } from '../pricing/baggage-rate/baggage-rate.controller'
import { BaseFareController } from '../pricing/base-fare/base-fare.controller'
import { CurrencyRateController } from '../pricing/currency-rate/currency-rate.controller'
import { FareClassController } from '../pricing/fare-class/fare-class.controller'
import { ExpenseController } from '../pricing/finance/expense/expense.controller'
import { PaymentScheduleController } from '../pricing/finance/payment-schedule/payment-schedule.controller'
import { FinanceSummaryController } from '../pricing/finance/summary/finance-summary.controller'
import {
  PricingRuleController,
  PricingRuleOrderController,
  PricingSimulationController,
} from '../pricing/pricing-rule/pricing-rule.controller'
import { PromoCodeController, PromoRedemptionController } from '../pricing/promo-code/promo-code.controller'
import { SeatFeeController } from '../pricing/seat-fee/seat-fee.controller'
import { SettingController } from '../pricing/setting/setting.controller'
import { TaxFeeController } from '../pricing/tax-fee/tax-fee.controller'
import { StaffController as CheckinStaffController } from '../checkin-boarding/staff.controller'
import { AssignCrewController } from '../crew-rostering/assign-crew/assign-crew.controller'
import { BuildPairingController } from '../crew-rostering/build-pairing/build-pairing.controller'
import { FixPublishController } from '../crew-rostering/fix-publish/fix-publish.controller'
import { SetupCrewController } from '../crew-rostering/setup-crew/setup-crew.controller'
import { SetupRuleController } from '../crew-rostering/setup-rule/setup-rule.controller'
import { StaffLoyaltyController } from '../loyalty/staff-loyalty.controller'
import { StaffComplaintsController } from '../customer-service/customer-service.controller'
import { CustomerProfilesController } from '../passenger-profiles/customer-profiles.controller'
import { PassengerProfilesController } from '../passenger-profiles/passenger-profiles.controller'
import { StaffAccessController } from '../passenger-profiles/staff-access.controller'
import { ScreeningController, ScreeningCheckController } from '../screening/screening.controller'
import { WatchlistController } from '../watchlist/watchlist.controller'
import { ProductsController } from '../onboard-products/products/products.controller'
import { OfferingsController } from '../onboard-products/offerings/offerings.controller'
import { CabinSettingsController } from '../onboard-products/cabin-settings/cabin-settings.controller'
import { RoutesController as F12RoutesController } from '../onboard-products/routes/routes.controller'
import { CateringOrdersController } from '../onboard-products/catering-orders/catering-orders.controller'
import { FlightsController as F12FlightsController } from '../onboard-products/flights/flights.controller'
import { AircraftStockController } from '../onboard-products/aircraft-stock/aircraft-stock.controller'
import { WarehousesController } from '../onboard-products/warehouses/warehouses.controller'
import { SuppliersController } from '../onboard-products/suppliers/suppliers.controller'
import { WarehouseStockController } from '../onboard-products/warehouse-stock/warehouse-stock.controller'
import { StockBatchesController } from '../onboard-products/stock-batches/stock-batches.controller'
import { StockMovementsController } from '../onboard-products/stock-movements/stock-movements.controller'
import { PurchaseReceiptsController } from '../onboard-products/purchase-receipts/purchase-receipts.controller'

// ESM-only dependencies that Jest cannot load here; these tests only read decorator metadata.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/db/generated/prisma/client', () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }))
// The pricing DTOs extend `PartialType` / `PickType`, which ship as ESM only. The tests read decorator metadata, not DTO shapes.
jest.mock('@nestjs/mapped-types', () => ({
  PartialType: (base: unknown) => base,
  PickType: (base: unknown) => base,
  OmitType: (base: unknown) => base,
  IntersectionType: (base: unknown) => base,
}))

/**
 * QA-024: the F9 (fleet), F17 (cargo) and crew-pay staff routes used to check only that the caller was staff, so any role
 * could read and write them. Each route must now name a screen, and it must be one the admin console registers.
 *
 * The same rule now covers the rest of the staff app: F2 (flight scheduling), F3 (booking), F7 (screening, watchlist and
 * the passenger profiles), F12 (onboard products) and F5 (payments). A route that a staff page calls names the screen of
 * that page, so an admin can open the page for a role from the Role access tab and the page keeps working.
 */
const CONTROLLERS: Type<unknown>[] = [
  AircraftController,
  AircraftTypeController,
  FleetController,
  TurnaroundController,
  CargoController,
  CargoClaimsController,
  CargoDeskController,
  CargoSettingsController,
  CargoTestToolsController,
  CrewPayController,
  // F5 — payments and refunds. The customer routes of the same features stay open to a customer token and are not here.
  StaffPaymentsController,
  StaffRefundsController,
  StaffCheckoutController,
  // F2 — flight scheduling.
  FlightSchedulingController,
  AirportController,
  RouteController,
  TimetableController,
  ScheduleBuilderController,
  SettingsController,
  AirportFeeController,
  CongestionController,
  FlightOperationsController,
  ApprovalController,
  ApprovalPolicyController,
  FlightAircraftController,
  // F3 — booking.
  StaffBookingController,
  CancelController,
  StaffAssistanceController,
  // F4 — pricing and fare rules.
  BaggageRateController,
  BaseFareController,
  CurrencyRateController,
  FareClassController,
  ExpenseController,
  PaymentScheduleController,
  FinanceSummaryController,
  PricingRuleController,
  PricingRuleOrderController,
  PricingSimulationController,
  PromoCodeController,
  PromoRedemptionController,
  SeatFeeController,
  SettingController,
  TaxFeeController,
  // F6 — check-in and boarding.
  CheckinStaffController,
  // F8 — crew rostering.
  AssignCrewController,
  BuildPairingController,
  FixPublishController,
  SetupCrewController,
  SetupRuleController,
  // F11 — loyalty.
  StaffLoyaltyController,
  // F13 — customer service.
  StaffComplaintsController,
  // F7 — screening, watchlist and the passenger profiles.
  CustomerProfilesController,
  PassengerProfilesController,
  StaffAccessController,
  ScreeningController,
  ScreeningCheckController,
  WatchlistController,
  // F12 — onboard products.
  ProductsController,
  OfferingsController,
  CabinSettingsController,
  F12RoutesController,
  CateringOrdersController,
  F12FlightsController,
  AircraftStockController,
  WarehousesController,
  SuppliersController,
  WarehouseStockController,
  StockBatchesController,
  StockMovementsController,
  PurchaseReceiptsController,
]

/**
 * Routes left open to any staff on purpose: the flight scheduling page reads the aircraft list and availability, and the
 * Fleet page loads the aircraft-types list beside the aircraft list.
 *
 * `GET /api/staff/access` is in here too: it is a capability check, not a page. Several staff pages ask it on every load,
 * so a screen on it would refuse staff who are not doing screening work.
 */
const SHARED_READS = new Set([
  'AircraftController.findAll',
  'AircraftController.getAvailable',
  'AircraftTypeController.findAll',
  'StaffAccessController.getAccess',
])
/** Open to a customer token too (booking, check-in, baggage and cargo read them), so there is no staff screen to ask for. */
const PUBLIC_READS = new Set(['AircraftController.getSeatMap', 'AircraftController.getCapacity'])
/**
 * A customer's own routes that live in a staff controller: the cancellation preview and the cancellation the customer
 * makes. A customer token reaches them, so they carry no staff screen — the staff variants next to them do.
 */
const CUSTOMER_ROUTES = new Set(['CancelController.getCancellationPreview', 'CancelController.cancelBooking'])

const registered = new Set(
  [...MENU_SCREENS, ...F04_SCREENS, ...F5_SCREENS, ...F06_SCREENS, ...F08_SCREENS, ...F10_SCREENS, ...F11_SCREENS, ...F13_SCREENS].map(
    (s) => s.code,
  ),
)

function routes(controller: Type<unknown>): { name: string; handler: object }[] {
  const proto = controller.prototype as Record<string, unknown>
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && typeof proto[name] === 'function' && Reflect.hasMetadata('path', proto[name] as object))
    .map((name) => ({ name, handler: proto[name] as object }))
}

describe('every staff route names a screen', () => {
  it.each(CONTROLLERS.map((c) => [c.name, c] as const))('%s', (_name, controller) => {
    const found = routes(controller)
    expect(found.length).toBeGreaterThan(0)
    for (const { name, handler } of found) {
      const label = `${controller.name}.${name}`
      if (SHARED_READS.has(label) || PUBLIC_READS.has(label) || CUSTOMER_ROUTES.has(label)) continue
      const screens = (Reflect.getMetadata(REQUIRE_SCREEN_KEY, handler) ?? Reflect.getMetadata(REQUIRE_SCREEN_KEY, controller)) as
        string[] | undefined
      expect({ route: label, screen: screens?.length ? 'named' : undefined }).toEqual({ route: label, screen: 'named' })
      for (const screen of screens ?? []) {
        expect({ route: label, screen, registered: registered.has(screen) }).toEqual({ route: label, screen, registered: true })
      }
    }
  })

  it('keeps the shared reads open to staff', () => {
    const aircraft = AircraftController.prototype as unknown as Record<string, object>
    for (const name of ['findAll', 'getAvailable']) {
      expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, aircraft[name])).toBeUndefined()
    }
    const types = AircraftTypeController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, types.findAll)).toBeUndefined()
    /* The capability check several staff pages call on every load: a screen on it would refuse staff who are not
       doing screening work, and write an access_denied row for a page they never tried to open. */
    const access = StaffAccessController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, access.getAccess)).toBeUndefined()
  })

  /**
   * The gate counts are read by the Gate page and by the Flight scheduling Airports page, which shows the gate column
   * beside the airports. A role that holds only the airports screen would see a dash in that column and write an
   * `access_denied` row on every page load, so the airports screen opens that read too.
   */
  it('opens the gate counts to the airports page as well', () => {
    const checkin = CheckinStaffController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, checkin.gateCounts)).toEqual(['f06.gate', 'f02.airports'])
  })

  /**
   * The Monthly report reads the bills; it must not be able to change them. A role that holds only the report screen
   * can list the bills and nothing more, so the class names the expenses screen alone and only the list GET adds the
   * report — a screen on the class would open the writes too.
   */
  it('keeps the bill writes on the expenses screen', () => {
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, PaymentScheduleController)).toEqual(['f04.expenses_payments'])
    const schedules = PaymentScheduleController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, schedules.findAll)).toEqual(['f04.expenses_payments', 'f04.monthly_report'])
    for (const name of ['create', 'update', 'pay', 'remove']) {
      expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, schedules[name])).toBeUndefined()
    }
  })

  /**
   * A page must hold the screen of every endpoint it calls, or a role with just that screen loses the page. The Readiness page
   * calls /fleet/* and /turnarounds/*; the cargo desk drives the test tools. Pin both.
   */
  it.each([
    [FleetController, 'f09.aircraft_readiness'],
    [TurnaroundController, 'f09.aircraft_readiness'],
    [CargoTestToolsController, 'f17.cargo_desk'],
  ] as const)('%p is the screen of the page that calls it', (controller, screen) => {
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, controller)).toEqual([screen])
  })

  /** Booking detail (cargo desk) and Flight cargo both post booking milestones, so a role with either screen can. */
  it('opens the booking events route to both pages that call it', () => {
    const desk = CargoDeskController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, desk.postEvent)).toEqual(['f17.cargo_desk', 'f17.flight_cargo'])
  })

  /**
   * A page must hold the screen of every endpoint it calls, or a role with just that screen loses the page. Pin the pages
   * that read a route another page owns as well, so a role granted one screen keeps both pages.
   */
  it.each([
    [FlightSchedulingController, 'f02.schedule_flight'],
    [ApprovalController, 'f02.schedule_flight'],
    [FlightOperationsController, 'f02.schedule_flight'],
    [FlightAircraftController, 'f02.schedule_flight'],
    [StaffAssistanceController, 'f07.assistance_queue'],
    [PassengerProfilesController, 'f07.customer_search'],
    [ScreeningController, 'f07.security_screening'],
    [ScreeningCheckController, 'f07.security_screening'],
    [WatchlistController, 'f07.security_screening'],
    [OfferingsController, 'f12.offered_menu'],
    [CabinSettingsController, 'f12.offered_menu'],
    [F12RoutesController, 'f12.offered_menu'],
    [AircraftStockController, 'f12.flight_report'],
    [SuppliersController, 'f12.stock'],
    [WarehouseStockController, 'f12.stock'],
    [StockMovementsController, 'f12.stock'],
    [PurchaseReceiptsController, 'f12.stock'],
  ] as const)('%p is the screen of the page that calls it', (controller, screen) => {
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, controller)).toEqual([screen])
  })

  /** The account-holder list is read by the Customer search page and by Book for customer, so either screen opens it. */
  it('opens the account-holder list to both pages that call it', () => {
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, CustomerProfilesController)).toEqual(['f07.customer_search', 'f03.book_for_customer'])
  })

  /** Saving a passenger is a Book for customer write, not part of the read-only Customer search page. */
  it('restricts saving a passenger to the Book for customer screen', () => {
    const controller = CustomerProfilesController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, controller.createSavedPassenger)).toEqual(['f03.book_for_customer'])
  })

  /** Book for customer takes payment for a held booking too, so either screen opens the staff checkout. */
  it('opens the staff checkout to both pages that call it', () => {
    const checkout = StaffCheckoutController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, checkout.checkout)).toEqual(['f5.payment_lookup', 'f03.book_for_customer'])
  })

  /** The airport list is read by four F2 pages and by the catering stock page, so any of those screens opens it. */
  it('opens the airport list to every page that calls it', () => {
    const airport = AirportController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, airport.list)).toEqual([
      'f02.airports',
      'f02.routes',
      'f02.congestion',
      'f02.schedule_flight',
      'f12.stock',
    ])
  })

  /** The product list is read by the catalog, the offered menu, the stock page and the flight report. */
  it('opens the product list to every page that calls it', () => {
    const products = ProductsController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, products.list)).toEqual([
      'f12.product_catalog',
      'f12.offered_menu',
      'f12.stock',
      'f12.flight_report',
    ])
  })

  /**
   * Decorators apply bottom-up, so `@RequireScreen` must sit above `@UseGuards(StaffGuard)` for the staff check to run first.
   * The other way round a customer token gets the screen 403 and an `access_denied` row instead of the staff message.
   */
  it('runs the staff guard before the screen guard on aircraft routes', () => {
    for (const { name, handler } of routes(AircraftController)) {
      const guards = (Reflect.getMetadata('__guards__', handler) ?? []) as unknown[]
      const screen = guards.indexOf(ScreenAccessGuard)
      if (screen === -1) continue
      expect({ route: name, order: guards }).toEqual({ route: name, order: [StaffGuard, ScreenAccessGuard] })
    }
  })

  /**
   * The same rule for every guarded route in the staff app: the screen guard runs after the feature's own staff guard. A
   * customer token then gets the feature's staff message instead of a screen 403 with an audit row against it.
   */
  it('runs the screen guard after the staff guard on every guarded route', () => {
    for (const controller of CONTROLLERS) {
      for (const { name, handler } of routes(controller)) {
        const classGuards = (Reflect.getMetadata('__guards__', controller) ?? []) as unknown[]
        const methodGuards = (Reflect.getMetadata('__guards__', handler) ?? []) as unknown[]
        const guards = [...classGuards, ...methodGuards]
        const screen = guards.indexOf(ScreenAccessGuard)
        if (screen === -1) continue
        // The last guard that is not the screen guard — the screen guard has to come after it.
        const lastOther = guards.reduce((last, guard, index) => (guard === ScreenAccessGuard ? last : index), -1)
        expect({ route: `${controller.name}.${name}`, staffRunsFirst: screen > lastOther }).toEqual({
          route: `${controller.name}.${name}`,
          staffRunsFirst: true,
        })
      }
    }
  })
})

/**
 * `registerSelfScreens` treats the list a feature passes as the feature's whole set and turns off every other screen with
 * the same code prefix. A menu screen sharing a prefix with a feature that registers its own list would be switched off at
 * boot (this is how Pay runs and My pay vanished from the menu), so the two must never overlap.
 */
describe('menu screens do not share a code prefix with a feature that registers its own list', () => {
  const prefix = (code: string) => code.split('.')[0]
  const owned = new Set(
    [F04_SCREENS, F5_SCREENS, F06_SCREENS, F08_SCREENS, F10_SCREENS, F11_SCREENS, F13_SCREENS].flat().map((s) => prefix(s.code)),
  )

  it.each(MENU_SCREENS.map((s) => [s.code] as const))('%s', (code) => {
    expect(owned.has(prefix(code))).toBe(false)
  })
})
