import { Module, Optional, type OnModuleInit } from '@nestjs/common'
import type { DynamicModule } from '@nestjs/common'
import { DbModule } from '@backend/db/db.module'
import { AdminConsoleModule } from '@backend/modules/admin-console/admin-console.module'
import { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'
import { AuditModule } from '@backend/modules/admin-console/audit/audit.module'
import { CheckInController } from './checkin.controller'
import { CheckInService } from './checkin.service'
import { F06_SCREENS } from './checkin-boarding.screens'
import { CounterService } from './counter.service'
import { GateService } from './gate.service'
import { ActorGuard, StaffGuard } from './guards/staff.guard'
import { StaffController } from './staff.controller'
import { DbBookings, DbFlights, DbPassengers, DbPricing, DbSettings } from './providers/db-providers'
import { DbPayments } from './providers/db-payments'
import { DbSeats } from './providers/db-seats'
import { DbStaffIdentity } from './providers/db-staff-identity'
import { F15Audit, F15Clock } from './providers/f15-adapters'
import { F7Screening } from './providers/f7-screening'
import { F13Notify } from './providers/f13-notify'
import { F8Police } from './providers/f8-police'
import { FlightCrewModule } from '@backend/modules/crew-rostering/flight-crew/flight-crew.module'
import { ScreeningModule } from '@backend/modules/screening/screening.module'
import { CustomerServiceModule } from '@backend/modules/customer-service'
import { PaymentsCheckoutModule } from '@backend/modules/payments-checkout/payments-checkout.module'
import {
  FixtureBookings,
  FixtureClock,
  FixtureFlights,
  FixturePassengers,
  FixturePayments,
  FixturePolice,
  FixturePricing,
  FixtureScreening,
  FixtureSeats,
  FixtureSensor,
  FixtureSettings,
  FixtureTiers,
  LoggerAudit,
  LoggerNotify,
} from './providers/fixture-providers'
import {
  AUDIT,
  BOOKINGS,
  CLOCK,
  FLIGHTS,
  NOTIFY,
  PASSENGERS,
  PAYMENTS,
  POLICE,
  PRICING,
  SCREENING,
  SENSOR,
  SEATS,
  SETTINGS,
  STAFF_IDENTITY,
  TIERS,
} from './providers/providers'
import { CHECKIN_REPOSITORY } from './store/checkin-repository'
import { CheckInStore } from './store/checkin-store'
import { PrismaCheckInRepository } from './store/prisma-checkin-repository'

/** The groups that have no service yet: their demo fixture stands in until the service lands. */
const SHARED_PROVIDERS = [
  { provide: TIERS, useClass: FixtureTiers },
  { provide: SENSOR, useClass: FixtureSensor },
  { provide: STAFF_IDENTITY, useClass: DbStaffIdentity },
]

/** 'memory': the fixtures and the in-memory store. */
const MEMORY_PROVIDERS = [
  { provide: CLOCK, useClass: FixtureClock },
  { provide: FLIGHTS, useClass: FixtureFlights },
  { provide: BOOKINGS, useClass: FixtureBookings },
  { provide: PASSENGERS, useClass: FixturePassengers },
  { provide: SEATS, useClass: FixtureSeats },
  { provide: PRICING, useClass: FixturePricing },
  { provide: PAYMENTS, useClass: FixturePayments },
  { provide: SETTINGS, useClass: FixtureSettings },
  { provide: AUDIT, useClass: LoggerAudit },
  { provide: SCREENING, useClass: FixtureScreening },
  { provide: NOTIFY, useClass: LoggerNotify },
  { provide: POLICE, useClass: FixturePolice },
]

/** 'db': the real tables of the other groups, behind the same provider interfaces. */
const DB_PROVIDERS = [
  { provide: CLOCK, useClass: F15Clock },
  { provide: AUDIT, useClass: F15Audit },
  { provide: FLIGHTS, useClass: DbFlights },
  { provide: BOOKINGS, useClass: DbBookings },
  { provide: PASSENGERS, useClass: DbPassengers },
  { provide: SEATS, useClass: DbSeats },
  { provide: PRICING, useClass: DbPricing },
  { provide: PAYMENTS, useClass: DbPayments },
  { provide: SETTINGS, useClass: DbSettings },
  { provide: SCREENING, useClass: F7Screening },
  { provide: NOTIFY, useClass: F13Notify },
  { provide: POLICE, useClass: F8Police },
]

const EXPORTED_TOKENS = [
  CLOCK,
  FLIGHTS,
  BOOKINGS,
  PASSENGERS,
  SEATS,
  PRICING,
  PAYMENTS,
  SCREENING,
  POLICE,
  TIERS,
  NOTIFY,
  AUDIT,
  SENSOR,
  STAFF_IDENTITY,
  SETTINGS,
  CHECKIN_REPOSITORY,
]

@Module({})
export class CheckinBoardingModule implements OnModuleInit {
  /**
   * The admin console is optional: 'memory' mode runs without a database, so there is nowhere to register the screens.
   */
  constructor(@Optional() private readonly adminConsole?: AdminConsoleService) {}

  async onModuleInit(): Promise<void> {
    if (!this.adminConsole) return
    // Idempotent upsert on `code`, so the check-in screens appear in Role access without a manual insert.
    await this.adminConsole.registerSelfScreens(F06_SCREENS)
  }

  /** One dynamic module per mode: Nest tells modules apart by reference, so a second import reuses the first one's providers. */
  private static readonly registered = new Map<'memory' | 'db', DynamicModule>()

  /**
   * The module of feature 6. 'memory' runs on the fixtures and the in-memory store, 'db' on the Prisma repository and
   * the real tables of the other groups. Every call for a mode answers the same module, so `AppModule` and feature 5's
   * `PaymentsBookingModule` share one instance (one set of services and routes).
   */
  static register(mode: 'memory' | 'db'): DynamicModule {
    const known = CheckinBoardingModule.registered.get(mode)
    if (known) return known
    const db = mode === 'db'
    const repository = db ? PrismaCheckInRepository : CheckInStore
    const dynamic: DynamicModule = {
      module: CheckinBoardingModule,
      imports: db
        ? [DbModule, AuditModule, ScreeningModule, AdminConsoleModule, CustomerServiceModule, PaymentsCheckoutModule, FlightCrewModule]
        : [DbModule, AuditModule],
      controllers: [CheckInController, StaffController],
      providers: [
        ...(db ? DB_PROVIDERS : MEMORY_PROVIDERS),
        ...SHARED_PROVIDERS,
        repository,
        { provide: CHECKIN_REPOSITORY, useExisting: repository },
        CheckInService,
        CounterService,
        GateService,
        ActorGuard,
        StaffGuard,
      ],
      // Feature 5 asks the two services whether a paid seat or bag is still for sale (`CheckinSellerService`).
      exports: [...EXPORTED_TOKENS, repository, CheckInService, CounterService],
    }
    CheckinBoardingModule.registered.set(mode, dynamic)
    return dynamic
  }
}
