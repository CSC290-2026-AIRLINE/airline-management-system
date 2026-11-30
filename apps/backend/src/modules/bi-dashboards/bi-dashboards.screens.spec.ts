import { BI_FINANCE_SCREEN, BI_OPERATIONS_SCREEN, F14_SCREENS } from './bi-dashboards.screens'

describe('F14_SCREENS', () => {
  it('lists both BI screens as assignable, so the seed and Role access can grant them', () => {
    expect(F14_SCREENS.map((s) => [s.code, s.kind, s.feature_no])).toEqual([
      [BI_OPERATIONS_SCREEN, 'assignable', '14'],
      [BI_FINANCE_SCREEN, 'assignable', '14'],
    ])
  })
})
