/**
 * All fix-publish state in one place.
 *
 * The roster, its breaks and the candidate lists live in the backend
 * (`/api/crew-rostering/fix-publish`). Every edit — a swap, an override, a sick call, a
 * publish, a re-check — is one request that answers with the whole page state, so the
 * list on the left, the panel on the right and the closed table can never disagree: they
 * are all read from the same answer. The hook keeps only what the server does not:
 * which item is selected, and the sentences about the edit just made.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { useAppAuth } from '../../../../auth/AuthProvider'
import { createBuildPairingsApi } from '../../build-pairings/types/api'
import { formatDateRange, todayAndTomorrow } from '../../build-pairings/types/format'
import type { BuildPairingParams } from '../../build-pairings/types/types'
import { DEFAULT_PARAMS } from '../../assign-crew/types/mock-data'
import { parseWindowSearch } from '../../shared/window-search'
import { draftRunWindow } from '../../shared/run-window'
import type { NotCrewedPairing } from '../../shared/not-crewed-note'
import { createFixPublishApi } from './api'
import { covers } from './labels'
import type {
  Cancellation,
  FixBreak,
  FixOutcome,
  FixPublishData,
  FlightChange,
  LegAssignment,
  PageBanner,
  PublishCheck,
  RosterStatus,
  RunInfo,
  RuleLimits,
} from './types'

export type LoadState = 'idle' | 'loading' | 'error'

const NOT_SIGNED_IN = 'Could not sign in to the API. Sign out, sign in again, and check that the backend is running on port 8080.'

export interface FixPublishState {
  params: BuildPairingParams
  rosterRun: RunInfo | null
  limits: RuleLimits | null
  loadState: LoadState
  /** Why the last load or edit failed, in the backend's words. */
  loadError: string | null
  /** True while an edit is in flight, so a second click does not send a second one. */
  isBusy: boolean
  assignments: LegAssignment[]
  /** Every open and closed item, in the order the left list numbers them. */
  breaks: FixBreak[]
  openBreaks: FixBreak[]
  selectedBreak: FixBreak | null
  selectBreak: (id: string) => void
  status: RosterStatus
  /** `Draft` or `Published` — the label on the run badge. */
  rosterStatusLabel: string
  /** `Open breaks`, `Sick call` or `Uncovered leg`; null when there is nothing open. */
  heading: string | null
  /** How many items the run has ever had, so the progress bar has a fixed length. */
  totalItems: number
  /** The green sentence describing the fix that was just applied. */
  fixNotice: string | null
  /** The full-width strip above the workspace. */
  banner: PageBanner | null
  canPublish: boolean
  publishChecks: PublishCheck[]
  publish: () => void
  /** Puts each chosen person on the seat, one request after the other; the first rejection stops the rest. */
  swapIn: (breakId: string, candidateIds: readonly string[]) => void
  overrideBreak: (breakId: string, reason: string) => void
  /** Takes everyone off the item's pairing, so it waits for the next round instead of blocking this one. */
  moveToNextRound: (breakId: string) => void
  /** Deletes a pairing from this draft roster; its flights go back to Build pairings. */
  removePairing: (pairingId: string, pairingCode: string) => void
  /** True once a seat a sick call left open has been refilled. */
  isUpdated: boolean
  raiseSickCall: (legId: string, memberId: string, reason: string) => void
  /** Selects the open item on a leg, for the roster table's `Find cover` button. */
  coverLeg: (legId: string) => void
  /** Re-reads the flights and re-checks every rule, for when Feature 2 has moved something. */
  recheck: () => void
  /** The roster row the published table needs for one leg. */
  rosterFor: (legId: string) => LegAssignment | undefined
  /** Legs that are still missing a seat. */
  uncoveredLegIds: readonly string[]
  /** Pairings left in a new draft run after this roster was published: the next round starts in Assign crew with these. */
  remainingPairings: number
  /** Pairings nobody is on, which publishing moves to a new draft run. */
  notCrewed: readonly NotCrewedPairing[]
  /** What Feature 2 changed on this roster's flights since they were paired, newest first. */
  flightChanges: readonly FlightChange[]
  /** Cancelled flights taken off this roster's pairings, newest first. */
  cancellations: readonly Cancellation[]
  /** The URL asked to open straight in the fix workspace. */
  startInFix: boolean
}

