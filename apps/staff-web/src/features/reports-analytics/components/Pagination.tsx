import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@staff-web/components/ui/button'
import { formatCount } from '../format'

interface PaginationProps {
  /** First row on screen, counted from one. Zero when the list is empty. */
  from: number
  /** Last row on screen. */
  to: number
  /** How many rows match the query, not just the ones on screen. */
  total: number
  /** What the rows are — "sessions" or "questions". */
  noun: string
  canGoBack: boolean
  canGoForward: boolean
  onBack: () => void
  onNext: () => void
}

/** The row under a table: how many rows are on screen, and the buttons that walk the pages. */
export function Pagination({ from, to, total, noun, canGoBack, canGoForward, onBack, onNext }: PaginationProps) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
      <p className="text-sm text-muted-foreground">
        {from > 0 ? `Showing ${from}–${to} of ${formatCount(total)} ${noun}` : `No ${noun} match these filters`}
      </p>
      <div className="flex gap-2">
        <Button type="button" variant="outline" size="sm" disabled={!canGoBack} onClick={onBack}>
          <ChevronLeft aria-hidden="true" />
          Previous
        </Button>
        <Button type="button" variant="outline" size="sm" disabled={!canGoForward} onClick={onNext}>
          Next
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </div>
  )
}
