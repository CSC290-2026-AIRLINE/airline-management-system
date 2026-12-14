import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@staff-web/components/ui/button'
import { formatCount } from '../lib-format'

interface BiPagerProps {
  /** The page shown, counting from 0. */
  page: number
  pageSize: number
  /** Every row the list has, not just this page. */
  total: number
  onPage: (page: number) => void
  /** What the rows are, for the count ("flights"). */
  itemName: string
  /** Greys the buttons while the next page loads. */
  busy?: boolean
}

/** "11–20 of 888 flights" with Previous and Next. Shows nothing when everything fits on one page. */
export function BiPager({ page, pageSize, total, onPage, itemName, busy = false }: BiPagerProps) {
  if (total <= pageSize) return null
  const pageCount = Math.ceil(total / pageSize)
  const first = page * pageSize + 1
  const last = Math.min(total, (page + 1) * pageSize)
  return (
    <nav aria-label={`${itemName} pages`} className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs print:hidden">
      <p className="m-0 text-muted-foreground" aria-live="polite">
        {formatCount(first)}–{formatCount(last)} of {formatCount(total)} {itemName}
      </p>
      <div className="flex items-center gap-2">
        <span className="text-muted-foreground">
          Page {formatCount(page + 1)} of {formatCount(pageCount)}
        </span>
        <Button type="button" variant="outline" size="sm" disabled={busy || page === 0} onClick={() => onPage(page - 1)}>
          <ChevronLeft aria-hidden="true" />
          Previous
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={busy || page >= pageCount - 1} onClick={() => onPage(page + 1)}>
          Next
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </nav>
  )
}
