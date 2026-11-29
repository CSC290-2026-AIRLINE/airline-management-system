import type { ReactNode } from 'react'
import { NoAccessScreen } from '@staff-web/features/admin-console/components/NoAccessScreen'
import { useScreenAccess } from '@staff-web/features/admin-console/hooks/useScreenAccess'
import { BAGGAGE_DESK_SCREEN } from '@staff-web/features/admin-console/nav-items'
import { BaggageDeskContext, useBaggageDesk } from './hooks/useBaggageDesk'

/**
 * The page column of the Feature 10 staff screens. The sidebar is the global one (`AppShell`), provided by the `/baggage`
 * layout route, like every other workspace. The desk (simulation clock and the caller's role) is read once here and
 * shared with the pages. The pages open only for a role that holds the `f10.baggage` screen (Feature 15 Role access);
 * the API checks the same screen, so hiding the pages is not the protection, and a failed access check shows them.
 */
export function BaggageLayout({ children }: { children: ReactNode }) {
  const desk = useBaggageDesk()
  const access = useScreenAccess()
  const denied = !access.loading && !access.error && !access.canOpen(BAGGAGE_DESK_SCREEN)

  return (
    <BaggageDeskContext.Provider value={desk}>
      <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 p-4 tracking-normal text-foreground md:p-6 lg:p-8">
        {access.loading ? (
          <p className="text-sm text-muted-foreground">Checking your access…</p>
        ) : denied ? (
          <NoAccessScreen screenName="Lost & found baggage" roleName={access.role?.name} />
        ) : (
          children
        )}
      </div>
    </BaggageDeskContext.Provider>
  )
}
