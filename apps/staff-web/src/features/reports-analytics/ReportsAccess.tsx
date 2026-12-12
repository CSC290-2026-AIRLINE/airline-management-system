import { Skeleton } from '@staff-web/components/ui/skeleton'
import { useAppAuth } from '@staff-web/auth/AuthProvider'
import { NoAccessScreen } from '@staff-web/features/admin-console/components/NoAccessScreen'
import { StaffNotProvisionedScreen } from '@staff-web/features/admin-console/components/StaffNotProvisionedScreen'
import { useScreenAccess } from '@staff-web/features/admin-console/hooks/useScreenAccess'
import { ReportsAnalyticsPage } from './ReportsAnalyticsPage'

/** The F15 screen code of the page; the backend registers it with the admin console on boot (`modules/robot-reports`). */
export const REPORTS_SCREEN = 'f16.reports'

/**
 * Opens Reports & Analytics only for a role that holds the `f16.reports` screen (Feature 15's Role access). Hiding the
 * page is not the protection: the reports API checks the same screen.
 */
export function ReportsAccess() {
  const auth = useAppAuth()
  const access = useScreenAccess()

  if (access.loading) {
    return (
      <div className="flex flex-col gap-3 p-6" aria-busy="true">
        <span className="sr-only">Checking your access…</span>
        <Skeleton className="h-8 w-64" />
        <Skeleton className="h-4 w-full max-w-xl" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  }
  if (access.provisioned === false) return <StaffNotProvisionedScreen email={auth.user?.email} />
  if (access.error) {
    return (
      <p className="p-6 text-sm text-destructive" role="alert">
        Could not check your access ({access.error}). Reload the page to try again.
      </p>
    )
  }
  if (!access.canOpen(REPORTS_SCREEN))
    return <NoAccessScreen screenName="Reports & Analytics" roleName={access.role?.name} recorded={false} />
  return <ReportsAnalyticsPage />
}
