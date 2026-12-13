import { useState } from 'react'
import { Button } from '@staff-web/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@staff-web/components/ui/card'
import { BackLink, Chip, F10Card, FilterRow, SimulatedToday } from '../components/primitives'
import { BaggageSettingsCard } from '../components/BaggageSettingsCard'
import { CaseDetailCard } from '../components/CaseDetailCard'
import { CasesListCard } from '../components/CasesListCard'
import { NewCaseCard } from '../components/NewCaseCard'
import { CASE_FILTERS, CASE_FILTER_LABELS, CASE_FILTER_STATUSES, type CaseFilter } from '../constants'
import { useBagMatches, useHeldBags } from '../hooks/useBagMatches'
import { useLostReportApi, type LostReportSummary } from '../api/lost-reports'
import { useCaseCosts, useLostReports, useSelectedLostReport } from '../hooks/useLostReports'
import { filterLostReportCases, getFlightOriginOptions } from './lost-report-filters'

function Kpi({ value, label }: { value: number | null; label: string }) {
  return (
    <Card className="min-w-0 flex-1 gap-1 py-4">
      <CardHeader className="gap-1">
        <CardTitle className="text-3xl font-semibold">{value ?? '–'}</CardTitle>
        <CardDescription>{label}</CardDescription>
      </CardHeader>
    </Card>
  )
}

/**
 * Lost bag cases (Figma "F10 / Staff / Desktop / 01a Lost bag cases" and "01b … Case selected"). The selected case and
 * the status chip live in the URL so a link opens the same view.
 */
export function LostBagCasesPage({
  selectedId,
  filter,
  flightFrom,
  onSelect,
  onFilterChange,
  onFlightFromChange,
}: {
  selectedId: string | undefined
  filter: CaseFilter
  flightFrom: string | undefined
  onSelect: (id: string | undefined) => void
  onFilterChange: (filter: CaseFilter) => void
  onFlightFromChange: (origin: string | undefined) => void
}) {
  const [creating, setCreating] = useState(false)
  const api = useLostReportApi()
  const list = useLostReports()
  // The list holds only the newest cases, so an older case opened from a link is loaded on its own.
  const selectedCase = useSelectedLostReport(
    selectedId,
    list.cases.find((c) => c.id === selectedId),
    list.loading,
  )
  const selected = selectedCase.report
  const costs = useCaseCosts(selected?.id)
  // Only this case's matches, asked from the server so none is missing from a capped list.
  const matches = useBagMatches({ reportId: selected?.id })
  const heldBags = useHeldBags(!!selected)

  const statuses = CASE_FILTER_STATUSES[filter]
  const shown = filterLostReportCases(list.cases, statuses, flightFrom)
  const flightOrigins = getFlightOriginOptions(list.cases)
  // Counted by the server over every case: the list above is capped at the newest ones.
  const kpi = (key: keyof LostReportSummary) => (list.summary ? list.summary[key] : null)
  const reloadAll = () => {
    list.reload()
    selectedCase.reload()
    matches.reload()
  }
  // Phones show the list or the picked case, not both.
  const listOnly = selected ? 'max-md:hidden' : ''
  const meta = `${shown.length} ${filter === 'all' ? (shown.length === 1 ? 'case' : 'cases') : CASE_FILTER_LABELS[filter].toLowerCase()} · newest first`

  return (
    <>
      <header className={`flex items-end justify-between gap-4 max-md:flex-col max-md:items-stretch ${listOnly}`}>
        <div className="flex flex-col gap-2">
          <h1 className="m-0 font-sans text-3xl font-semibold tracking-tight text-foreground max-md:text-2xl">Lost bag cases</h1>
          <p className="text-muted-foreground">Every lost or misrouted bag report. Pick a case to see its matches and delivery.</p>
          <SimulatedToday />
        </div>
        {!creating && (
          <Button type="button" onClick={() => setCreating(true)}>
            New case
          </Button>
        )}
      </header>

      {creating && (
        <NewCaseCard
          onClose={() => setCreating(false)}
          onCreated={(report) => {
            setCreating(false)
            reloadAll()
            onSelect(report.id)
          }}
        />
      )}

      <div className={`flex gap-4 max-lg:grid max-lg:grid-cols-2 max-md:gap-3 ${listOnly}`}>
        <Kpi value={kpi('openNoMatch')} label="Open, no match yet" />
        <Kpi value={kpi('matchesToReview')} label="Matches to review" />
        <Kpi value={kpi('delivering')} label="Being delivered" />
        <Kpi value={kpi('lost')} label="Lost" />
      </div>

      <F10Card aria-label="Filters" className={`gap-3 py-4 ${listOnly}`}>
        <FilterRow label="Status">
          {CASE_FILTERS.map((f) => (
            <Chip key={f} active={filter === f} onClick={() => onFilterChange(f)}>
              {CASE_FILTER_LABELS[f]}
            </Chip>
          ))}
        </FilterRow>
        <FilterRow label="Flight from">
          <Chip active={!flightFrom} onClick={() => onFlightFromChange(undefined)}>
            All
          </Chip>
          {flightOrigins.map((origin) => (
            <Chip key={origin} active={flightFrom === origin} onClick={() => onFlightFromChange(origin)}>
              {origin}
            </Chip>
          ))}
        </FilterRow>
      </F10Card>

      <div className="flex items-start gap-6 max-xl:flex-col">
        <div className={`min-w-0 flex-1 max-xl:w-full ${listOnly}`}>
          <CasesListCard
            cases={shown}
            pageKey={`${filter}:${flightFrom ?? ''}`}
            meta={meta}
            loading={list.loading}
            error={list.error}
            selectedId={selectedId}
            onSelect={(id) => onSelect(id === selectedId ? undefined : id)}
          />
        </div>
        {selected && (
          <div className="flex w-[420px] shrink-0 flex-col gap-4 max-xl:w-full">
            <BackLink label="Lost bag cases" onBack={() => onSelect(undefined)} />
            <CaseDetailCard
              report={selected}
              matches={matches.matches}
              heldBags={heldBags}
              onLink={async (foundBagId) => {
                await matches.link(selected.id, foundBagId)
                list.reload()
              }}
              onCancel={async (reason) => {
                await api.cancel(selected.id, reason)
                reloadAll()
              }}
              costs={costs}
            />
          </div>
        )}
      </div>

      <div className={listOnly}>
        <BaggageSettingsCard />
      </div>
    </>
  )
}
