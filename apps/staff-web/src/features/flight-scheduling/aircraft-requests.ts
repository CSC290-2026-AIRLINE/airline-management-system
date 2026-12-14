// "Request aircraft": which gate failures offer it, and how an accepted request finds its previewed flight again.
import { localParts } from './format.ts'

export type AircraftRequestStatus = 'pending' | 'offered' | 'accepted' | 'rejected' | 'cancelled' | 'expired' | 'consumed'

export interface AircraftRequestRow {
  id: string
  purpose: 'new_flight' | 'replacement'
  route_id: string
  flight_number: string
  service_date: string
  dep_at: string
  arr_at: string
  reason: string[]
  note: string | null
  status: AircraftRequestStatus
  offered_aircraft_id: string | null
  response_note: string | null
}

// Another aircraft cannot lift a congestion limit, so congestion alone does not offer the button.
const AIRCRAFT_GATES = ['aircraft_unavailable', 'range_exceeded', 'aircraft_position', 'turnaround_short']

export const aircraftGateReasons = (violations: { kind?: string; detail: string }[] = []) =>
  violations.filter((v) => AIRCRAFT_GATES.includes(v.kind ?? '')).map((v) => v.detail)

/** The request that makes the API refuse another one: pending or offered, or an accepted new flight that is not confirmed yet. */
export const openRequestOf = (requests: AircraftRequestRow[]) =>
  requests.find((r) => r.status === 'pending' || r.status === 'offered' || (r.status === 'accepted' && r.purpose === 'new_flight'))

/** The accepted new-flight request of a previewed flight. Route and times must still be the ones that were requested. */
export function acceptedFor(
  requests: AircraftRequestRow[],
  flight: { flight: string; date: string; routeId: string; depAt: string; arrAt: string },
) {
  return requests.find(
    (r) =>
      r.status === 'accepted' &&
      r.purpose === 'new_flight' &&
      r.flight_number === flight.flight &&
      r.service_date.slice(0, 10) === flight.date &&
      r.route_id === flight.routeId &&
      Date.parse(r.dep_at) === Date.parse(flight.depAt) &&
      Date.parse(r.arr_at) === Date.parse(flight.arrAt),
  )
}

/**
 * The previewed rows an accepted request fills. A row that already holds an aircraft is left alone: staff chose it while the requests
 * were loading.
 */
export function fillable<T extends Parameters<typeof acceptedFor>[1] & { key: string; skipped: boolean; aircraft: string }>(
  previewed: T[],
  current: { key: string; aircraft: string }[],
  requests: AircraftRequestRow[],
) {
  return previewed.flatMap((r) => {
    const taken = r.skipped || current.some((c) => c.key === r.key && c.aircraft)
    const found = taken ? undefined : acceptedFor(requests, r)
    return found?.offered_aircraft_id ? [{ ...r, aircraft: found.offered_aircraft_id }] : []
  })
}

/** The preview line of a new-flight request, so staff can continue from it without typing the flight again. */
export function previewOfRequest(r: AircraftRequestRow, originZone: string, destinationZone: string) {
  const dep = localParts(r.dep_at, originZone)
  const arr = localParts(r.arr_at, destinationZone)
  return {
    flight: r.flight_number,
    date: r.service_date.slice(0, 10),
    routeId: r.route_id,
    depAt: r.dep_at,
    arrAt: r.arr_at,
    departs: dep.time,
    arrives: arr.time,
    overnight: arr.date > dep.date,
  }
}
