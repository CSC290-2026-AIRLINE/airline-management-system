import { useEffect, useState } from 'react'
import {
  useBagDeliveryApi,
  type BagDelivery,
  type BagDeliveryDetail,
  type DeliveryChoiceBody,
  type HandOverBody,
} from '../api/bag-deliveries'
import { errorMessage } from './useFoundBags'
import { useRetryWhileUnreachable } from './useRetryWhileUnreachable'
import { usePoll } from './usePoll'

interface ListState {
  /** Which reload the data belongs to; while it differs from the current one, the list is loading. */
  forKey: number | null
  error: string | null
  deliveries: BagDelivery[]
}

interface DetailState {
  /** `<id>:<reload>` the data belongs to. */
  forKey: string | null
  error: string | null
  detail: BagDeliveryDetail | null
}

/**
 * Every delivery in the API's order (bags to send first, delivered last), and the one of the selected case with its
 * ownership checks. Every action reloads both, because a status change also changes the list row. A failed handover
 * reloads too, so the failed check shows up in the history.
 */
export function useBagDeliveries(selectedCaseId: string | undefined) {
  const api = useBagDeliveryApi()
  const [reloadKey, setReloadKey] = useState(0)
  const [list, setList] = useState<ListState>({ forKey: null, error: null, deliveries: [] })
  const [detail, setDetail] = useState<DetailState>({ forKey: null, error: null, detail: null })
  // The case's delivery, looked up by case when it is not in the capped list (`id: null`: the case has none).
  const [byCase, setByCase] = useState<{ forCase: string; id: string | null } | null>(null)
  const listedId = selectedCaseId ? list.deliveries.find((d) => d.reportId === selectedCaseId)?.id : undefined
  const lookUp = !!selectedCaseId && !listedId && list.forKey !== null
  const selectedId = listedId ?? (byCase && byCase.forCase === selectedCaseId ? (byCase.id ?? undefined) : undefined)
  const detailKey = selectedId ? `${selectedId}:${reloadKey}` : null

  useEffect(() => {
    if (!lookUp || !selectedCaseId) return
    let cancelled = false
    api
      .list(selectedCaseId)
      .then((rows) => {
        if (!cancelled) setByCase({ forCase: selectedCaseId, id: rows[0]?.id ?? null })
      })
      .catch(() => {
        if (!cancelled) setByCase({ forCase: selectedCaseId, id: null })
      })
    return () => {
      cancelled = true
    }
    // See below: the API functions are recreated every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedCaseId, lookUp])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const deliveries = await api.list()
        if (!cancelled) setList({ forKey: reloadKey, error: null, deliveries })
      } catch (e: unknown) {
        if (!cancelled) setList((prev) => ({ ...prev, forKey: reloadKey, error: errorMessage(e) }))
      }
    })()
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reloadKey])

  // Quiet refresh of the list only; the open delivery keeps its form state.
  usePoll(async () => {
    const deliveries = await api.list()
    setList((prev) => (prev.forKey === reloadKey ? { ...prev, error: null, deliveries } : prev))
  })

  useEffect(() => {
    if (!selectedId) return
    let cancelled = false
    ;(async () => {
      try {
        const row = await api.get(selectedId)
        if (!cancelled) setDetail({ forKey: detailKey, error: null, detail: row })
      } catch (e: unknown) {
        if (!cancelled) setDetail({ forKey: detailKey, error: errorMessage(e), detail: null })
      }
    })()
    return () => {
      cancelled = true
    }
    // See above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailKey])

  const reload = () => setReloadKey((k) => k + 1)
  useRetryWhileUnreachable(list.error, reload)

  async function run(action: () => Promise<unknown>): Promise<void> {
    try {
      await action()
    } finally {
      reload()
    }
  }

  const current = detail.detail?.id === selectedId ? detail.detail : null
  const selectedMissing = !!selectedCaseId && !listedId && byCase?.forCase === selectedCaseId && byCase.id === null

  return {
    deliveries: list.deliveries,
    listError: list.error,
    // Keep showing the old rows during a reload after an action, so the cards do not flash.
    loading: list.forKey === null,
    detail: current,
    detailError: detail.forKey === detailKey ? detail.error : null,
    /** The selected case has a delivery row (false while the list or the lookup by case is still loading). */
    selectedFound: !!selectedId,
    /** The selected case is known to have no delivery: it is in neither the list nor the lookup by case. */
    selectedMissing,
    detailLoading: !!selectedCaseId && !current && !selectedMissing && (list.forKey === null || !selectedId || detail.forKey !== detailKey),
    reload,
    recordChoice: (id: string, body: DeliveryChoiceBody) => run(() => api.recordChoice(id, body)),
    setStatus: (id: string, status: 'in_transit' | 'ready_for_pickup') => run(() => api.setStatus(id, status)),
    handOver: (id: string, body: HandOverBody) => run(() => api.handOver(id, body)),
  }
}
