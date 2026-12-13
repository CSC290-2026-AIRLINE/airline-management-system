import { MENU_SCREENS, SELF_REGISTER_SCREENS } from './self-register'

describe('self-registered screens', () => {
  it('has no duplicate screen codes', () => {
    const codes = SELF_REGISTER_SCREENS.map((s) => s.code)
    expect(new Set(codes).size).toBe(codes.length)
  })

  it('names each menu screen f<feature>.<snake_name>, matching its feature number', () => {
    for (const screen of MENU_SCREENS) {
      expect(screen.code).toMatch(/^f\d+\.[a-z_]+$/)
      expect(screen.code.split('.')[0].replace(/^f0?/, '')).toBe(screen.feature_no)
      expect(screen.kind).toBe('assignable')
    }
  })
})
