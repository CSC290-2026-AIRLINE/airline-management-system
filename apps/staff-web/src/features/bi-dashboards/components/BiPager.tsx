import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@staff-web/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@staff-web/components/ui/toggle-group'
import type { ListMode } from '../hooks/usePager'
import { formatCount } from '../lib-format'

interface BiPagerProps {
  /** The page shown, counting from 0. */
  page: number
  pageSize: number
  /** Every row the list has, not just this page. */
  total: number
  onPage: (page: number) => void
  mode: ListMode
  onMode: (mode: ListMode) => void
  /** What the rows are, for the count ("flights"). */
  itemName: string
  /** Greys the buttons while the next page loads. */
  busy?: boolean
  /** The most rows "Show all" can hold, when the list comes from the server; the rest is in the CSV export. */
  allCap?: number
}

/**
 * "11–20 of 888 flights" with Previous and Next, and a switch to "Show all". Shows nothing when everything fits on one
 * page. In "Show all" the rows sit in a scrolling box, so the page stays short either way.
 */
export function BiPager({ page, pageSize, total, onPage, mode, onMode, itemName, busy = false, allCap }: BiPagerProps) {
  if (total <= pageSize) return null
  const pageCount = Math.ceil(total / pageSize)
  const first = page * pageSize + 1
  const last = Math.min(total, (page + 1) * pageSize)
  const capped = allCap !== undefined && total > allCap
  return (
    <nav
      aria-label={`${itemName} pages`}
      className="mt-3 grid items-center gap-x-3 gap-y-2 text-xs sm:grid-cols-[1fr_auto_1fr] print:hidden"
    >
      <p className="m-0 text-muted-foreground" aria-live="polite">
        {mode === 'pages'
          ? `${formatCount(first)}–${formatCount(last)} of ${formatCount(total)} ${itemName}`
          : capped
            ? `First ${formatCount(allCap)} of ${formatCount(total)} ${itemName}. Export CSV for all of them.`
            : `All ${formatCount(total)} ${itemName}`}
      </p>
      {/* The page controls sit in the middle; in Show all there are none, so the column is empty. */}
      <div className="flex items-center justify-center gap-2 sm:col-start-2">
        {mode === 'pages' && (
          <>
            <Button type="button" variant="outline" size="sm" disabled={busy || page === 0} onClick={() => onPage(page - 1)}>
              <ChevronLeft aria-hidden="true" />
              Previous
            </Button>
            <span className="text-muted-foreground">
              Page {formatCount(page + 1)} of {formatCount(pageCount)}
            </span>
            <Button type="button" variant="outline" size="sm" disabled={busy || page >= pageCount - 1} onClick={() => onPage(page + 1)}>
              Next
              <ChevronRight aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        className="sm:col-start-3 sm:justify-self-end"
        aria-label={`Show ${itemName} by`}
        value={mode}
        onValueChange={(next) => next && onMode(next as ListMode)}
      >
        <ToggleGroupItem value="pages" className="px-3 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
          Pages
        </ToggleGroupItem>
        <ToggleGroupItem value="all" className="px-3 data-[state=on]:bg-primary data-[state=on]:text-primary-foreground">
          Show all
        </ToggleGroupItem>
      </ToggleGroup>
    </nav>
  )
}
