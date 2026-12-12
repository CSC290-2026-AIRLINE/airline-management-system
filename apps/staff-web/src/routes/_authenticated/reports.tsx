import { createFileRoute } from '@tanstack/react-router'
import { AppShell } from '@staff-web/features/admin-console/AppShell'
import { RequireStaff } from '@staff-web/features/admin-console/components/RequireStaff'
import { ReportsAccess } from '@staff-web/features/reports-analytics/ReportsAccess'

/** Reports & Analytics (F16): the airport robot's usage, inside the main staff sidebar. Access comes from the `f16.reports` screen. */
export const Route = createFileRoute('/_authenticated/reports')({
  component: ReportsRoute,
})

function ReportsRoute() {
  return (
    <RequireStaff>
      <AppShell>
        <ReportsAccess />
      </AppShell>
    </RequireStaff>
  )
}
