import type { ReactNode } from 'react'
import { cn } from '@staff-web/lib/utils'
import { Tooltip, TooltipContent, TooltipTrigger } from '@staff-web/components/ui/tooltip'
import { BI_COLORS } from '../chart-colors'
import { TOOLTIP } from '../lib-styles'
import { BiPager } from './BiPager'
import { usePager } from '../hooks/usePager'
import { ChartFrame } from './InteractiveCharts'

export interface RankRow {
  key: string
  label: ReactNode
  /** The bar length as a fraction (0–1 for a rate); `null` draws an empty bar. */
  value: number | null
  /** Text shown after the value, such as "263 of 2,904". */
  detail: string
  /** Draw this row's bar in red (the alert colour), instead of navy. */
  alert?: boolean
}

/**
 * A ranked list of horizontal bars. Rows marked `alert` are red and the rest navy. Hovering a row shows its figures.
 * `legend` is optional and sits under the title, like the chart legends. A long list is paged, `pageSize` rows at a
 * time (or all of them in a scrolling box), so a big fleet or route network does not stretch the page. Rank numbers keep counting across pages.
 */
export function RankBars({
  title,
  subtitle,
  rows,
  format,
  legend,
  pageSize = 10,
  itemName = 'rows',
}: {
  title: string
  subtitle?: string
  rows: RankRow[]
  format: (value: number) => string
  legend?: { label: string; color: string }[]
  /** How many rows one page holds. */
  pageSize?: number
  /** What the rows are, for the pager ("1–10 of 40 aircraft"). */
  itemName?: string
}) {
  const pager = usePager(rows, pageSize)
  // The bars scale to the longest of all rows, so a bar keeps its length when the page turns.
  const max = Math.max(0, ...rows.map((r) => r.value ?? 0))
  return (
    <ChartFrame title={title} subtitle={subtitle} legend={legend} breakable>
      <ol
        className={cn(
          'm-0 grid list-none gap-3 p-0',
          pager.mode === 'all' && 'max-h-[32rem] overflow-y-auto pr-2 print:max-h-none print:overflow-visible',
        )}
      >
        {pager.rows.map((row, i) => (
          <Tooltip key={row.key}>
            <TooltipTrigger asChild>
              <li
                tabIndex={0}
                className="grid grid-cols-[1.5rem_minmax(0,1fr)_auto] items-center print:break-inside-avoid gap-x-3 gap-y-1.5 rounded-md text-sm outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 lg:grid-cols-[1.5rem_10rem_minmax(0,1fr)_11rem]"
              >
                <span className="text-muted-foreground">{pager.start + i + 1}.</span>
                {/* One line per row: a long label (an aircraft type) is cut with an ellipsis; the tooltip shows it whole. */}
                <span className="min-w-0 truncate">{row.label}</span>
                <span
                  aria-hidden="true"
                  className="col-span-full row-start-2 h-2 overflow-hidden rounded-full bg-muted lg:col-span-1 lg:row-start-auto"
                >
                  <span
                    className="block h-full rounded-full"
                    style={{
                      width: max > 0 && row.value !== null ? `${(row.value / max) * 100}%` : '0%',
                      background: row.alert ? BI_COLORS.red : BI_COLORS.navy,
                    }}
                  />
                </span>
                <span className="text-right whitespace-nowrap">
                  <strong>{row.value === null ? '—' : format(row.value)}</strong>{' '}
                  <small className="text-muted-foreground">{row.detail}</small>
                </span>
              </li>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={8} className={TOOLTIP}>
              <strong>{row.label}</strong>
              <span>{row.value === null ? 'No figure' : `${format(row.value)} · ${row.detail}`}</span>
            </TooltipContent>
          </Tooltip>
        ))}
      </ol>
      <BiPager
        page={pager.page}
        pageSize={pageSize}
        total={pager.total}
        onPage={pager.setPage}
        mode={pager.mode}
        onMode={pager.setMode}
        itemName={itemName}
      />
    </ChartFrame>
  )
}
