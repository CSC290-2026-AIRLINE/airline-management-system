import { ForbiddenException, type ExecutionContext } from '@nestjs/common'
import type { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import type { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'
import { BaggageAdminGuard } from './baggage-admin.guard'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/modules/admin-console/admin-console.service', () => ({ AdminConsoleService: class {} }))
jest.mock('@backend/modules/admin-console/audit/audit.service', () => ({
  AuditService: class {
    static staffActor(p: { id: string; roleCode: string | null }) {
      return { type: 'staff', id: p.id, role: p.roleCode }
    }
  },
}))

function contextFor(req: Record<string, unknown>): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext
}

/** `screens` is what Feature 15's Role access gives the role (admin roles get every screen; none once the staff row is gone). */
function makeGuard(screens: string[]) {
  const admin = { getMyScreens: jest.fn().mockResolvedValue({ screen_codes: screens, provisioned: screens.length > 0, role: null }) }
  const audit = { recordAccessDenied: jest.fn().mockResolvedValue(true) }
  return { guard: new BaggageAdminGuard(admin as unknown as AdminConsoleService, audit as unknown as AuditService), admin, audit }
}

const staffOn = (roleCode: string) => ({
  method: 'PUT',
  originalUrl: '/api/staff/baggage-settings?x=1',
  baggageStaff: { id: 'user-1', email: 'a@flython.example', staffId: 'staff-1', roleCode },
})

describe('BaggageAdminGuard', () => {
  it('lets a role holding f10.baggage_settings through, checking the user BaggageStaffGuard resolved', async () => {
    const { guard, admin, audit } = makeGuard(['f10.baggage', 'f10.baggage_settings'])

    await expect(guard.canActivate(contextFor(staffOn('admin')))).resolves.toBe(true)
    expect(admin.getMyScreens).toHaveBeenCalledWith('user-1')
    expect(audit.recordAccessDenied).not.toHaveBeenCalled()
  })

  it('refuses baggage desk staff without the settings screen with 403 and audits the refusal', async () => {
    const { guard, audit } = makeGuard(['f10.baggage'])

    await expect(guard.canActivate(contextFor(staffOn('baggage')))).rejects.toBeInstanceOf(ForbiddenException)
    expect(audit.recordAccessDenied).toHaveBeenCalledWith(
      { type: 'staff', id: 'user-1', role: 'baggage' },
      expect.objectContaining({
        sourceFeature: '10',
        entityType: 'screen',
        entityId: 'f10.baggage_settings',
        summary: 'Denied access to baggage settings (PUT /api/staff/baggage-settings)',
      }),
    )
  })

  it('refuses when the staff row is gone (deleted since sign-in)', async () => {
    const { guard } = makeGuard([])

    await expect(guard.canActivate(contextFor(staffOn('admin')))).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('fails closed without querying when BaggageStaffGuard did not run first', async () => {
    const { guard, admin, audit } = makeGuard(['f10.baggage_settings'])

    await expect(guard.canActivate(contextFor({ method: 'GET', url: '/api/staff/baggage-settings' }))).rejects.toBeInstanceOf(
      ForbiddenException,
    )
    expect(admin.getMyScreens).not.toHaveBeenCalled()
    expect(audit.recordAccessDenied).not.toHaveBeenCalled()
  })
})
