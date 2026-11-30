import type { SelfRegisterScreen } from '@backend/modules/admin-console/dto/admin-console.types'

/** Feature 14's two screens, given to roles through Feature 15's Role access. */
export const BI_OPERATIONS_SCREEN = 'f14.operations'
export const BI_FINANCE_SCREEN = 'f14.finance'

/** The screens Feature 14 registers with the admin console on boot. The seed grants them to the ops and finance roles. */
export const F14_SCREENS: SelfRegisterScreen[] = [
  { code: BI_OPERATIONS_SCREEN, name: 'BI operations dashboard', kind: 'assignable', feature_no: '14' },
  { code: BI_FINANCE_SCREEN, name: 'BI financial report', kind: 'assignable', feature_no: '14' },
]
