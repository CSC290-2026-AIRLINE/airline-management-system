import { useState, type ReactNode } from 'react'
import { ChartFrame } from '../components/InteractiveCharts'
import { groupLabel } from '../lib-chart'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import { AlertCircle } from 'lucide-react'
import { Alert, AlertDescription } from '@staff-web/components/ui/alert'
import { Button } from '@staff-web/components/ui/button'
import { filterQuery, useBiApi, type BiFilters as FilterState } from '../api/bi'
import { BiFilters } from '../components/BiFilters'
import { BiPageFrame } from '../components/BiPageFrame'
import { BiSectionState } from '../components/BiSectionState'
import { KpiCard } from '../components/KpiCard'
import { BarPanelChart, LinePanelChart } from '../components/PanelCharts'
import { BiPager } from '../components/BiPager'
import { usePager } from '../hooks/usePager'
import { RankBars } from '../components/RankBars'
import { MarkForMaintenance } from '../components/MarkForMaintenance'
import { useBiLoad } from '../hooks/useBiLoad'
import { exportPdf } from '../lib-pdf'
import { useBiRefresh } from '../hooks/useBiRefresh'
import { useSimulationDefaults } from '../hooks/useSimulationDefaults'
import { useAppliedFilters } from '../hooks/useAppliedFilters'
import { dataAsOf, formatCompact, formatCount, formatDateRange, formatPercent, formatThb, periodLabel } from '../lib-format'
import { maintenanceReason } from '../lib-maintenance'
import { inServiceAircraft } from '../lib-aircraft'
import { CHART_GRID, KPI_GRID, TABLE_GRID } from '../lib-styles'

/**
 * The panels on the shared BiPageFrame, with their own status load and Refresh. `onReload` reloads the panel's own
 * data after a refresh.
 */
function PanelFrame({
  title,
  description,
  filters,
  onFiltersChange,
  onReload,
  fleetWide = false,
  csv,
  hasData,
  children,
}: {
  title: string
  description: string
  /** The panel's CSV export, `/api/bi/export/<csv>.csv`, downloaded with the applied filters. */
  csv: 'no-shows' | 'extra-revenue' | 'aircraft-use'
  /** The applied filters returned figures; without them Export is turned off. */
  hasData: boolean
  /** Figures that are not split by route: the route list is hidden and a note says so. */
  fleetWide?: boolean
  filters: FilterState
  onFiltersChange: (next: FilterState) => void
  onReload: () => void
  children: ReactNode
}) {
  const api = useBiApi()
  // The filter bar edits a draft; the page loads the applied filters, which change only when Apply is clicked.
  const [draft, setDraft] = useState<FilterState>(filters)
  const { latest, refresh, simulationNow } = useBiRefresh(onReload)
  const [exportError, setExportError] = useState<string | null>(null)
  useSimulationDefaults(simulationNow, filters, (next) => {
    setDraft(next)
    onFiltersChange(next)
  })

  async function exportCsv() {
    setExportError(null)
    try {
      await api.downloadCsv(`/api/bi/export/${csv}.csv?${filterQuery(filters)}`, `${csv}.csv`)
    } catch (error) {
      setExportError(error instanceof Error ? error.message : 'Export failed. Please try again.')
    }
  }

  return (
    <BiPageFrame
      title={title}
      description={description}
      status={dataAsOf(latest)}
      tone={latest ? undefined : 'warning'}
      refresh={refresh}
      filters={
        <BiFiltersRouted
          filters={draft}
          onChange={setDraft}
          onApply={() => onFiltersChange(draft)}
          onExportCsv={() => void exportCsv()}
          exportDisabled={!hasData}
          fleetWide={fleetWide}
        />
      }
      alerts={
        exportError && (
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>Export failed: {exportError}</AlertDescription>
          </Alert>
        )
      }
    >
      {children}
    </BiPageFrame>
  )
}

/** The route list comes from the same endpoint as the dashboard, for the dates chosen here. */
function BiFiltersRouted({
  filters,
  onChange,
  onApply,
  onExportCsv,
  exportDisabled,
  fleetWide,
}: {
  filters: FilterState
  onChange: (next: FilterState) => void
  onApply: () => void
  onExportCsv: () => void
  exportDisabled: boolean
  fleetWide: boolean
}) {
  const api = useBiApi()
  // Fleet-wide views hide the route list, so they skip the request (it is an operations route a finance user cannot read).
  const routes = useBiLoad(fleetWide ? 'routes|none' : `routes|${filters.from}|${filters.to}`, () =>
    fleetWide ? Promise.resolve([]) : api.getRoutes(filters),
  )
  return (
    <BiFilters
      filters={filters}
      routes={routes.data ?? routes.previousData ?? []}
      onChange={onChange}
      onExportCsv={onExportCsv}
      onPrint={() => void exportPdf()}
      onApply={onApply}
      exportDisabled={exportDisabled}
      showRoute={!fleetWide}
      note={fleetWide ? 'These figures are fleet-wide, so they are not split by route.' : undefined}
    />
  )
}

