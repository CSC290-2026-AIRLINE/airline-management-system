import { useState } from 'react'
import { Alert, AlertDescription, AlertTitle } from '@staff-web/components/ui/alert'
import { Button } from '@staff-web/components/ui/button'
import { Card } from '@staff-web/components/ui/card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@staff-web/components/ui/tabs'
import { ToggleGroup, ToggleGroupItem } from '@staff-web/components/ui/toggle-group'
import { FeatureErrorBoundary } from './components/FeatureErrorBoundary'
import { ReportsSkeleton, ReportsStatusPill } from './components/OverviewStates'
import { QaLogsPanel } from './QaLogsPanel'
import { SessionChatModal } from './SessionChatModal'
import { SessionHistoryPanel } from './SessionHistoryPanel'
import { SessionLogsTable } from './SessionLogsTable'
import { SessionsChart } from './SessionsChart'
import { formatCount, formatDecimal, formatDuration, formatRange, formatUpdatedAt } from './format'
import { PERIODS, PERIOD_SUMMARY, TABS, type TabId } from './data'
import { PAGE } from './lib-styles'
import { useReportsOverview } from './hooks/useReportsOverview'
import { useSessionTranscript } from './hooks/useSessionTranscript'
import type { ReportPeriod, ReportSession } from './types'

/** How each period is described when comparing against the previous window. */
const PREVIOUS_PERIOD: Record<ReportPeriod, string> = {
  today: 'yesterday',
  '7days': 'previous 7 days',
  '30days': 'previous 30 days',
  '3months': 'previous 3 months',
  '12months': 'previous 12 months',
}

/**
 * Reports & Analytics — the screen of the Figma design "Integrated-F16-G14": an Overview Dashboard (frame 4:2),
 * a Session History (frame 7:244) and an All Q&A Logs (frame 7:702).
 *
 * The numbers come from `/api/reports/*` (see `contracts/README.md`). When a request fails the screen says so and offers
 * a retry; it never shows made-up figures.
 */
export function ReportsAnalyticsPage() {
  const [periodId, setPeriodId] = useState<ReportPeriod>('30days')
  const [tabId, setTabId] = useState<TabId>('overview')
  const [openSession, setOpenSession] = useState<ReportSession | null>(null)
  const { loading, error, overview, sessions, totalSessions, reload } = useReportsOverview(periodId)
  const transcript = useSessionTranscript(openSession)
  const activeTab = TABS.find((tab) => tab.id === tabId) ?? TABS[0]

  return (
    <div className={PAGE}>
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-2xl font-bold text-foreground">Reports &amp; Analytics</h1>
        <p className="m-0 max-w-3xl text-sm text-muted-foreground">{activeTab.description}</p>
      </header>

      <Tabs value={tabId} onValueChange={(value) => setTabId(value as TabId)} className="gap-6">
        <div className="overflow-x-auto">
          <TabsList variant="line" aria-label="Reports" className="border-b">
            {TABS.map((tab) => (
              <TabsTrigger key={tab.id} value={tab.id} className="flex-none px-4">
                {tab.label}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>

        <TabsContent value="overview" className="flex flex-col gap-6">
          {loading && !overview ? (
            <ReportsSkeleton />
          ) : error && !overview ? (
            <Alert variant="destructive" className="items-start">
              <AlertTitle>Could not load the reports</AlertTitle>
              <AlertDescription className="gap-3">
                <p>{error}</p>
                <Button type="button" variant="outline" size="sm" onClick={reload}>
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          ) : (
            <FeatureErrorBoundary>
              {overview && (
                <>
                  <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-label="Session statistics">
                    <Stat
                      label="Total sessions"
                      value={formatCount(overview.stats.total_sessions)}
                      hint={
                        overview.stats.total_sessions_delta_pct === null
                          ? 'No previous period to compare'
                          : `${overview.stats.total_sessions_delta_pct >= 0 ? '▲' : '▼'} ${formatDecimal(
                              Math.abs(overview.stats.total_sessions_delta_pct),
                            )}% vs ${PREVIOUS_PERIOD[periodId]}`
                      }
                    />
                    <Stat
                      label="Avg. session duration"
                      value={formatDuration(overview.stats.avg_duration_seconds)}
                      hint="Completed sessions only"
                    />
                    <Stat
                      label="Questions asked"
                      value={formatCount(overview.stats.questions_asked)}
                      hint={
                        overview.stats.questions_per_session === null
                          ? 'No sessions in this period'
                          : `${formatDecimal(overview.stats.questions_per_session)} per session`
                      }
                    />
                    <Stat
                      label="Unanswered"
                      value={formatCount(overview.stats.unanswered)}
                      hint={
                        overview.stats.unanswered_pct === null
                          ? 'No questions in this period'
                          : `${formatDecimal(overview.stats.unanswered_pct)}% of questions`
                      }
                    />
                  </section>

                  <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <p className="text-sm text-muted-foreground">
                      {formatRange(overview.range.from, overview.range.to)} · Updated {formatUpdatedAt(overview.updated_at)}
                    </p>
                    <div className="flex flex-wrap items-center gap-3">
                      <ReportsStatusPill error={error} isEmpty={overview.stats.total_sessions === 0} onRetry={reload} />
                      <div className="max-w-full overflow-x-auto">
                        <ToggleGroup
                          type="single"
                          variant="outline"
                          size="sm"
                          aria-label="Reporting period"
                          value={periodId}
                          onValueChange={(value) => value && setPeriodId(value as ReportPeriod)}
                        >
                          {PERIODS.map((candidate) => (
                            <ToggleGroupItem
                              key={candidate.id}
                              value={candidate.id}
                              className="px-3 text-xs data-[state=on]:bg-primary data-[state=on]:text-primary-foreground"
                            >
                              {candidate.label}
                            </ToggleGroupItem>
                          ))}
                        </ToggleGroup>
                      </div>
                    </div>
                  </div>

                  <SessionsChart points={overview.daily_sessions} summary={PERIOD_SUMMARY[periodId]} />

                  <SessionLogsTable sessions={sessions} total={totalSessions} onSelect={setOpenSession} />
                </>
              )}
            </FeatureErrorBoundary>
          )}
        </TabsContent>

        <TabsContent value="history">
          <FeatureErrorBoundary>
            <SessionHistoryPanel onSelect={setOpenSession} />
          </FeatureErrorBoundary>
        </TabsContent>

        <TabsContent value="qa">
          <FeatureErrorBoundary>
            <QaLogsPanel />
          </FeatureErrorBoundary>
        </TabsContent>
      </Tabs>

      {openSession && (
        <SessionChatModal
          session={openSession}
          transcript={transcript.transcript}
          loading={transcript.loading}
          error={transcript.error}
          onClose={() => setOpenSession(null)}
        />
      )}
    </div>
  )
}

/** One headline figure: a small label, the number and a line of context. */
function Stat({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <Card className="min-w-0 gap-1 px-5 py-4 shadow-none">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="text-2xl leading-tight font-bold tracking-tight break-words text-foreground tabular-nums">{value}</p>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </Card>
  )
}
