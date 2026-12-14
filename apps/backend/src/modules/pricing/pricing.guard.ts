import { type CanActivate, type ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common'
import type { Request } from 'express'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { DbService } from '@backend/db/db.service'
import { staffIdFor } from './pricing.staff'

/**
 * Lets only a signed-in staff member through: 401 without a user, 403 for a user with no live staff row (a customer token).
 * The global JwtAuthGuard only proves the token is valid, so every staff-only F4 controller carries this guard.
 * It checks staff, not roles: staff roles are not enforced in this repo yet.
 */
@Injectable()
export class PricingStaffGuard implements CanActivate {
  constructor(private readonly db: DbService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request & { user?: AuthenticatedUser }>()
    if (!req.user) throw new UnauthorizedException()
    await staffIdFor(this.db, req.user.id)
    return true
  }
}
