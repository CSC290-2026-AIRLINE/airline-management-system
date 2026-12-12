import { requestJson, type Fetcher } from './http'
import type { AircraftRequest, AircraftRequestPage, AircraftRequestStatus } from '../types'

/** The G02 module owns these routes. Everything here follows the "Request aircraft" proposal, section 6. */
const BASE = '/api/flight-scheduling/aircraft-requests'

export type RespondPayload = { decision: 'offer'; aircraft_id: string } | { decision: 'reject'; response_note: string }

export const PAGE_SIZE = 20

export const listAircraftRequests = (
  fetcher: Fetcher,
  options: { status?: AircraftRequestStatus; cursor?: string | null } = {},
): Promise<AircraftRequestPage> => {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE) })
  if (options.status) {
    query.set('status', options.status)
  }
  if (options.cursor) {
    query.set('cursor', options.cursor)
  }
  return requestJson<AircraftRequestPage>(fetcher, `${BASE}?${query.toString()}`)
}

export const getAircraftRequest = (fetcher: Fetcher, id: string): Promise<AircraftRequest> =>
  requestJson<AircraftRequest>(fetcher, `${BASE}/${encodeURIComponent(id)}`)

export const respondToAircraftRequest = (fetcher: Fetcher, id: string, payload: RespondPayload): Promise<AircraftRequest> =>
  requestJson<AircraftRequest>(fetcher, `${BASE}/${encodeURIComponent(id)}/respond`, {
    method: 'POST',
    body: JSON.stringify(payload),
  })
