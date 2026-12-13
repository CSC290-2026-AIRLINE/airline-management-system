import { Navigate } from '@tanstack/react-router'
import { LockKeyhole } from 'lucide-react'
import { useScreenAccess } from '../hooks/useScreenAccess'
import { NAV_ENTRIES } from '../nav-entries'
import { visibleEntries } from '../nav-search'
import { RefusalScreen } from './RefusalScreen'
import { StaffNotProvisionedScreen } from './StaffNotProvisionedScreen'
import { StatusCard } from './StatusCard'
import type { LinkTo } from './SidebarSearch'

/** Where the codes could not be loaded, so there is no telling what the role may open: the page everyone used to land on. */
const FALLBACK = '/customer-search'

/**
 * The staff home (`/home`). Sends the signed-in person to the first page their role can open, in the sidebar's order, so
 * nobody lands on a page they are refused. Sign-in, `/` and the no-access card's "Go to Home" all come here.
 */
export function HomeRedirect() {
  const { loading, error, provisioned, codes } = useScreenAccess()

  if (loading) return <p className="p-6 text-sm text-muted-foreground">Checking your access…</p>
  if (provisioned === false) {
    return (
      <RefusalScreen>
        <StaffNotProvisionedScreen />
      </RefusalScreen>
    )
  }
  if (error) return <Navigate to={FALLBACK} replace />

  const first = visibleEntries(NAV_ENTRIES, codes)[0]
  if (!first) {
    return (
      <RefusalScreen>
        <StatusCard
          icon={<LockKeyhole className="size-7.5" strokeWidth={1.8} />}
          title="No pages are assigned to your role yet"
          body="Your account works, but its role doesn't include any screens. Ask an Admin to give it access."
          badgeKey="NO_SCREENS"
          action={{ label: 'Back to sign in', href: '/login' }}
        />
      </RefusalScreen>
    )
  }
  return <Navigate to={first.to as LinkTo} search={first.search as never} replace />
}
