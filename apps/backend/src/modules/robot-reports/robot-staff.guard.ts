import { CanActivate, ExecutionContext, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import type { AuthenticatedUser } from '@backend/auth/guards/jwt-auth.guard'
import { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'

/** Feature 16's staff screen, given to roles through Feature 15's Role access. The staff-web page checks the same code. */
export const ROBOT_REPORTS_SCREEN = 'f16.reports'

/**
 * The reports are for active staff whose role holds `f16.reports` (Feature 15's `GET /me/screens` policy, so admin roles
 * see it too). Refuses with 403 `STAFF_REQUIRED` for a customer or inactive staff and `FORBIDDEN` for a missing screen.
 */
@Injectable()
export class RobotStaffGuard implements CanActivate {
  constructor(
    private readonly db: DbService,
    private readonly admin: AdminConsoleService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const { user } = context.switchToHttp().getRequest<{ user?: AuthenticatedUser }>()
    if (!user) throw new UnauthorizedException()
    const staff = await this.db.staff.findFirst({
      where: { user_id: user.id, deleted_at: null, user: { type: 'staff', disabled_at: null, deleted_at: null } },
      select: { id: true },
    })
    if (!staff) throw new ForbiddenException('STAFF_REQUIRED')

    const { screen_codes } = await this.admin.getMyScreens(user.id)
    if (!screen_codes.includes(ROBOT_REPORTS_SCREEN)) throw new ForbiddenException('FORBIDDEN')
    return true
  }
}
