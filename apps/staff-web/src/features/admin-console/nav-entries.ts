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
  type NavItem,
} from './nav-items'
import { isUnder, type NavEntry } from './nav-search'

/** Same rule `LinkedItem` uses: lit on its own path or anything under its `activePrefix`. */
function fromNavItems(group: string, items: readonly (NavItem & { to: NonNullable<NavItem['to']> })[]): NavEntry[] {
  return items.map((item) => ({
    group,
    label: item.label,
    icon: item.icon,
    to: item.to,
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
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...PRICING_ITEMS.map((i) => ({
      group: 'Pricing & Fare Rules',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => p === i.to,
    })),
    ...CREW_ITEMS.map((i) => ({
      group: 'Crew & Rostering',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => i.match.some((path) => isUnder(p, path)),
    })),
    ...CHECKIN_ITEMS.map((i) => ({
      group: 'Check-in & Boarding',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => p.startsWith(i.to),
    })),
    ...FLIGHT_SCHEDULING_ITEMS.map((i) => ({
      group: 'Flight Scheduling',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => p === i.to || (i.ownsPrefixes?.some((prefix) => isUnder(p, prefix)) ?? false),
    })),
    ...CUSTOMER_SERVICE_ITEMS.map((i) => ({
      group: 'Service & Compensation',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => p === i.to,
    })),
    ...LOYALTY_ITEMS.map((i) => ({
      group: 'Loyalty Programme',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...CARGO_ITEMS.map((i) => ({
      group: 'Cargo & Air Freight',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...BAGGAGE_ITEMS.map((i) => ({
      group: 'Lost & Found Baggage',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...CATERING_ITEMS.map((i) => ({
      group: 'Onboard Products',
      label: i.label,
      icon: i.icon,
      to: i.to,
      isActive: (p: string) => isUnder(p, i.to),
    })),
    ...fromNavItems('Payments & Refunds', PAYMENTS_ITEMS),
    ...GROUPS.flatMap((g) => fromNavItems(g.label, g.items)),
    ...fromNavItems('Reports', [BI_ITEM]),
  ]
}
