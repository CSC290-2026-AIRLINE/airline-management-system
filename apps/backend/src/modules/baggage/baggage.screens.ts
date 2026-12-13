import type { SelfRegisterScreen } from '@backend/modules/admin-console/dto/admin-console.types'

/** The baggage desk: every `/staff/*` baggage route and the four staff-web pages under `/baggage/*`. */
export const BAGGAGE_DESK_SCREEN = 'f10.baggage'
/** Baggage settings (`/staff/baggage-settings`). Admin roles hold every screen, so only they have it until a role is given it. */
export const BAGGAGE_SETTINGS_SCREEN = 'f10.baggage_settings'

/**
 * Screens Feature 10 registers with the admin console on boot. They are `assignable`, so an admin gives them to roles on
 * Role access (Feature 15) instead of Feature 10 checking fixed role codes. The desk code matches `BAGGAGE_ITEMS` in
 * staff-web `nav-items.ts`.
 */
export const F10_SCREENS: SelfRegisterScreen[] = [
  { code: BAGGAGE_DESK_SCREEN, name: 'Lost & found baggage', kind: 'assignable', feature_no: '10' },
  { code: BAGGAGE_SETTINGS_SCREEN, name: 'Baggage settings', kind: 'assignable', feature_no: '10' },
]
