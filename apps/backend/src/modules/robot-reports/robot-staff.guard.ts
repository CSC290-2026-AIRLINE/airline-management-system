import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'

/**
 * Lets a request through only when the token's user (set by the global JwtAuthGuard) has an active staff account; refuses
 * with 403 `STAFF_REQUIRED` otherwise. Which staff may read the reports is Role access's call: the controller's
 * `@RequireScreen('f16.reports')` checks the role's screen and writes a refusal to the audit log.
 */
@Injectable()
export class RobotStaffGuard implements CanActivate {
  constructor(private readonly db: DbService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { user } = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>()
    if (!user) throw new UnauthorizedException()
    const staff = await this.db.staff.findFirst({
      where: { user_id: user.id, deleted_at: null, user: { type: 'staff', disabled_at: null, deleted_at: null } },
      select: { id: true },
    })
    if (!staff) throw new ForbiddenException('STAFF_REQUIRED')
    return true
  }
}
