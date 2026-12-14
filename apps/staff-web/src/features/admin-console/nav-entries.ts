import {
  ADMIN_ITEMS,
  BAGGAGE_ITEMS,
  BI_ITEM,
  CARGO_ITEMS,
  CATERING_ITEMS,
  CHECKIN_ITEMS,
  CREW_ITEMS,
  CUSTOMER_SERVICE_ITEMS,
  FLIGHT_SCHEDULING_ITEMS,
  GROUPS,
  LOYALTY_ITEMS,
  PAYMENTS_ITEMS,
  PRICING_ITEMS,
  REPORTS_ITEM,
  type NavItem,
} from './nav-items'
import { BI_VIEWS } from '../bi-dashboards/bi-views'
import { isUnder, type NavEntry } from './nav-search'

/** Screen codes for the items whose page is guarded by one. The backend registers them (`*.screens.ts`); an item not listed has none yet. */
const PAYMENT_SCREENS: Record<string, string> = {
  '/payments/lookup': 'f5.payment_lookup',
  '/payments/refunds': 'f5.refund_queue',
  '/payments/compensation': 'f5.compensation_vouchers',
  '/payments/exceptions': 'f5.payment_exceptions',
}
const LOYALTY_SCREENS: Record<string, string> = {
  '/loyalty/members': 'f11.member_lookup',
  '/loyalty/rules': 'f11.loyalty_rules',
  '/loyalty/award-release': 'f11.award_release',
  '/loyalty/lounge': 'f11.lounge_desk',
}
/** Screens the core team registers for the menu links no feature team registered (`MENU_SCREENS` in the backend's `self-register.ts`). */
const MENU_SCREENS: Record<string, string> = {
  '/customer-search': 'f07.customer_search',
  '/booking-lookup': 'f03.bookings',
  '/book-for-customer': 'f03.book_for_customer',
  '/assistance': 'f07.assistance_queue',
  '/security-screening/screening-queue': 'f07.security_screening',
  '/aircraft': 'f09.fleet_aircraft',
  '/aircraft-types': 'f09.aircraft_types',
  '/readiness': 'f09.aircraft_readiness',
  '/schedule-board': 'f02.schedule_flight',
  '/airports': 'f02.airports',
  '/routes': 'f02.routes',
  '/congestion': 'f02.congestion',
  '/cargo/bookings': 'f17.cargo_desk',
  '/cargo/flights': 'f17.flight_cargo',
  '/cargo/claims': 'f17.claims',
  '/cargo/settings': 'f17.rates_settings',
  '/catering/catalog': 'f12.product_catalog',
  '/catering/offered-menu': 'f12.offered_menu',
  '/catering/orders': 'f12.catering_orders',
  '/catering/stock': 'f12.stock',
  '/catering/flight-report': 'f12.flight_report',
  '/payments/pay-runs': 'f5.pay_runs',
  '/payments/my-pay': 'f5.my_pay',
}
const screensOf = (to: string): readonly string[] | undefined => (MENU_SCREENS[to] ? [MENU_SCREENS[to]] : undefined)

/** Feature 16's robot reports page; the backend registers the code (`robot-reports.screens.ts`) and guards `/api/reports/*` with it. */
const ROBOT_REPORTS_SCREENS = ['f16.reports']

/** The four complaint pages share one screen. */
const COMPLAINTS_SCREEN = 'f13.service_compensation'
/** The BI item opens whichever of its views the role holds. */
const BI_SCREENS = [...new Set(BI_VIEWS.map((view) => view.screen))]

/** Same rule `LinkedItem` uses: lit on its own path or anything under its `activePrefix`. */
function fromNavItems(
  group: string,
  items: readonly (NavItem & { to: NonNullable<NavItem['to']> })[],
  screensFor: (item: NavItem) => readonly string[] | undefined = (item) => screensOf(item.to),
): NavEntry[] {
  return items.map((item) => ({
    group,
    label: item.label,
    icon: item.icon,
    to: item.to,
    screens: screensFor(item),
    search: item.to === '/security-screening/screening-queue' ? { status: 'needs-review' } : undefined,
    isActive: (pathname) => isUnder(pathname, item.activePrefix ?? item.to),
  }))
}

/**
 * Every link in the sidebar as a flat list, in the sidebar's order, with the sidebar's own active-page rule for each. The
 * sidebar lists every group for every signed-in user today, so this does too: search never shows a link the sidebar hides.
 * Keep it in step with the groups in `AppSidebar`.
 */
export function buildNavEntries(): NavEntry[] {
  return [
    ...ADMIN_ITEMS.map((i) => ({
      group: 'Administration',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: [i.code],
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...PRICING_ITEMS.map((i) => ({
      group: 'Pricing & Fare Rules',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: [i.code],
      isActive: (p: string) => p === i.to,
    })),
    ...CREW_ITEMS.map((i) => ({
      group: 'Crew & Rostering',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: [i.code],
      isActive: (p: string) => i.match.some((path) => isUnder(p, path)),
    })),
    ...CHECKIN_ITEMS.map((i) => ({
      group: 'Check-in & Boarding',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: [i.code],
      isActive: (p: string) => p.startsWith(i.to),
    })),
    ...FLIGHT_SCHEDULING_ITEMS.map((i) => ({
      group: 'Flight Scheduling',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: screensOf(i.to),
      isActive: (p: string) => p === i.to || (i.ownsPrefixes?.some((prefix) => isUnder(p, prefix)) ?? false),
    })),
    ...CUSTOMER_SERVICE_ITEMS.map((i) => ({
      group: 'Service & Compensation',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: [COMPLAINTS_SCREEN],
      isActive: (p: string) => p === i.to,
    })),
    ...LOYALTY_ITEMS.map((i) => ({
      group: 'Loyalty Programme',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: [LOYALTY_SCREENS[i.to]],
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...CARGO_ITEMS.map((i) => ({
      group: 'Cargo & Air Freight',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: screensOf(i.to),
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...BAGGAGE_ITEMS.map((i) => ({
      group: 'Lost & Found Baggage',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: i.screens,
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...CATERING_ITEMS.map((i) => ({
      group: 'Onboard Products',
      label: i.label,
      icon: i.icon,
      to: i.to,
      screens: screensOf(i.to),
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...fromNavItems('Payments & Refunds', PAYMENTS_ITEMS, (item) =>
      PAYMENT_SCREENS[item.to] ? [PAYMENT_SCREENS[item.to]] : screensOf(item.to),
    ),
    ...GROUPS.flatMap((g) => fromNavItems(g.label, g.items)),
    ...fromNavItems('Reports', [BI_ITEM], () => BI_SCREENS),
    ...fromNavItems('Reports', [REPORTS_ITEM], () => ROBOT_REPORTS_SCREENS),
  ]
}

/** Every sidebar link, built once: the lists it reads are constants. The sidebar, its search and the route guard all read it. */
export const NAV_ENTRIES = buildNavEntries()
