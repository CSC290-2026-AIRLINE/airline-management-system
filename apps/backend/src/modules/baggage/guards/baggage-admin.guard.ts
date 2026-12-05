import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common'
import type { Request } from 'express'
import { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import { AdminConsoleService } from '@backend/modules/admin-console/admin-console.service'
import { BAGGAGE_SETTINGS_SCREEN } from '../baggage.screens'
import { AUDIT_SOURCE_FEATURE } from '../common/baggage.constants'
import { baggageAuditActor, type BaggageStaff } from './baggage-staff.guard'

type AdminRequest = Request & { baggageStaff?: BaggageStaff }

/**
 * Feature 10 settings routes (spec guard "B (admin)"). Runs AFTER BaggageStaffGuard, which has already resolved an
 * active staff member; this guard then requires their role to hold the `f10.baggage_settings` screen (Feature 15's Role
 * access; admin roles hold every screen, so by default only they pass). Others are refused with 403, and the refusal is
 * written to audit_log.
 */
@Injectable()
export class BaggageAdminGuard implements CanActivate {
  constructor(
    private readonly admin: AdminConsoleService,
    private readonly audit: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<AdminRequest>()
    const staff = req.baggageStaff

    // Misconfiguration (BaggageStaffGuard did not run first): fail closed.
    if (!staff) {
      throw new ForbiddenException('Staff account required')
    }

    const { screen_codes } = await this.admin.getMyScreens(staff.id)
    if (screen_codes.includes(BAGGAGE_SETTINGS_SCREEN)) {
      return true
    }

    const path = (req.originalUrl ?? req.url ?? '').split('?')[0]
    // Never throws; the refusal stands either way.
    await this.audit.recordAccessDenied(baggageAuditActor(staff), {
      sourceFeature: AUDIT_SOURCE_FEATURE,
      entityType: 'screen',
      entityId: BAGGAGE_SETTINGS_SCREEN,
      summary: `Denied access to baggage settings (${req.method} ${path})`,
      reason: `The role ${staff.roleCode} does not hold the baggage settings screen (${BAGGAGE_SETTINGS_SCREEN}).`,
    })
    throw new ForbiddenException('Baggage settings screen required')
  }
}
