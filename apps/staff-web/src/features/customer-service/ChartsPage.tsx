import { useEffect, useEffectEvent, useState } from 'react'
import { Button } from '@staff-web/components/ui/button'
import { Card } from '@staff-web/components/ui/card'
import { NativeSelect } from '@staff-web/components/ui/native-select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import { useComplaintsApi } from './api'
import { BarChart } from './components/BarChart'
import { PageFrame } from './components/PageFrame'
import { StatCard } from './components/StatCard'
import type { StaffChartsResponse } from './types'

/* 08 / Staff / Complaint charts (Figma 4032:16149). All time, or the complaints opened in one month; a failed load shows PageError. */
const TOP_FLIGHTS = 5
const TITLE = 'Complaint charts'
const DESCRIPTION = 'Complaints by type, top flights and per week.'

/** `2026-11` -> `November 2026`. */
function monthLabel(month: string): string {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

export function ChartsPage() {
  const api = useComplaintsApi()
  const [charts, setCharts] = useState<StaffChartsResponse | null>(null)
  const [month, setMonth] = useState('')
  const [showAllFlights, setShowAllFlights] = useState(false)
  const [loadError, setLoadError] = useState<unknown>(null)

  const fetchCharts = useEffectEvent((chosen: string) => api.getCharts(chosen || undefined))

  useEffect(() => {
    let active = true
    fetchCharts(month)
      .then((data) => {
        if (active) setCharts(data)
      })
      .catch((e: unknown) => {
        if (active) setLoadError(e)
      })
    return () => {
      active = false
    }
  }, [month])

  // Rethrown during render so the route's PageError shows it; "Try again" remounts and refetches.
  if (loadError) throw loadError
  if (charts === null) {
    return (
      <PageFrame title={TITLE} description={DESCRIPTION}>
        <p role="status" className="text-sm text-muted-foreground">
          Loading complaint charts…
        </p>
      </PageFrame>
    )
  }

  // Y-axis max for "Complaints by type" (multiple of 3, min 12)
  const maxTypeCount = Math.max(charts.byType.employee, charts.byType.flight, charts.byType.food, 1)
  const typeYMax = Math.max(12, Math.ceil(maxTypeCount / 3) * 3)

  // Y-axis max and average for "Complaints per week"
  const weeklyCounts = charts.weeklyData.map((w) => w.count)
  const maxWeekCount = Math.max(...weeklyCounts, 1)
  const weekYMax = Math.max(20, Math.ceil(maxWeekCount / 4) * 4)
  const weeklyAvg = weeklyCounts.length > 0 ? Number((weeklyCounts.reduce((acc, n) => acc + n, 0) / weeklyCounts.length).toFixed(1)) : 0

  // The numbers on screen are those of the last load, which may still be the previous choice.
  const period = charts.month ? monthLabel(charts.month) : 'All time'
  const loadingPeriod = (charts.month ?? '') !== month
  const displayedFlights = showAllFlights ? charts.topFlights : charts.topFlights.slice(0, TOP_FLIGHTS)

  return (
    <PageFrame
      title={TITLE}
      description={DESCRIPTION}
      actions={
        <div className="flex items-center gap-2">
          {loadingPeriod && (
            <span role="status" className="text-xs text-muted-foreground">
              Loading…
            </span>
          )}
          <NativeSelect aria-label="Month" value={month} onChange={(e) => setMonth(e.target.value)} className="w-56">
            <option value="">All time</option>
            {charts.months.map((m) => (
              <option key={m} value={m}>
                {monthLabel(m)}
              </option>
            ))}
          </NativeSelect>
        </div>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total complaints" value={charts.totalComplaints} hint={period} />
        <StatCard
          label="Open now"
          value={charts.openNow}
          hint={`${charts.withSupervisorCount} with supervisor · ${charts.assignedCount} assigned`}
        />
        <StatCard
          label="Average time to close"
          value={charts.avgDaysToClose === '–' ? '–' : `${charts.avgDaysToClose} days`}
          hint={`${charts.closedCount} closed · ${charts.resolvedCount} resolved`}
        />
        <StatCard
          label="Compensation decided"
          value={`฿${charts.compensationTotalThb.toLocaleString()}`}
          hint={`${charts.compensationDecisions} decision${charts.compensationDecisions === 1 ? '' : 's'} · ${charts.compensationFailed} failed payment${charts.compensationFailed === 1 ? '' : 's'}`}
        />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="gap-3 px-5 py-4 shadow-none">
          <h2 className="text-base font-bold text-foreground">Complaints by type</h2>
          <span className="text-[11px] font-semibold text-muted-foreground">Complaints</span>
          <BarChart
            max={typeYMax}
            steps={3}
            xLabel="Complaint type"
            bars={[
              { label: 'Employee', value: charts.byType.employee },
              { label: 'Flight', value: charts.byType.flight },
              { label: 'Food', value: charts.byType.food },
            ]}
          />
        </Card>

        <Card className="gap-0 overflow-hidden py-0 shadow-none">
          <div className="flex flex-col gap-0.5 px-5 pt-4 pb-2.5">
            <h2 className="text-base font-bold text-foreground">Top flights by complaints</h2>
            <p className="text-xs text-muted-foreground">
              Up to {TOP_FLIGHTS} flights with the most complaints · {period}
            </p>
          </div>
          <Table>
            <TableHeader>
              <TableRow className="bg-page hover:bg-page">
                <TableHead className="pl-5 text-[11px] text-muted-foreground uppercase">Flight</TableHead>
                <TableHead className="text-[11px] text-muted-foreground uppercase">Date</TableHead>
                <TableHead className="text-[11px] text-muted-foreground uppercase">Route</TableHead>
                <TableHead className="text-[11px] text-muted-foreground uppercase">Main type</TableHead>
                <TableHead className="pr-5 text-[11px] text-muted-foreground uppercase">Cases</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {displayedFlights.length === 0 ? (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={5} className="py-6 text-center text-muted-foreground">
                    No flight or food complaints are linked to a flight yet.
                  </TableCell>
                </TableRow>
              ) : (
                displayedFlights.map((r) => (
                  <TableRow key={`${r.flight}-${r.date}`} className="text-[13px] hover:bg-transparent">
                    <TableCell className="pl-5 font-bold">{r.flight}</TableCell>
                    <TableCell>{r.date}</TableCell>
                    <TableCell>{r.route}</TableCell>
                    <TableCell>
                      <span className="inline-block rounded-md border px-2 py-0.5 text-[11.5px] font-medium text-muted-foreground">
                        {r.type}
                      </span>
                    </TableCell>
                    <TableCell className="pr-5 font-bold">{r.cases}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
          {charts.topFlights.length > TOP_FLIGHTS && (
            <div className="mt-auto border-t px-5 py-2">
              <Button variant="link" size="sm" className="px-0" onClick={() => setShowAllFlights((v) => !v)}>
                {showAllFlights ? `Show top ${TOP_FLIGHTS} flights` : `View all ${charts.topFlights.length} flights →`}
              </Button>
            </div>
          )}
        </Card>
      </div>

      <Card className="gap-3 px-5 py-4 shadow-none">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-bold text-foreground">Complaints per week</h2>
          <span className="text-xs text-muted-foreground">
            {charts.month ? `${charts.weeklyData.length} weeks to the end of ${period}` : `Last ${charts.weeklyData.length} weeks`} · weeks
            start on Monday
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-xs bg-primary" aria-hidden="true" /> Complaints
          </span>
          <span className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-xs bg-gold" aria-hidden="true" /> Latest week
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-0.5 w-3.5 bg-gold" aria-hidden="true" /> {charts.weeklyData.length}-week average ({weeklyAvg})
          </span>
        </div>
        <BarChart
          max={weekYMax}
          steps={4}
          xLabel="Week starting"
          average={weeklyAvg}
          bars={charts.weeklyData.map((w) => ({ label: w.week, value: w.count, highlight: w.latest }))}
        />
      </Card>

      <p className="text-xs text-muted-foreground">
        Duplicates are left out of every count. Times use the Feature 1 simulation clock. Feature 14 reads the same numbers (by type, week
        and flight) directly from PostgreSQL.
      </p>
    </PageFrame>
  )
}
