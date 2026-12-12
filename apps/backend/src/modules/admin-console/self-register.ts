import type { SelfRegisterScreen } from './dto/admin-console.types'

/**
 * Screens the admin-console module registers for itself on first boot. `core.home` and `core.my_profile` are the two
 * baseline screens every role holds via `kind = 'core'`; they never appear in `role_screen`. F15's three admin screens
 * also never appear in `role_screen` because `CHECK (screen_kind = 'assignable')`.
 *
 * Feature number prefix follows the convention in `src/db/schema.sql`'s `screen.code` comment.
 */
export const F15_SCREENS: SelfRegisterScreen[] = [
  { code: 'f15.staff_roles', name: 'Staff & roles', kind: 'admin', feature_no: '15' },
  { code: 'f15.role_access', name: 'Role access', kind: 'admin', feature_no: '15' },
  { code: 'f15.audit_log', name: 'Audit log', kind: 'admin', feature_no: '15' },
]

export const CORE_SCREENS: SelfRegisterScreen[] = [
  { code: 'core.home', name: 'Home', kind: 'core', feature_no: '1' },
  { code: 'core.my_profile', name: 'My profile', kind: 'core', feature_no: '1' },
]

/**
 * Staff menu screens whose owning team never registered any, one per sidebar link, so Role access can grant them and the
 * sidebar can hide them from roles that do not hold them. They are `assignable`. If a team later registers its own codes
 * for these pages, move the page over and delete its row here.
 */
export const MENU_SCREENS: SelfRegisterScreen[] = [
  { code: 'f02.schedule_flight', name: 'Schedule flight', kind: 'assignable', feature_no: '2' },
  { code: 'f02.airports', name: 'Airports', kind: 'assignable', feature_no: '2' },
  { code: 'f02.routes', name: 'Routes', kind: 'assignable', feature_no: '2' },
  { code: 'f02.congestion', name: 'Congestion', kind: 'assignable', feature_no: '2' },
  { code: 'f03.bookings', name: 'Bookings', kind: 'assignable', feature_no: '3' },
  { code: 'f03.book_for_customer', name: 'Book for customer', kind: 'assignable', feature_no: '3' },
  { code: 'f07.customer_search', name: 'Customer search', kind: 'assignable', feature_no: '7' },
  { code: 'f07.assistance_queue', name: 'Assistance queue', kind: 'assignable', feature_no: '7' },
  { code: 'f07.security_screening', name: 'Security screening', kind: 'assignable', feature_no: '7' },
  { code: 'f09.fleet_aircraft', name: 'Fleet & aircraft', kind: 'assignable', feature_no: '9' },
  { code: 'f09.aircraft_types', name: 'Aircraft types', kind: 'assignable', feature_no: '9' },
  { code: 'f09.aircraft_readiness', name: 'Aircraft readiness', kind: 'assignable', feature_no: '9' },
  { code: 'f12.product_catalog', name: 'Product catalog', kind: 'assignable', feature_no: '12' },
  { code: 'f12.offered_menu', name: 'Offered menu', kind: 'assignable', feature_no: '12' },
  { code: 'f12.catering_orders', name: 'Catering orders', kind: 'assignable', feature_no: '12' },
  { code: 'f12.stock', name: 'Stock', kind: 'assignable', feature_no: '12' },
  { code: 'f12.flight_report', name: 'Flight report', kind: 'assignable', feature_no: '12' },
  { code: 'f17.cargo_desk', name: 'Cargo desk', kind: 'assignable', feature_no: '17' },
  { code: 'f17.flight_cargo', name: 'Flight cargo', kind: 'assignable', feature_no: '17' },
  { code: 'f17.claims', name: 'Cargo claims', kind: 'assignable', feature_no: '17' },
  { code: 'f17.rates_settings', name: 'Rates and settings', kind: 'assignable', feature_no: '17' },
  { code: 'f5.pay_runs', name: 'Pay runs', kind: 'assignable', feature_no: '5' },
  { code: 'f5.my_pay', name: 'My pay', kind: 'assignable', feature_no: '5' },
]

/** Concatenated list F15 owns and self-registers on `OnModuleInit`. */
export const SELF_REGISTER_SCREENS: SelfRegisterScreen[] = [...F15_SCREENS, ...CORE_SCREENS, ...MENU_SCREENS]
