import type { ReactNode } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { useScreenAccess } from '../hooks/useScreenAccess'
import { NAV_ENTRIES } from '../nav-entries'
import { screensForPath } from '../nav-search'
import { NoAccessScreen } from './NoAccessScreen'
import { RefusalScreen } from './RefusalScreen'

/**
 * Keeps a staff page closed to a role that does not hold its screen. Wraps every signed-in page: it finds the page's screens
 * from the sidebar's own entries (so the menu and the guard cannot disagree) and shows `NoAccessScreen` instead of the page
 * when the role holds none of them. A page the menu does not list is not guarded here.
 *
 * This is the same check the sidebar makes, one step later, so a role cannot open a hidden page by typing its address. It is
 * not access control: the API has to refuse the calls too. As in `RequireStaff`, a failed access check does not lock anyone
 * out, and an account that is not provisioned is left to the page's own `RequireStaff`.
 */
export function RouteScreenGuard({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const { loading, error, provisioned, codes, role } = useScreenAccess()
  const needed = screensForPath(NAV_ENTRIES, pathname)

  if (!needed) return <>{children}</>
  if (loading) return <p className="p-6 text-sm text-muted-foreground">Checking your access…</p>
  if (error || provisioned !== true) return <>{children}</>
  if (needed.screens.some((code) => codes.includes(code))) return <>{children}</>
  return (
    <RefusalScreen>
      {/* Nothing is written to the audit log from here, so the card does not claim the attempt was recorded. */}
      <NoAccessScreen screenName={needed.name} roleName={role?.name} recorded={false} />
    </RefusalScreen>
  )
}
