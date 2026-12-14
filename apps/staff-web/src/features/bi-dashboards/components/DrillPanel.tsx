import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Alert, AlertDescription } from '@staff-web/components/ui/alert'
import { Button } from '@staff-web/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@staff-web/components/ui/card'
import { cn } from '@staff-web/lib/utils'
import { CARD } from '../lib-styles'
import { Skeleton } from '@staff-web/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import { BiPager } from './BiPager'
import { PrintNote } from './PrintNote'
import { ALL_ROWS_LIMIT, type ListMode } from '../hooks/usePager'
import { filterQuery, useBiApi, type BiFilters } from '../api/bi'
import { useBiLoad } from '../hooks/useBiLoad'
import { registerPrintLoader, useAfterPrint } from '../hooks/usePrinting'
import type { BiFlight, BiPageBody } from '../api/bi'
import { formatCount, formatMoney } from '../lib-format'

/** Rows on one page, so a long list does not push the rest of the page down. */
const PAGE_SIZE = 10

/** On paper the table has no scroll bars and no scroll box, shrinks to the page width, and its cells wrap. */
export const PRINT_TABLE =
  'print:max-h-none print:overflow-visible print:[&_table]:text-[10px] print:[&_th]:px-1 print:[&_th]:whitespace-normal print:[&_td]:px-1 print:[&_td]:whitespace-normal print:[&_tr]:break-inside-avoid [&_[data-slot=table-container]]:print:overflow-visible'

interface DrillPanelProps {
  title: string
  description: string
  filters: BiFilters
  onClose: () => void
}

/**
 * The flights behind one figure on the page: a period, a cabin or a delay cause. The longest delays come first. The list
 * is read one page at a time from the server, and the whole list exports as CSV.
 */
export function DrillPanel({ title, description, filters, onClose }: DrillPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [])
  const api = useBiApi()
  const [page, setPage] = useState(0)
  const [mode, setMode] = useState<ListMode>('pages')
  const all = mode === 'all'
  const flights = useBiLoad(`flights|${filterQuery(filters)}|${all ? 'all' : page}`, () =>
    all ? api.getFlights(filters, 0, ALL_ROWS_LIMIT) : api.getFlights(filters, page, PAGE_SIZE),
  )
  const [exportError, setExportError] = useState<string | null>(null)

  async function exportFlights() {
    setExportError(null)
    try {
      await api.downloadCsv(`/api/bi/export/flights.csv?${filterQuery(filters)}`, 'flights.csv')
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not export flights. Please try again.')
    }
  }

  function changeMode(next: ListMode) {
    setPage(0)
    setMode(next)
  }

  // The panel is rebuilt when the filters change, so what is left from before is this list's earlier page. Keeping it up
  // while the next page loads stops the table from collapsing to a skeleton between pages.
  const pageBody = flights.data ?? flights.previousData

  // Print is the one place every flight is wanted: the Export menu's Print loads them all (up to the same cap as Show all)
  // before the browser prints, and they are dropped again afterwards.
  const [printBody, setPrintBody] = useState<BiPageBody<BiFlight> | null>(null)
  useEffect(
    () =>
      registerPrintLoader(async () => {
        if (all) return
        const everything = await api.getFlights(filters, 0, ALL_ROWS_LIMIT)
        flushSync(() => setPrintBody(everything))
      }),
    [api, filters, all],
  )
  useAfterPrint(useCallback(() => setPrintBody(null), []))
  const body = printBody ?? pageBody

  return (
    <Card ref={panelRef} className={cn(CARD, 'scroll-mt-5 gap-3.5 print:break-inside-auto')} role="region" aria-label={title} tabIndex={-1}>
      <CardHeader className="px-0">
        <CardTitle className="text-base font-bold">{title}</CardTitle>
        <CardDescription className="text-xs">{description}</CardDescription>
        <CardAction className="flex gap-2 print:hidden">
          <Button type="button" variant="outline" onClick={() => void exportFlights()}>
            Export CSV
          </Button>
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className={cn(PRINT_TABLE, 'overflow-x-auto px-0 [&_table]:text-xs', all && 'max-h-[30rem] overflow-y-auto')}>
        {exportError && (
          <Alert variant="destructive">
            <AlertDescription>{exportError}</AlertDescription>
          </Alert>
        )}
        {flights.error && (
          <Alert variant="destructive">
            <AlertDescription>
              Could not load the flights ({flights.error}).{' '}
              <Button variant="outline" onClick={flights.retry}>
                Retry flights
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {!flights.error && body === null && <Skeleton className="h-40 w-full" />}
        {body && body.total === 0 && (
          <p className="m-0 py-6 text-center text-sm text-muted-foreground">No departed flights for this route and dates.</p>
        )}
        {body && body.total > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Flight</TableHead>
                <TableHead scope="col">Date</TableHead>
                <TableHead scope="col">Route</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col" className="text-right">
                  Delay min
                </TableHead>
                <TableHead scope="col">Cause</TableHead>
                <TableHead scope="col" className="text-right">
                  Seats sold / available
                </TableHead>
                <TableHead scope="col" className="text-right">
                  Revenue (THB)
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {body.rows.map((f) => (
                <TableRow key={`${f.flight_number}-${f.flight_date}`}>
                  <TableCell className="font-medium">{f.flight_number}</TableCell>
                  <TableCell>
                    {new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
                      .format(new Date(`${f.flight_date}T00:00:00Z`))
                      .replace('Sept', 'Sep')}
                  </TableCell>
                  <TableCell>{f.route}</TableCell>
                  <TableCell>{f.status}</TableCell>
                  <TableCell className="text-right">{f.delay_minutes ?? '—'}</TableCell>
                  <TableCell>{f.cause ?? '—'}</TableCell>
                  <TableCell className="text-right">
                    {formatCount(f.seat_sold)} / {formatCount(f.seat_available)}
                  </TableCell>
                  <TableCell className="text-right">{formatMoney(f.revenue)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      {body && (
        <BiPager
          page={page}
          pageSize={PAGE_SIZE}
          total={body.total}
          onPage={setPage}
          mode={mode}
          onMode={changeMode}
          itemName="flights"
          busy={flights.loading}
          allCap={ALL_ROWS_LIMIT}
        />
      )}
      <PrintNote shown={body?.rows.length ?? 0} total={body?.total ?? 0} itemName="flights" />
    </Card>
  )
}
