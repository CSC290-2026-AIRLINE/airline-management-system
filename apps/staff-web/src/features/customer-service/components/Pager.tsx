import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@staff-web/components/ui/button'
import { Input } from '@staff-web/components/ui/input'
import { pageNumbers, typedPage } from './pageNumbers'

interface PagerProps {
  /** What is being paged, for the screen reader: "Delivery log pages". */
  label: string
  page: number
  pageSize: number
  total: number
  onPage: (page: number) => void
}

/** Up to this many pages every one is a click or two away, so there is nothing to type. */
const TYPE_PAGE_ABOVE = 7

/** The footer of a paged list: the range shown, Previous, the page numbers and Next, and a box to type a page into. */
export function Pager({ label, page, pageSize, total, onPage }: PagerProps) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const first = total === 0 ? 0 : (page - 1) * pageSize + 1
  const [typed, setTyped] = useState('')

  const goToTyped = () => {
    const wanted = typedPage(typed, pageCount)
    setTyped('')
    if (wanted !== null && wanted !== page) onPage(wanted)
  }
  return (
    <nav className="flex flex-wrap items-center justify-between gap-2 border-t px-5 py-3" aria-label={label}>
      <span className="text-[13px] text-muted-foreground">
        Showing {first}–{Math.min(page * pageSize, total)} of {total}
      </span>
      <div className="flex flex-wrap items-center gap-1">
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label="Previous page"
          disabled={page <= 1}
          onClick={() => onPage(page - 1)}
        >
          <ChevronLeft />
        </Button>
        {pageNumbers(page, pageCount).map((n, i) =>
          n === '…' ? (
            <span key={`gap-${i}`} className="px-1 text-[13px] text-muted-foreground" aria-hidden="true">
              …
            </span>
          ) : (
            <Button
              key={n}
              type="button"
              variant={n === page ? 'default' : 'outline'}
              size="sm"
              className="min-w-8 px-2"
              aria-current={n === page ? 'page' : undefined}
              onClick={() => onPage(n)}
            >
              {n}
            </Button>
          ),
        )}
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label="Next page"
          disabled={page >= pageCount}
          onClick={() => onPage(page + 1)}
        >
          <ChevronRight />
        </Button>
        {pageCount > TYPE_PAGE_ABOVE && (
          <form
            className="ml-2 flex items-center gap-1.5 text-[13px] text-muted-foreground"
            onSubmit={(e) => {
              e.preventDefault()
              goToTyped()
            }}
          >
            Go to
            <Input
              aria-label={`Go to page, 1 to ${pageCount}`}
              inputMode="numeric"
              enterKeyHint="go"
              placeholder="page"
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              className="h-8 w-16 px-2 text-[13px]"
            />
          </form>
        )}
      </div>
    </nav>
  )
}
