import { Badge } from '@staff-web/components/ui/badge'
import { Button } from '@staff-web/components/ui/button'
import { Card } from '@staff-web/components/ui/card'
import { Skeleton } from '@staff-web/components/ui/skeleton'

/**
 * Loading, empty and error states for the Reports & Analytics screen.
 *
 * The status pill lives inside the period toolbar and the filter row, so the layout does not move when a request
 * fails or comes back empty.
 */

interface ReportsStatusPillProps {
  /** The API error, when the request failed. */
  error: string | null
  /** True when the API answered but there is nothing to show. */
  isEmpty: boolean
  onRetry: () => void
}

export function ReportsStatusPill({ error, isEmpty, onRetry }: ReportsStatusPillProps) {
  if (error) {
    return (
      <Badge variant="outline" role="alert" title={error} className="h-7 gap-2 border-destructive/40 pr-1 text-destructive">
        <span aria-hidden="true" className="size-1.5 rounded-full bg-destructive" />
        Could not load
        <Button type="button" variant="outline" size="xs" className="h-5 rounded-full px-2" onClick={onRetry}>
          Retry
        </Button>
      </Badge>
    )
  }

  if (isEmpty) {
    return (
      <Badge variant="secondary" className="h-7 gap-2 pr-1 font-normal text-muted-foreground">
        No sessions
        <Button type="button" variant="outline" size="xs" className="h-5 rounded-full px-2" onClick={onRetry}>
          Refresh
        </Button>
      </Badge>
    )
  }

  return null
}

/** Placeholder shown while the first request is in flight. */
export function ReportsSkeleton() {
  return (
    <div className="flex flex-col gap-6" aria-busy="true" aria-live="polite">
      <span className="sr-only">Loading reports…</span>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
        {[0, 1, 2, 3].map((index) => (
          <Skeleton key={index} className="h-[104px] w-full rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-9 w-full max-w-md" aria-hidden="true" />
      <Card className="gap-3 px-5 py-4 shadow-none" aria-hidden="true">
        <Skeleton className="h-5 w-40" />
        <Skeleton className="h-[236px] w-full" />
      </Card>
      <Skeleton className="h-64 w-full rounded-xl" aria-hidden="true" />
    </div>
  )
}