/* ---------------------------------------------------------------- No-shows */

export function NoShowsView() {
  const api = useBiApi()
  const [filters, setFilters] = useAppliedFilters()
  const data = useBiLoad(`no-shows|${JSON.stringify(filters)}`, () => api.getNoShows(filters))
  const body = data.data ?? data.previousData
  const weeks = body?.weeks ?? []
  const totals = weeks.reduce((t, w) => ({ booked: t.booked + w.booked, boarded: t.boarded + w.boarded, no_show: t.no_show + w.no_show }), {
    booked: 0,
    boarded: 0,
    no_show: 0,
  })
  const routes = [...(body?.routes ?? [])].sort((a, b) => (b.no_show_rate ?? -1) - (a.no_show_rate ?? -1))
  const worst = routes[0]
  const rateRows = weeks.map((w) => (w.no_show_rate === null ? null : w.no_show_rate * 100))
  const labels = weeks.map((w) => periodLabel(w.period, filters.group))

  return (
    <PanelFrame
      title="Business intelligence"
      description="Who was booked, boarded, denied or did not show up, by route and date. Read only."
      filters={filters}
      onFiltersChange={setFilters}
      onReload={data.retry}
      csv="no-shows"
      hasData={weeks.length > 0}
    >
      <BiSectionState
        label="No-shows"
        loading={data.loading && !body}
        error={data.error}
        onRetry={data.retry}
        empty={!data.loading && !data.error && weeks.length === 0}
        emptyTitle="No flights with a closed gate in these dates."
      />
      {body && weeks.length > 0 && (
        <>
          <section className={KPI_GRID}>
            <KpiCard
              label="No-show rate"
              value={formatPercent(totals.booked > 0 ? totals.no_show / totals.booked : null)}
              hint="No-shows ÷ booked passengers"
            />
            <KpiCard label="No-shows" value={formatCount(totals.no_show)} hint={`Out of ${formatCount(totals.booked)} booked`} />
            <KpiCard
              label="Boarded"
              value={formatCount(totals.boarded)}
              hint={totals.booked > 0 ? `${formatPercent(totals.boarded / totals.booked)} of booked` : '—'}
            />
            <KpiCard
              label="Highest no-show route"
              value={worst ? `${worst.origin}-${worst.destination}` : '—'}
              hint={worst ? `${formatPercent(worst.no_show_rate)} no-show` : 'No routes'}
              comparison="Could be overbooked a little"
            />
          </section>
          <section className={CHART_GRID}>
            <LinePanelChart
              title={`No-show rate by ${filters.group}`}
              labels={labels}
              values={rateRows}
              color="#d92d20"
              format={(v) => `${v.toFixed(1)}%`}
              unit="No-show %"
              xLabel={groupLabel(filters.group)}
              valueLabel="No-show rate"
            />
            <BarPanelChart
              title="Passengers by boarding result"
              subtitle={`Per ${filters.group}`}
              labels={labels}
              stacked
              labelTotals={weeks.map((w) => w.booked)}
              totalsLabel="Booked"
              series={[
                { name: 'Boarded', color: '#102544', values: weeks.map((w) => w.boarded) },
                { name: 'Denied', color: '#64748b', values: weeks.map((w) => w.denied) },
                { name: 'No-show', color: '#d92d20', values: weeks.map((w) => w.no_show) },
              ]}
              format={formatCompact}
              detailFormat={formatCount}
              unit="Passengers"
              xLabel={groupLabel(filters.group)}
            />
          </section>
          <RankBars
            itemName="routes"
            title="No-show rate by route"
            subtitle="Ranked"
            format={(v) => formatPercent(v)}
            rows={routes.map((r, i) => ({
              key: r.route_id,
              label: `${r.origin}-${r.destination}`,
              value: r.no_show_rate,
              detail: `${formatCount(r.no_show)} of ${formatCount(r.booked)}`,
              alert: i === 0,
            }))}
          />
        </>
      )}
    </PanelFrame>
  )
}

