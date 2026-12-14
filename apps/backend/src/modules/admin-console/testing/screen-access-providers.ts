import { DbService } from '@backend/db/db.service'
import { AuditService } from '../audit/audit.service'

/**
 * Test doubles for a module whose controller carries `@RequireScreen`.
 *
 * Feature 15's `ScreenAccessGuard` asks the database for the caller's staff row and for the screen's grant, and writes a
 * refusal to the audit log. A feature's own spec is about the feature, not about who may call it, so these doubles
 * answer "this caller may open this screen" and let the spec test what it came to test.
 *
 *   providers: [...screenAccessProviders(), ...]
 *
 * A spec that already provides its own `DbService` takes the two halves instead:
 *
 *   { provide: DbService, useValue: { ...db, ...screenAccessDb() } },
 *   { provide: AuditService, useValue: screenAccessAudit() },
 *
 * The guard itself is not stubbed: it runs for real, so a spec that wants to see the refusal can make
 * `role_screen.findUnique` answer `null` instead.
 */

/** The database reads the guard makes: the caller's staff row, the screen, and the grant for it. */
export function screenAccessDb(roleCode = 'ops') {
  return {
    staff: {
      findFirst: () => Promise.resolve({ id: 'staff-1', role_id: 'role-1', role: { code: roleCode, is_admin: false } }),
    },
    screen: {
      findUnique: () => Promise.resolve({ id: 'screen-1', kind: 'assignable', is_active: true }),
    },
    role_screen: {
      findUnique: () => Promise.resolve({ screen_id: 'screen-1' }),
    },
  }
}

/** The audit writer the guard uses to record a refusal. */
export function screenAccessAudit(roleCode = 'ops') {
  return {
    resolveActor: () => Promise.resolve({ type: 'staff', id: 'user-1', role: roleCode }),
    recordAccessDenied: () => Promise.resolve(true),
  }
}

/** Both providers, for a spec that has no database of its own. */
export function screenAccessProviders(roleCode = 'ops') {
  return [
    { provide: DbService, useValue: screenAccessDb(roleCode) },
    { provide: AuditService, useValue: screenAccessAudit(roleCode) },
  ]
}
