import { ForbiddenException, UnauthorizedException, type ExecutionContext } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'
import { PricingStaffGuard } from './pricing.guard'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

function contextFor(user?: { id: string; email: string }): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => ({ user }) }) } as unknown as ExecutionContext
}

function guardWith(staff: { id: string } | null) {
  const findFirst = jest.fn().mockResolvedValue(staff)
  return { guard: new PricingStaffGuard({ staff: { findFirst } } as unknown as DbService), findFirst }
}

describe('PricingStaffGuard', () => {
  it('lets a staff member through', async () => {
    const { guard, findFirst } = guardWith({ id: 'staff-1' })
    await expect(guard.canActivate(contextFor({ id: 'user-1', email: 's@example.com' }))).resolves.toBe(true)
    expect(findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { user_id: 'user-1', deleted_at: null } }))
  })

  it('refuses a signed-in customer with 403', async () => {
    const { guard } = guardWith(null)
    await expect(guard.canActivate(contextFor({ id: 'customer-1', email: 'c@example.com' }))).rejects.toBeInstanceOf(ForbiddenException)
  })

  it('refuses a request with no user with 401', async () => {
    const { guard } = guardWith({ id: 'staff-1' })
    await expect(guard.canActivate(contextFor())).rejects.toBeInstanceOf(UnauthorizedException)
  })
})
