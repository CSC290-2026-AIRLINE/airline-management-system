import { RobotReportsModule } from './robot-reports.module'
import { F16_SCREENS } from './robot-reports.screens'

// The generated Prisma client and the admin console's own dependencies are ESM only; the module only calls one method.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/modules/admin-console/admin-console.module', () => ({ AdminConsoleModule: class {} }))
jest.mock('@backend/modules/admin-console/admin-console.service', () => ({ AdminConsoleService: class {} }))
jest.mock('./robot-reports.service', () => ({ RobotReportsService: class {} }))
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }))

describe('RobotReportsModule', () => {
  it('registers the F16 reports screen with the admin console on boot', async () => {
    const registerSelfScreens = jest.fn().mockResolvedValue(undefined)

    await new RobotReportsModule({ registerSelfScreens } as never).onModuleInit()

    expect(registerSelfScreens).toHaveBeenCalledWith(F16_SCREENS)
  })

  it('keeps every F16 screen under the f16. prefix, so a boot sync never touches another feature', () => {
    expect(F16_SCREENS.length).toBeGreaterThan(0)
    for (const screen of F16_SCREENS) {
      expect(screen.code.startsWith('f16.')).toBe(true)
      expect(screen.kind).toBe('assignable')
      expect(screen.feature_no).toBe('16')
    }
    expect(new Set(F16_SCREENS.map((screen) => screen.code)).size).toBe(F16_SCREENS.length)
  })
})
