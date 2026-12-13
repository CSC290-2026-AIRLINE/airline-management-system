import { useCallback, useEffect, useState } from 'react'
import { useGetReportOverview, useListReportSessions } from '../api/reports'
import type { ReportOverview, ReportPeriod, ReportSession } from '../types'
export interface ReportsOverviewState {
  loading: boolean
  /** Set when the API call failed; there is then nothing to show. */
  error: string | null
  overview: ReportOverview | null
  sessions: ReportSession[]
  /** How many sessions exist in total, not just the rows on screen. */
  totalSessions: number
  /** Refetch in place. */
  reload: () => void
}

const EMPTY_SESSIONS: ReportSession[] = []

/**
 * Loads the overview (stat cards + sessions-per-day series) and the latest sessions of one reporting period.
 *
 * A failed request sets `error` and leaves nothing to show, so the screen can say so and offer a retry.
 */
export function useReportsOverview(period: ReportPeriod): ReportsOverviewState {
  const getReportOverview = useGetReportOverview()
  const listReportSessions = useListReportSessions()

  const [state, setState] = useState<{
    loading: boolean
    error: string | null
    overview: ReportOverview | null
    sessions: ReportSession[]
    totalSessions: number
  }>({ loading: true, error: null, overview: null, sessions: EMPTY_SESSIONS, totalSessions: 0 })

  /** Bumped by `reload()` so Retry refetches in place instead of reloading the whole page. */
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setState((prev) => ({ ...prev, loading: true, error: null }))
      try {
        const [overview, page] = await Promise.all([getReportOverview(period), listReportSessions({ period, limit: 7 })])
        if (cancelled) return
        setState({
          loading: false,
          error: null,
          overview,
          sessions: page.items,
          totalSessions: page.total,
        })
      } catch (e: unknown) {
        if (cancelled) return
        setState({
          loading: false,
          error: e instanceof Error ? e.message : String(e),
          overview: null,
          sessions: EMPTY_SESSIONS,
          totalSessions: 0,
        })
      }
    })()
    return () => {
      cancelled = true
    }
    // The fetch helpers are rebuilt every render, so they cannot be dependencies. `reloadKey` is the retry signal.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period, reloadKey])

  const reload = useCallback(() => {
    setReloadKey((key) => key + 1)
  }, [])

  return { ...state, reload }
}