export function useFixPublish(): FixPublishState {
  const { accessToken, isLoading: authLoading, fetchWithAuth } = useAppAuth()
  // `fetchWithAuth` is a new function on every provider render. Reading it through a ref
  // keeps `getApi` stable, so the load effect runs when the window changes, not on every render.
  const fetchRef = useRef(fetchWithAuth)
  useEffect(() => {
    fetchRef.current = fetchWithAuth
  }, [fetchWithAuth])
  const getApi = useCallback(() => createFixPublishApi(fetchRef.current), [])
  const signedIn = accessToken !== null

  const search = useSearch({ strict: false }) as Record<string, unknown>
  const [params, setParams] = useState<BuildPairingParams>(() => ({
    ...DEFAULT_PARAMS,
    ...todayAndTomorrow(),
    ...parseWindowSearch(search),
  }))
  // A run named in the URL (a published roster reopened from the history page) wins over the window, which could
  // hold a newer draft beside it.
  const [{ runId: runIdFromUrl, fix: startInFix = false }] = useState(() => parseWindowSearch(search))
  // Publishing can leave the uncrewed pairings in a new draft run for the same window, and a lookup by window opens a draft
  // first. So after a publish the page stays on the run it published: coming back to the tab must not swap it for that draft.
  // A ref, not state: the publish answer is already on screen, so setting it must not start a reload of its own.
  const publishedRunIdRef = useRef<string | undefined>(undefined)
  const navigate = useNavigate()
  // Opened without dates or a run (from the sidebar), the page first looks for a draft run in today's window and opens it
  // on its own dates, the same as Build pairings and Assign crew, before loading anything.
  const [windowReady, setWindowReady] = useState(() => {
    const fromUrl = parseWindowSearch(search)
    return fromUrl.runId !== undefined || fromUrl.dateFrom !== undefined || fromUrl.dateTo !== undefined
  })

  const [data, setData] = useState<FixPublishData | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [loadState, setLoadState] = useState<LoadState>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  // Kept apart from `loadError`, so the reload on coming back to the tab does not wipe why the last edit was refused.
  const [editError, setEditError] = useState<string | null>(null)
  const [isBusy, setIsBusy] = useState(false)
  const [fixNotice, setFixNotice] = useState<string | null>(null)
  const [updateNote, setUpdateNote] = useState<string | null>(null)
  // Rescheduling a flight or adding a crew profile happens in another tab. Coming back to this one re-checks the roster, so the
  // new times and the new person are in the list without a reload. Never in the middle of an edit, which reloads by itself.
  const [returnedAt, setReturnedAt] = useState(0)
  const busyRef = useRef(false)
  // Bumped by every load and every edit. A load answers only if nothing started after it, so a reload still on its way when an
  // edit (such as Publish) starts cannot overwrite the edit's answer with the roster as it was before.
  const loadSeqRef = useRef(0)
  useEffect(() => {
    busyRef.current = isBusy
  }, [isBusy])
  useEffect(() => {
    // A tab switch fires `visibilitychange`; a window beside this one never hides it, so coming back to it only fires `focus`.
    // A tab switch fires both, so the second one inside a moment is skipped.
    let last = 0
    const onShow = () => {
      if (document.visibilityState !== 'visible' || busyRef.current) return
      const now = Date.now()
      if (now - last < 1500) return
      last = now
      setReturnedAt(now)
    }
    document.addEventListener('visibilitychange', onShow)
    window.addEventListener('focus', onShow)
    return () => {
      document.removeEventListener('visibilitychange', onShow)
      window.removeEventListener('focus', onShow)
    }
  }, [])

  useEffect(() => {
    if (!signedIn || windowReady) return
    let cancelled = false
    void draftRunWindow(fetchRef.current, params).then((runWindow) => {
      if (cancelled) return
      if (runWindow) setParams((current) => ({ ...current, ...runWindow }))
      setWindowReady(true)
    })
    return () => {
      cancelled = true
    }
  }, [signedIn, windowReady, params])

  useEffect(() => {
    if (!signedIn || !windowReady) return
    let cancelled = false
    const seq = ++loadSeqRef.current
    const stale = () => cancelled || seq !== loadSeqRef.current
    const api = getApi()
    const runId = runIdFromUrl ?? publishedRunIdRef.current
    ;(runId ? api.getRun(runId) : api.getState(params))
      // Opening the page re-checks every rule first, so the breaks shown are what the rules say
      // about the roster as it is now, and a run nobody has crewed yet cannot look ready to publish.
      .then((loaded) => (loaded.rosterRun ? api.check(loaded.rosterRun.id) : loaded))
      .then((loaded) => {
        if (stale()) return
        setData(loaded)
        // A reload that works clears the error an earlier failed one left, so a passing blip does not stay on screen.
        setLoadError(null)
        setLoadState('idle')
      })
      .catch((error: unknown) => {
        if (stale()) return
        setLoadError(error instanceof Error ? error.message : 'Could not load the roster.')
        setLoadState('error')
      })
    return () => {
      cancelled = true
    }
  }, [getApi, signedIn, windowReady, params, runIdFromUrl, returnedAt])

  const breaks = useMemo(() => [...(data?.breaks ?? [])].sort((a, b) => a.position - b.position), [data])
  const openBreaks = useMemo(() => breaks.filter((item) => item.resolution === undefined), [breaks])
  const status: RosterStatus = data?.rosterRun?.status === 'published' ? 'published' : 'draft'
  const selectedBreak = breaks.find((item) => item.id === selectedId) ?? openBreaks[0] ?? null
  const canPublish = data?.rosterRun != null && openBreaks.length === 0 && status === 'draft' && !isBusy

  /** Runs an edit, shows its failure as the page error, and keeps the page usable either way. */
  const edit = useCallback(async (write: () => Promise<FixOutcome | FixPublishData>): Promise<FixOutcome | FixPublishData | null> => {
    setIsBusy(true)
    setLoadError(null)
    setEditError(null)
    loadSeqRef.current += 1
    try {
      const answer = await write()
      setData('state' in answer ? answer.state : answer)
      return answer
    } catch (error) {
      setEditError(error instanceof Error ? error.message : 'Something went wrong. Try again.')
      // A refused edit brings no new roster, and it made any reload still on its way count as stale, so load again.
      setReturnedAt(Date.now())
      return null
    } finally {
      setIsBusy(false)
    }
  }, [])

  const swapIn = useCallback(
    (breakId: string, candidateIds: readonly string[]) => {
      if (isBusy || candidateIds.length === 0) return
      const target = breaks.find((item) => item.id === breakId)
      const nameOf = (id: string) => target?.replacement?.candidates.find((candidate) => candidate.member.id === id)?.member.name
      // Everyone a swap went through for, so the notice names all of them, not only the last.
      const added: string[] = []
      let stoppedBy: string | null = null
      void edit(async () => {
        let last: FixOutcome | null = null
        for (const candidateId of candidateIds) {
          try {
            last = await getApi().swap(breakId, candidateId)
            added.push(nameOf(candidateId) ?? 'A replacement')
          } catch (error) {
            // The first one failing is the whole edit failing; a later one leaves what was already added in place.
            if (!last) throw error
            stoppedBy = error instanceof Error ? error.message : 'A swap failed.'
            break
          }
          if (last.closed) break
        }
        return last as FixOutcome
      }).then((answer) => {
        if (stoppedBy) setEditError(stoppedBy)
        if (!answer || !('banner' in answer)) return
        const names = added.length > 1 ? `${added.slice(0, -1).join(', ')} and ${added[added.length - 1]}` : (added[0] ?? 'A replacement')
        // One person: the backend's notice already says it. Several: each swap's notice names only its own person.
        setFixNotice(
          added.length > 1 && target
            ? answer.closed
              ? `${target.code} fixed · ${names} added on ${target.flightNumber}. Re-checked: this rule passes.`
              : `${names} were put on ${target.flightNumber}, but ${target.code} is still open. See the item for what is left.`
            : answer.banner,
        )
        // A seat still short keeps its item selected, so the next one can be added straight away.
        if (answer.closed) setSelectedId(null)
        // On a live roster, filling an empty seat is the "roster updated" moment.
        if (answer.closed && status === 'published' && target) {
          setUpdateNote(`${names} filled the open ${added.length > 1 ? 'seats' : 'seat'} on ${target.flightNumber}.`)
        }
      })
    },
    [breaks, edit, getApi, isBusy, status],
  )

  const overrideBreak = useCallback(
    (breakId: string, reason: string) => {
      if (isBusy) return
      void edit(() => getApi().override(breakId, reason)).then((answer) => {
        if (!answer || !('banner' in answer)) return
        setFixNotice(answer.banner)
        setSelectedId(null)
      })
    },
    [edit, getApi, isBusy],
  )

  const moveToNextRound = useCallback(
    (breakId: string) => {
      if (isBusy) return
      void edit(() => getApi().moveToNextRound(breakId)).then((answer) => {
        if (!answer || !('banner' in answer)) return
        setFixNotice(answer.banner)
        setSelectedId(null)
      })
    },
    [edit, getApi, isBusy],
  )

  const removePairing = useCallback(
    (pairingId: string, pairingCode: string) => {
      const runId = data?.rosterRun?.id
      if (!runId || isBusy) return
      // Build pairings owns deleting a pairing (with its audit line); the re-check then reads the run without it.
      void edit(async () => {
        await createBuildPairingsApi(fetchRef.current).deletePairing(pairingId)
        return getApi().check(runId)
      }).then((answer) => {
        if (!answer) return
        setFixNotice(`${pairingCode} taken out of this roster. Its flights are back in Build pairings to pair again.`)
        setSelectedId(null)
      })
    },
    [data, edit, getApi, isBusy],
  )

  const raiseSickCall = useCallback(
    (legId: string, memberId: string, reason: string) => {
      const runId = data?.rosterRun?.id
      if (!runId || isBusy) return
      void edit(() => getApi().sickCall(runId, { legId, memberId, reason })).then((answer) => {
        if (!answer || !('state' in answer)) return
        setFixNotice(null)
        setUpdateNote(null)
        setSelectedId(answer.state.breaks.find((item) => covers(item, legId) && item.resolution === undefined)?.id ?? null)
      })
    },
    [data, edit, getApi, isBusy],
  )

  const publish = useCallback(() => {
    const runId = data?.rosterRun?.id
    if (!runId || !canPublish) return
    void edit(() => getApi().publish(runId)).then((outcome) => {
      setSelectedId(null)
      if (!outcome) return
      // Keep this run on screen when the tab is shown again, and in the URL so a full reload stays on it too.
      publishedRunIdRef.current = runId
      void navigate({ to: '.', search: (previous: Record<string, unknown>) => ({ ...previous, runId }), replace: true })
    })
  }, [canPublish, data, edit, getApi, navigate])

  const recheck = useCallback(() => {
    const runId = data?.rosterRun?.id
    if (!runId || isBusy) return
    void edit(() => getApi().check(runId)).then(() => setFixNotice(null))
  }, [data, edit, getApi, isBusy])

  const coverLeg = useCallback(
    (legId: string) => {
      const item = openBreaks.find((open) => covers(open, legId))
      if (item) setSelectedId(item.id)
    },
    [openBreaks],
  )

  const rosterFor = useCallback((legId: string) => data?.assignments.find((assignment) => assignment.leg.legId === legId), [data])

  const banner = useMemo<PageBanner | null>(() => {
    if (!data?.rosterRun) return null

    if (status === 'published') {
      const uncovered = openBreaks.find((item) => item.code === 'NO_LEGAL_CREW' || item.removed)
      if (uncovered) {
        return {
          tone: 'warning',
          text: `Roster published · ${uncovered.flightNumber} is not covered: ${uncovered.shortDetail} (${uncovered.code}).`,
        }
      }
      if (updateNote) return { tone: 'success', text: `Roster updated · ${updateNote}` }
      const range = formatDateRange(data.rosterRun.dateFrom, data.rosterRun.dateTo)
      const left = data.remainingPairings
      return {
        tone: 'success',
        text: `Roster published · ${range} · ${data.assignments.length} legs.${
          left > 0 ? ` ${left} ${left === 1 ? 'pairing is' : 'pairings are'} still to crew: continue in Assign crew.` : ''
        } Crew with an email on file have been emailed their duties (Feature 13).`,
      }
    }

    const closed = breaks.filter((item) => item.resolution !== undefined)
    if (openBreaks.length === 0 && closed.length === 0) {
      return { tone: 'success', text: 'No rule breaks · every leg passes the law and company rules. The roster is ready to publish.' }
    }
    if (openBreaks.length === 0) {
      const overridden = closed.filter((item) => item.resolution?.kind === 'overridden').length
      const fixed = closed.length - overridden
      return {
        tone: 'success',
        text:
          overridden > 0
            ? `All breaks closed · ${fixed} fixed, ${overridden} overridden with a reason. The roster is ready to publish.`
            : 'All breaks fixed · the roster is legal and ready to publish.',
        shortText:
          overridden > 0 ? `All breaks closed · ${fixed} fixed, ${overridden} overridden with a reason. Ready to publish.` : undefined,
      }
    }

    return null
  }, [breaks, data, openBreaks, status, updateNote])

  const heading = useMemo(() => {
    if (openBreaks.length === 0) return null
    const seats = openBreaks.filter((item) => item.code === 'NO_LEGAL_CREW')
    if (status !== 'published' || seats.length === 0) return 'Open breaks'
    return seats.some((item) => (item.replacement?.allowedCount ?? 0) > 0) ? 'Sick call' : 'Uncovered leg'
  }, [openBreaks, status])

  return {
    params,
    rosterRun: data?.rosterRun ?? null,
    limits: data?.limits ?? null,
    // Without a token the load effect never runs, so say why instead of loading forever.
    loadState: signedIn ? loadState : authLoading ? 'loading' : 'error',
    loadError: signedIn ? (editError ?? loadError) : authLoading ? null : NOT_SIGNED_IN,
    isBusy,
    assignments: data?.assignments ?? [],
    breaks,
    openBreaks,
    selectedBreak,
    selectBreak: setSelectedId,
    status,
    rosterStatusLabel: status === 'published' ? 'Published' : data?.rosterRun ? 'Draft' : 'Not committed',
    heading,
    totalItems: breaks.length,
    fixNotice,
    banner,
    canPublish,
    publishChecks: data?.publishChecks ?? [],
    publish,
    swapIn,
    overrideBreak,
    moveToNextRound,
    removePairing,
    isUpdated: updateNote !== null,
    raiseSickCall,
    coverLeg,
    recheck,
    rosterFor,
    uncoveredLegIds: data?.uncoveredLegIds ?? [],
    remainingPairings: data?.remainingPairings ?? 0,
    notCrewed: data?.notCrewed ?? [],
    flightChanges: data?.flightChanges ?? [],
    cancellations: data?.cancellations ?? [],
    startInFix,
  }
}
