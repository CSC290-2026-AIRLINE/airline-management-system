import { useEffect, useState } from 'react'
import {
  useLostReportApi,
  type AddBagCostBody,
  type BagCostSummary,
  type LostReportCase,
  type LostReportSummary,
} from '../api/lost-reports'
import { errorMessage } from './useFoundBags'
import { useRetryWhileUnreachable } from './useRetryWhileUnreachable'
import { usePoll } from './usePoll'
import { liveCaseNumber } from '../live-case'

interface ListState {
  /** Which reload the data belongs to; while it differs from the current one, the list is loading. */
  forKey: number | null
  error: string | null
  cases: LostReportCase[]
  /** The KPI counts, from the server: the list is capped at the newest cases, so it cannot be counted on the client. */
  summary: LostReportSummary | null
}

/** The newest lost bag cases (the API's order, capped) and the KPI counts over every case. The page filters on the client. */
export function useLostReports() {
  const api = useLostReportApi()
  const [reloadKey, setReloadKey] = useState(0)
  const [state, setState] = useState<ListState>({ forKey: null, error: null, cases: [], summary: null })

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const [cases, summary] = await Promise.all([api.list(), api.summary()])
        if (!cancelled) setState({ forKey: reloadKey, error: null, cases, summary })
      } catch (e: unknown) {
        if (!cancelled) setState((prev) => ({ ...prev, forKey: reloadKey, error: errorMessage(e) }))
      }
    })()
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey])

  // Quiet refresh: swap in fresh rows only when no reload is in flight, so nothing flashes.
  usePoll(async () => {
    const [cases, summary] = await Promise.all([api.list(), api.summary()])
    setState((prev) => (prev.forKey === reloadKey ? { ...prev, error: null, cases, summary } : prev))
  })

  const { forKey, ...data } = state
  const reload = () => setReloadKey((k) => k + 1)
  useRetryWhileUnreachable(state.error, reload)

  return { ...data, loading: forKey !== reloadKey, reload }
}

/**
 * The selected case. It comes from the loaded list when it is there; a case older than the capped list (opened from a
 * link) is loaded by id instead. `reload` refetches that copy after an action changes the case.
 */
export function useSelectedLostReport(id: string | undefined, listed: LostReportCase | undefined, listLoading: boolean) {
  const api = useLostReportApi()
  const [reloadKey, setReloadKey] = useState(0)
  const [state, setState] = useState<{ forKey: string | null; report: LostReportCase | null }>({ forKey: null, report: null })
  const key = id && !listed && !listLoading ? `${id}:${reloadKey}` : null

  useEffect(() => {
    if (!key || !id) return
    let cancelled = false
    api
      .get(id)
      .catch(() => null)
      .then((report) => {
        if (!cancelled) setState({ forKey: key, report })
      })
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  // Keep the last copy during a refetch of the same case, so the card does not flash.
  const report = listed ?? (state.report && state.report.id === id ? state.report : undefined)
  return { report, reload: () => setReloadKey((k) => k + 1) }
}

interface CostState {
  /** The case id this data belongs to. */
  forId: string | null
  error: string | null
  summary: BagCostSummary | null
}

/** The recovery costs of one case. Adding or removing a cost reloads the list, so the total always comes from the server. */
export function useCaseCosts(reportId: string | undefined) {
  const api = useLostReportApi()
  const [reloadKey, setReloadKey] = useState(0)
  const [state, setState] = useState<CostState>({ forId: null, error: null, summary: null })
  const key = reportId ? `${reportId}:${reloadKey}` : null

  useEffect(() => {
    if (!reportId) return
    let cancelled = false
    ;(async () => {
      try {
        const summary = await api.costs(reportId)
        if (!cancelled) setState({ forId: key, error: null, summary })
      } catch (e: unknown) {
        if (!cancelled) setState({ forId: key, error: errorMessage(e), summary: null })
      }
    })()
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  async function add(body: AddBagCostBody): Promise<void> {
    if (!reportId) return
    await api.addCost(reportId, body)
    setReloadKey((k) => k + 1)
  }

  async function remove(costId: string): Promise<void> {
    if (!reportId) return
    await api.removeCost(reportId, costId)
    setReloadKey((k) => k + 1)
  }

  const fresh = state.forId === key
  return {
    // Keep showing the old rows while a reload after add or remove is in flight, so the card does not flash.
    summary: state.summary?.reportId === reportId ? state.summary : null,
    error: fresh ? state.error : null,
    loading: !fresh && state.summary?.reportId !== reportId,
    add,
    remove,
  }
}

/**
 * Whether a tag already has a live case, so "Open case for owner" is offered only when it has none. Until the answer is
 * in, `checked` is false. A failed lookup counts as no live case: the backend still refuses a second case (REPORT_EXISTS).
 */
export function useLiveCaseForTag(tagNumber: string | null | undefined) {
  const api = useLostReportApi()
  const [state, setState] = useState<{ forTag: string | null; caseNumber: string | null }>({ forTag: null, caseNumber: null })

  useEffect(() => {
    if (!tagNumber) return
    let cancelled = false
    api
      .listByTag(tagNumber)
      .then(liveCaseNumber)
      .catch(() => null)
      .then((caseNumber) => {
        if (!cancelled) setState({ forTag: tagNumber, caseNumber })
      })
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tagNumber])

  const checked = !!tagNumber && state.forTag === tagNumber
  return { checked, caseNumber: checked ? state.caseNumber : null }
}
