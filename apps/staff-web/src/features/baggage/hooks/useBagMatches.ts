import { useEffect, useState } from 'react'
import { useBagMatchApi, type BagMatch } from '../api/bag-matches'
import { useFoundBagApi, type FoundBag } from '../api/found-bags'
import { errorMessage } from './useFoundBags'
import { useRetryWhileUnreachable } from './useRetryWhileUnreachable'
import { usePoll } from './usePoll'

interface ListState {
  /** `<reportId>:<reload>` the data belongs to; while it differs from the current one, the list is loading. */
  forKey: string | null
  error: string | null
  matches: BagMatch[]
}

/**
 * Matches in the API's review order (open first, strong on top): every one for Match review, or with `forCase` only the
 * matches of that case (none while no case is picked), so a case never misses a match that fell outside the capped list.
 * Linking, confirming and rejecting reload the list, because confirming also rejects other matches.
 */
export function useBagMatches(forCase?: { reportId: string | undefined }) {
  const api = useBagMatchApi()
  const [reloadKey, setReloadKey] = useState(0)
  const [state, setState] = useState<ListState>({ forKey: null, error: null, matches: [] })
  const reportId = forCase?.reportId
  const idle = !!forCase && !reportId
  const key = `${reportId ?? ''}:${reloadKey}`

  useEffect(() => {
    if (idle) return
    let cancelled = false
    ;(async () => {
      try {
        const matches = await api.list(reportId)
        if (!cancelled) setState({ forKey: key, error: null, matches })
      } catch (e: unknown) {
        if (!cancelled) setState((prev) => ({ ...prev, forKey: key, error: errorMessage(e) }))
      }
    })()
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, idle])

  // Quiet refresh: swap in fresh rows only when no reload is in flight, so nothing flashes.
  usePoll(async () => {
    if (idle) return
    const matches = await api.list(reportId)
    setState((prev) => (prev.forKey === key ? { ...prev, error: null, matches } : prev))
  })

  const reload = () => setReloadKey((k) => k + 1)
  useRetryWhileUnreachable(state.error, reload)

  async function link(reportId: string, foundBagId: string): Promise<BagMatch> {
    const match = await api.link(reportId, foundBagId)
    reload()
    return match
  }

  async function confirm(id: string, note: string): Promise<BagMatch> {
    const match = await api.confirm(id, note)
    reload()
    return match
  }

  async function reject(id: string, note?: string): Promise<BagMatch> {
    const match = await api.reject(id, note)
    reload()
    return match
  }

  const { forKey, ...data } = state
  if (idle) return { matches: [] as BagMatch[], error: null, loading: false, reload, link, confirm, reject }
  // Keep showing the old rows during a reload after an action, so the cards do not flash. Rows of another case never show.
  const sameCase = forKey?.split(':')[0] === (reportId ?? '')
  return { ...data, matches: sameCase ? data.matches : [], loading: !sameCase, reload, link, confirm, reject }
}

/**
 * The selected match. It comes from the loaded queue when it is there; one outside the capped queue (opened from a link)
 * is loaded by id. It is fetched again whenever the queue reloads, so a confirm or reject shows.
 */
export function useSelectedMatch(id: string | undefined, listed: BagMatch | undefined, queueLoading: boolean, queue: BagMatch[]) {
  const api = useBagMatchApi()
  const [fetched, setFetched] = useState<BagMatch | null>(null)
  const missing = !!id && !listed && !queueLoading

  useEffect(() => {
    if (!missing || !id) return
    let cancelled = false
    api
      .get(id)
      .catch(() => null)
      .then((match) => {
        if (!cancelled) setFetched(match)
      })
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, missing, queue])

  return listed ?? (fetched && fetched.id === id ? fetched : undefined)
}

/** Held found bags, for "Link a found bag by hand". Loads when `enabled` turns on. */
export function useHeldBags(enabled: boolean) {
  const api = useFoundBagApi()
  const [bags, setBags] = useState<FoundBag[]>([])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    api
      .list('held')
      .then((rows) => {
        if (!cancelled) setBags(rows)
      })
      .catch(() => {
        if (!cancelled) setBags([])
      })
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled])

  return bags
}
