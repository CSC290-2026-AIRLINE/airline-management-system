import { requestJson, type FetchWithAuth } from '../../build-pairings/types/api'
import type { BuildPairingParams } from '../../build-pairings/types/types'
import type { FixOutcome, FixPublishData, PublishedRunSummary } from './types'

/**
 * Calls to `/api/crew-rostering/fix-publish`, through `fetchWithAuth` so every request
 * carries the staff access token. No cache: the page hook owns its state until the
 * shared TanStack Query setup lands.
 */

const BASE_PATH = '/api/crew-rostering/fix-publish'

export function createFixPublishApi(fetchWithAuth: FetchWithAuth) {
  const request = <T>(path: string, body?: unknown) =>
    requestJson<T>(fetchWithAuth, `${BASE_PATH}${path}`, body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) })
  const post = <T>(path: string, body: unknown = {}) => request<T>(path, body)

  return {
    getState: (params: BuildPairingParams) =>
      request<FixPublishData>(`/state?${new URLSearchParams({ dateFrom: params.dateFrom, dateTo: params.dateTo, base: params.base })}`),

    /** One run by its id, so a published roster reopens whatever else shares its window. */
    getRun: (rosterRunId: string) => request<FixPublishData>(`/runs/${rosterRunId}`),

    /** Every published run, newest first. */
    listPublished: () => request<PublishedRunSummary[]>('/published'),

    check: (rosterRunId: string) => post<FixPublishData>(`/runs/${rosterRunId}/check`),

    swap: (breakId: string, replacementId: string) => post<FixOutcome>(`/breaks/${breakId}/swap`, { replacementId }),

    override: (breakId: string, reason: string) => post<FixOutcome>(`/breaks/${breakId}/override`, { reason }),

    /** Takes everyone off the break's pairing, so it waits for the next round. Draft runs only. */
    moveToNextRound: (breakId: string) => post<FixOutcome>(`/breaks/${breakId}/next-round`),

    sickCall: (rosterRunId: string, input: { legId: string; memberId: string; reason: string }) =>
      post<FixOutcome>(`/runs/${rosterRunId}/sick-calls`, input),

    publish: (rosterRunId: string) => post<FixPublishData>(`/runs/${rosterRunId}/publish`),
  }
}
