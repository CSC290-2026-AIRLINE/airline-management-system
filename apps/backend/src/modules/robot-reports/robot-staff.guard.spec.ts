import { UnauthorizedException } from '@nestjs/common'
import type { ExecutionContext } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { REQUIRE_SCREEN_KEY, ScreenAccessGuard } from '@backend/modules/admin-console/guards/screen-access.guard'
import { RobotReportsController } from './robot-reports.controller'
import { ROBOT_REPORTS_SCREEN } from './robot-reports.screens'
import { RobotStaffGuard } from './robot-staff.guard'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/modules/admin-console/audit/audit.service', () => ({ AuditService: class {} }))
jest.mock('./robot-reports.service', () => ({ RobotReportsService: class {} }))

function setup(user?: { id: string; email: string }) {
  const findFirst = jest.fn().mockResolvedValue({ id: 'staff' })
  const guard = new RobotStaffGuard({ staff: { findFirst } } as never)
  const context = { switchToHttp: () => ({ getRequest: () => ({ user }) }) } as unknown as ExecutionContext
  return { guard, context, findFirst }
}

const STAFF = { id: 'user', email: 'staff@example.test' }

describe('the report routes', () => {
  it('are guarded by the staff check and by Role access', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, RobotReportsController)).toEqual(
      expect.arrayContaining([RobotStaffGuard, ScreenAccessGuard]),
    )
  })

  it('ask for the F16 screen the staff page checks', () => {
    expect(ROBOT_REPORTS_SCREEN).toBe('f16.reports')
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, RobotReportsController)).toEqual([ROBOT_REPORTS_SCREEN])
  })
})

describe('RobotStaffGuard', () => {
  it('requires authentication', async () => {
    const { guard, context, findFirst } = setup()

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException)
    expect(findFirst).not.toHaveBeenCalled()
  })

  it('refuses a customer or inactive staff', async () => {
    const { guard, context, findFirst } = setup(STAFF)
    findFirst.mockResolvedValue(null)

    await expect(guard.canActivate(context)).rejects.toThrow('STAFF_REQUIRED')
    expect(findFirst).toHaveBeenCalledWith({
      where: { user_id: 'user', deleted_at: null, user: { type: 'staff', disabled_at: null, deleted_at: null } },
      select: { id: true },
    })
  })

  it('lets active staff in; the screen is checked by @RequireScreen', async () => {
    const { guard, context } = setup(STAFF)

    await expect(guard.canActivate(context)).resolves.toBe(true)
  })
})
