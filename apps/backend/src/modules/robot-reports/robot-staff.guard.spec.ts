import { ForbiddenException, UnauthorizedException } from '@nestjs/common'
import type { ExecutionContext } from '@nestjs/common'
import { GUARDS_METADATA } from '@nestjs/common/constants'
import { RobotReportsController } from './robot-reports.controller'
import { ROBOT_REPORTS_SCREEN, RobotStaffGuard } from './robot-staff.guard'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/modules/admin-console/admin-console.service', () => ({ AdminConsoleService: class {} }))
jest.mock('./robot-reports.service', () => ({ RobotReportsService: class {} }))

function setup(user?: { id: string; email: string }, screens: string[] = [ROBOT_REPORTS_SCREEN]) {
  const findFirst = jest.fn().mockResolvedValue({ id: 'staff' })
  const getMyScreens = jest.fn().mockResolvedValue({ screen_codes: screens, provisioned: true, role: null })
  const guard = new RobotStaffGuard({ staff: { findFirst } } as never, { getMyScreens } as never)
  const context = { switchToHttp: () => ({ getRequest: () => ({ user }) }) } as unknown as ExecutionContext
  return { guard, context, findFirst, getMyScreens }
}

const STAFF = { id: 'user', email: 'staff@example.test' }

describe('RobotStaffGuard', () => {
  it('protects every report route', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, RobotReportsController)).toContain(RobotStaffGuard)
  })

  it('asks for the F16 screen the staff page checks', () => {
    expect(ROBOT_REPORTS_SCREEN).toBe('f16.reports')
  })

  it('requires authentication', async () => {
    const { guard, context, findFirst } = setup()

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException)
    expect(findFirst).not.toHaveBeenCalled()
  })

  it('refuses a customer or inactive staff, and looks no further', async () => {
    const { guard, context, findFirst, getMyScreens } = setup(STAFF)
    findFirst.mockResolvedValue(null)

    await expect(guard.canActivate(context)).rejects.toThrow('STAFF_REQUIRED')
    expect(findFirst).toHaveBeenCalledWith({
      where: { user_id: 'user', deleted_at: null, user: { type: 'staff', disabled_at: null, deleted_at: null } },
      select: { id: true },
    })
    expect(getMyScreens).not.toHaveBeenCalled()
  })

  it('refuses staff whose role does not hold the screen', async () => {
    const { guard, context } = setup(STAFF, ['f14.operations', 'f06.gate'])

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('lets staff whose role holds the screen in', async () => {
    const { guard, context, getMyScreens } = setup(STAFF)

    await expect(guard.canActivate(context)).resolves.toBe(true)
    expect(getMyScreens).toHaveBeenCalledWith('user')
  })
})
