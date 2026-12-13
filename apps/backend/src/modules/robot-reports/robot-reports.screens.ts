import type { SelfRegisterScreen } from '@backend/modules/admin-console/dto/admin-console.types'

/** Feature 16's staff screen, given to roles through Feature 15's Role access. The staff-web page checks the same code. */
export const ROBOT_REPORTS_SCREEN = 'f16.reports'

/**
 * The staff screen of Feature 16 (Reports & Analytics, the airport robot's usage), registered with the admin console on
 * boot. It is `assignable`, so it shows up as a tickable row under "16" in Role access; the code matches `REPORTS_SCREEN`
 * in staff-web `features/reports-analytics/ReportsAccess.tsx`.
 */
export const F16_SCREENS: SelfRegisterScreen[] = [
  { code: ROBOT_REPORTS_SCREEN, name: 'Robot reports', kind: 'assignable', feature_no: '16' },
]