/* ----------------------------------------------------------- Extra revenue */

const EXTRA_TYPES: { key: string; label: string; color: string }[] = [
  { key: 'baggage', label: 'Baggage', color: '#102544' },
  { key: 'upgrade', label: 'Upgrade', color: '#f2a800' },
  { key: 'onboard_order', label: 'Onboard food', color: '#2a7f84' },
  { key: 'insurance', label: 'Insurance', color: '#94a3b8' },
]

export function ExtraRevenueView() {
  const api = useBiApi()
  const [filters, setFilters] = useAppliedFilters()
  const data = useBiLoad(`extra-revenue|${JSON.stringify(filters)}`, () => api.getExtraRevenue(filters))
  const periods = data.data ?? data.previousData ?? []
  const sum = <K extends 'gross' | 'refunds' | 'net' | 'passengers'>(key: K) => periods.reduce((t, p) => t + p[key], 0)
  const gross = sum('gross')
  const net = sum('net')
  const refunds = sum('refunds')
  const passengers = sum('passengers')
  const typeGross = (key: string) => periods.reduce((t, p) => t + (p.by_type[key] ?? 0), 0)
  const typeRefunds = (key: string) => periods.reduce((t, p) => t + (p.refunds_by_type?.[key] ?? 0), 0)
  const biggest = EXTRA_TYPES.reduce((best, t) => (typeGross(t.key) > typeGross(best.key) ? t : best), EXTRA_TYPES[0])
  const labels = periods.map((p) => periodLabel(p.period, filters.group))
  const range = formatDateRange(filters.from, filters.to)
  // Periods that all hold ฿0 have nothing to rank or chart, so they show the empty state.
  const hasRevenue = gross > 0 || refunds > 0

  return (
    <PanelFrame
      title="Business intelligence"
      description="Money from bags, upgrades, onboard food and insurance. Read only."
      filters={filters}
      onFiltersChange={setFilters}
      onReload={data.retry}
      csv="extra-revenue"
      hasData={hasRevenue}
      fleetWide
    >
      <BiSectionState
        label="Extra revenue"
        loading={data.loading && !data.previousData}
        error={data.error}
        onRetry={data.retry}
        empty={!data.loading && !data.error && !hasRevenue}
        emptyTitle="No extra-revenue payments in these dates yet."
      />
      {hasRevenue && (
        <>
          <section className={KPI_GRID}>
            <KpiCard label="Extra revenue" value={formatThb(net, true)} hint="After refunds" />
            <KpiCard
              label="Per passenger"
              value={formatThb(passengers > 0 ? net / passengers : null)}
              hint="Extra revenue ÷ passengers flown"
            />
            <KpiCard
              label="Biggest type"
              value={biggest.label}
              hint={gross > 0 ? `${formatPercent(typeGross(biggest.key) / gross)} of extra revenue` : '—'}
            />
            <KpiCard
              label="Refunds"
              value={formatThb(refunds, true)}
              hint={gross > 0 ? `${formatPercent(refunds / gross)} of extra revenue` : '—'}
            />
          </section>
          <BarPanelChart
            title="Extra revenue by type"
            subtitle="THB, by payment date. Label = total after refunds"
            labels={labels}
            stacked
            series={EXTRA_TYPES.map((t) => ({ name: t.label, color: t.color, values: periods.map((p) => p.by_type[t.key] ?? 0) }))}
            labelTotals={periods.map((p) => p.net)}
            totalsLabel="After refunds"
            format={(v) => formatThb(v, true)}
            detailFormat={(v) => formatThb(v)}
            unit="THB"
            xLabel={groupLabel(filters.group)}
          />
          <section className={TABLE_GRID}>
            <ChartFrame title="By type" subtitle={range}>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Type</TableHead>
                    <TableHead className="text-right">Revenue</TableHead>
                    <TableHead className="text-right">Refunds</TableHead>
                    <TableHead className="text-right">Net</TableHead>
                    <TableHead className="text-right">Share</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {EXTRA_TYPES.map((t) => {
                    const revenue = typeGross(t.key)
                    const refund = typeRefunds(t.key)
                    return (
                      <TableRow key={t.key}>
                        <TableCell>{t.label}</TableCell>
                        <TableCell className="text-right">{formatCount(Math.round(revenue))}</TableCell>
                        <TableCell className="text-right">{formatCount(Math.round(refund))}</TableCell>
                        <TableCell className="text-right">{formatCount(Math.round(revenue - refund))}</TableCell>
                        <TableCell className="text-right">{gross > 0 ? formatPercent(revenue / gross) : '—'}</TableCell>
                      </TableRow>
                    )
                  })}
                  <TableRow className="font-semibold">
                    <TableCell>Total</TableCell>
                    <TableCell className="text-right">{formatCount(Math.round(gross))}</TableCell>
                    <TableCell className="text-right">{formatCount(Math.round(refunds))}</TableCell>
                    <TableCell className="text-right">{formatCount(Math.round(net))}</TableCell>
                    <TableCell className="text-right">{gross > 0 ? formatPercent(1) : '—'}</TableCell>
                  </TableRow>
                </TableBody>
              </Table>
            </ChartFrame>
            <LinePanelChart
              title="Extra revenue per passenger"
              subtitle={`THB per ${filters.group}`}
              labels={labels}
              values={periods.map((p) => p.per_passenger)}
              color="#2a7f84"
              format={(v) => formatThb(v)}
              unit="THB"
              xLabel={groupLabel(filters.group)}
              valueLabel="Per passenger"
            />
          </section>
        </>
      )}
    </PanelFrame>
  )
}

