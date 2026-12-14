import { useCallback, useEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { Alert, AlertDescription } from '@staff-web/components/ui/alert'
import { Button } from '@staff-web/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@staff-web/components/ui/card'
import { cn } from '@staff-web/lib/utils'
import { CARD, EMPTY_TEXT } from '../lib-styles'
import { Skeleton } from '@staff-web/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import { BiPager } from './BiPager'
import { PRINT_TABLE } from './DrillPanel'
import { PrintNote } from './PrintNote'
import { ALL_ROWS_LIMIT, type ListMode } from '../hooks/usePager'
import { filterQuery, useBiApi, type BiFilters } from '../api/bi'
import { useBiLoad } from '../hooks/useBiLoad'
import { registerPrintLoader, useAfterPrint } from '../hooks/usePrinting'
import type { BiBookingRouteRow, BiPageBody } from '../api/bi'
import { formatCount } from '../lib-format'

const PAGE_SIZE = 10

/** Booking-date totals explain the sales chart independently of the flights' service dates. */
export function BookingDrillPanel({
  title,
  description,
  filters,
  onClose,
}: {
  title: string
  description: string
  filters: BiFilters
  onClose: () => void
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const api = useBiApi()
  const [page, setPage] = useState(0)
  const [mode, setMode] = useState<ListMode>('pages')
  const all = mode === 'all'
  const rows = useBiLoad(`bookings|${filterQuery(filters)}|${all ? 'all' : page}`, () =>
    all ? api.getBookingsByRoute(filters, 0, ALL_ROWS_LIMIT) : api.getBookingsByRoute(filters, page, PAGE_SIZE),
  )
  function changeMode(next: ListMode) {
    setPage(0)
    setMode(next)
  }
  // Kept up while the next page loads, so the table does not collapse to a skeleton between pages.
  const pageBody = rows.data ?? rows.previousData

  // Print wants every row: the Export menu's Print loads them all before the browser prints (see DrillPanel).
  const [printBody, setPrintBody] = useState<BiPageBody<BiBookingRouteRow> | null>(null)
  useEffect(
    () =>
      registerPrintLoader(async () => {
        if (all) return
        const everything = await api.getBookingsByRoute(filters, 0, ALL_ROWS_LIMIT)
        flushSync(() => setPrintBody(everything))
      }),
    [api, filters, all],
  )
  useAfterPrint(useCallback(() => setPrintBody(null), []))
  const body = printBody ?? pageBody
  const [exportError, setExportError] = useState<string | null>(null)
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [])

  async function exportBookings() {
    setExportError(null)
    try {
      await api.downloadCsv(`/api/bi/export/bookings.csv?${filterQuery(filters)}`, 'bookings.csv')
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Could not export bookings. Please try again.')
    }
  }

  return (
    <Card ref={panelRef} className={cn(CARD, 'scroll-mt-5 gap-3.5 print:break-inside-auto')} role="region" aria-label={title} tabIndex={-1}>
      <CardHeader className="px-0">
        <CardTitle className="text-base font-bold">{title}</CardTitle>
        <CardDescription className="text-xs">{description}</CardDescription>
        <CardAction className="flex gap-2 print:hidden">
          <Button type="button" variant="outline" onClick={() => void exportBookings()} disabled={!body}>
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
        {rows.error ? (
          <Alert variant="destructive">
            <AlertDescription>
              Could not load bookings ({rows.error}).{' '}
              <Button variant="outline" onClick={rows.retry}>
                Retry bookings
              </Button>
            </AlertDescription>
          </Alert>
        ) : body === null ? (
          <Skeleton className="h-40 w-full" />
        ) : body.total === 0 ? (
          <p className={EMPTY_TEXT}>No bookings or cancellations for this route and dates.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead scope="col">Booking date</TableHead>
                <TableHead scope="col">Route</TableHead>
                <TableHead scope="col" className="text-right">
                  Bookings
                </TableHead>
                <TableHead scope="col" className="text-right">
                  Cancellations
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {body.rows.map((row) => (
                <TableRow key={`${row.booking_date}|${row.origin}|${row.destination}`}>
                  <TableCell>{row.booking_date}</TableCell>
                  <TableCell>
                    {row.origin} – {row.destination}
                  </TableCell>
                  <TableCell className="text-right">{formatCount(row.booking_count)}</TableCell>
                  <TableCell className="text-right">{formatCount(row.cancellation_count)}</TableCell>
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
          itemName="rows"
          busy={rows.loading}
          allCap={ALL_ROWS_LIMIT}
        />
      )}
      <PrintNote shown={body?.rows.length ?? 0} total={body?.total ?? 0} itemName="rows" />
    </Card>
  )
}
