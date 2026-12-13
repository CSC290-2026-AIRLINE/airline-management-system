// "Request aircraft": which gate failures offer it, and how an accepted request finds its previewed flight again.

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

/** The request still waiting for an answer or an accept; the API allows one per flight number and date. */
export const openRequestOf = (requests: AircraftRequestRow[]) => requests.find((r) => r.status === 'pending' || r.status === 'offered')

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
