import { createFileRoute } from '@tanstack/react-router'
import { AppShell } from '@staff-web/features/admin-console/AppShell'
import { RequireStaff } from '@staff-web/features/admin-console/components/RequireStaff'
import { validateBiSearch } from '@staff-web/features/bi-dashboards/hooks/useAppliedFilters'
import { BiLayout } from '@staff-web/features/bi-dashboards/pages/BiLayout'

/**
 * The Business intelligence pages, inside the main staff sidebar like every other feature. Each view is a child route.
 * The applied filters are search params here, so every view shares them.
 */
export const Route = createFileRoute('/_authenticated/bi')({
  validateSearch: validateBiSearch,
  component: BiRoute,
})

function BiRoute() {
  return (
    <RequireStaff>
      <AppShell>
        <BiLayout />
      </AppShell>
    </RequireStaff>
  )
}