/* ------------------------------------------------------------- Aircraft use */

const IDLE_HOURS_PER_DAY = 6
/** The ranked hours list, which the low-use card links to. */
const RANKED_ID = 'bi-aircraft-ranked'

/** Whole days a downtime period covers inside `[from, to]`, both ends inclusive. */
function daysInRange(start: string, end: string, from: string, to: string): number {
  const s = start > from ? start : from
  const e = end < to ? end : to
  if (e < s) return 0
  return Math.round((Date.parse(`${e}T00:00:00Z`) - Date.parse(`${s}T00:00:00Z`)) / 86_400_000) + 1
}

/** Out-of-service periods on one page, so a long maintenance record does not stretch the page. */
const DOWNTIME_PAGE_SIZE = 5

export function AircraftUseView() {
  const api = useBiApi()
  // Fleet-wide figures: the route list is hidden here, so a route applied on another view must not narrow them. Applying
  // here keeps that route for the other views.
  const [shared, setShared] = useAppliedFilters()
  const filters: FilterState = { ...shared, routeId: '' }
  const setFilters = (next: FilterState) => setShared({ ...next, routeId: shared.routeId })
  const data = useBiLoad(`aircraft-use|${JSON.stringify(filters)}`, () => api.getAircraftUse(filters))
  const body = data.data ?? data.previousData
  const allAircraft = body?.aircraft ?? []
  // The fleet count and the ranking leave out aircraft that were not in service on any day of the range.
  const aircraft = inServiceAircraft(allAircraft)
  const hours = aircraft.reduce((t, a) => t + a.hours_flown, 0)
  const availableDays = aircraft.reduce((t, a) => t + a.available_days, 0)
  const outDays = aircraft.reduce((t, a) => t + a.out_of_service_days, 0)
  const ranked = [...aircraft].sort((a, b) => (a.hours_per_day ?? 0) - (b.hours_per_day ?? 0))
  const lowUse = aircraft.filter((a) => a.hours_per_day !== null && a.hours_per_day < IDLE_HOURS_PER_DAY)
  const weeks = body?.weeks ?? []
  const tailOf = (id: string) => allAircraft.find((a) => a.aircraft_id === id)
  const downtime = body?.downtime ?? []
  const downtimePager = usePager(downtime, DOWNTIME_PAGE_SIZE)
  const range = formatDateRange(filters.from, filters.to)

  return (
    <PanelFrame
      title="Business intelligence"
      description="How many hours each aircraft flies, and how long it is out of service. Read only."
      filters={filters}
      onFiltersChange={setFilters}
      onReload={data.retry}
      csv="aircraft-use"
      hasData={allAircraft.length > 0}
      fleetWide
    >
      <BiSectionState
        label="Aircraft use"
        loading={data.loading && !body}
        error={data.error}
        onRetry={data.retry}
        empty={!data.loading && !data.error && aircraft.length === 0}
        emptyTitle={allAircraft.length === 0 ? 'No aircraft in the copy yet.' : 'No aircraft in service in these dates.'}
      />
      {body && aircraft.length > 0 && (
        <>
          <section className={KPI_GRID}>
            <KpiCard
              label="Hours per aircraft per day"
              value={availableDays > 0 ? `${(hours / availableDays).toFixed(1)} h` : '—'}
              hint="Hours flown ÷ days it could fly"
            />
            <KpiCard
              label="Aircraft in fleet"
              value={formatCount(aircraft.length)}
              hint={`${formatCount(Math.round(hours))} hours flown in total`}
            />
            <KpiCard label="Days out of service" value={formatCount(outDays)} hint="Maintenance and grounded" />
            <KpiCard
              label="Low-use aircraft"
              value={formatCount(lowUse.length)}
              hint={`Under ${IDLE_HOURS_PER_DAY} h per day`}
              comparison={lowUse.length > 0 ? 'Could take more flights' : 'No aircraft to rebalance'}
              action={
                // The card gives the count; the ranked list below names every aircraft, lowest first.
                lowUse.length > 0 && (
                  <Button
                    type="button"
                    variant="link"
                    className="h-auto justify-start p-0 text-xs"
                    onClick={() => document.getElementById(RANKED_ID)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                  >
                    See the aircraft
                  </Button>
                )
              }
            />
          </section>
          <MarkForMaintenance aircraft={allAircraft} />
          <div id={RANKED_ID} className="scroll-mt-4">
            <RankBars
              itemName="aircraft"
              title="Hours flown per available day"
              subtitle="Ranked, lowest first. Click an aircraft for details."
              legend={[
                { label: 'Hours per day', color: '#102544' },
                { label: `Below ${IDLE_HOURS_PER_DAY} h: sits idle`, color: '#d92d20' },
              ]}
              format={(v) => `${v.toFixed(1)} h/day`}
              rows={ranked.map((a) => ({
                key: a.aircraft_id,
                label: (
                  <>
                    {a.tail_number} <small className="ml-1 text-xs text-muted-foreground">{a.type_code}</small>
                  </>
                ),
                value: a.hours_per_day,
                detail: `${formatCount(a.out_of_service_days)} days out`,
                alert: a.hours_per_day !== null && a.hours_per_day < IDLE_HOURS_PER_DAY,
              }))}
            />
          </div>
          <section className={TABLE_GRID}>
            <BarPanelChart
              title={`Fleet hours by ${filters.group}`}
              subtitle="All aircraft"
              labels={weeks.map((w) => periodLabel(w.period, filters.group))}
              series={[{ name: 'Hours flown', color: '#2a7f84', values: weeks.map((w) => w.hours_flown) }]}
              labelTotals={weeks.map((w) => w.hours_flown)}
              format={(v) => `${formatCount(Math.round(v))} h`}
              unit="Hours"
              xLabel={groupLabel(filters.group)}
            />
            <ChartFrame title="Days out of service" subtitle={range}>
              <div
                className={downtimePager.mode === 'all' ? 'max-h-96 overflow-y-auto print:max-h-none print:overflow-visible' : undefined}
              >
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Aircraft</TableHead>
                      <TableHead>Reason</TableHead>
                      <TableHead className="hidden lg:table-cell">Dates</TableHead>
                      <TableHead className="text-right">Days</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {downtimePager.rows.map((d, i) => {
                      const a = tailOf(d.aircraft_id)
                      return (
                        <TableRow key={`${d.aircraft_id}-${d.start_date}-${i}`}>
                          <TableCell className="whitespace-normal">
                            {a?.tail_number ?? '—'} <small className="text-xs text-muted-foreground">{a?.type_code ?? ''}</small>
                          </TableCell>
                          {/* Below laptop width the dates go under the reason, so the table fits a phone without scrolling. */}
                          <TableCell className="whitespace-normal">
                            {maintenanceReason(d.reason, d.status)}
                            <span className="block text-xs text-muted-foreground lg:hidden">
                              {formatDateRange(d.start_date, d.end_date)}
                            </span>
                          </TableCell>
                          <TableCell className="hidden whitespace-nowrap lg:table-cell">
                            {formatDateRange(d.start_date, d.end_date)}
                          </TableCell>
                          <TableCell className="text-right">
                            {formatCount(daysInRange(d.start_date, d.end_date, filters.from, filters.to))}
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
              <BiPager
                page={downtimePager.page}
                pageSize={DOWNTIME_PAGE_SIZE}
                total={downtimePager.total}
                onPage={downtimePager.setPage}
                mode={downtimePager.mode}
                onMode={downtimePager.setMode}
                itemName="periods"
              />
            </ChartFrame>
          </section>
        </>
      )}
    </PanelFrame>
  )
}
