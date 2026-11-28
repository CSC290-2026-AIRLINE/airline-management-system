// Business time for Feature 2 (occurred_at, detected_at, resolved_at, "has the flight started"). Iteration-03: this must be
// Feature 1's simulation clock, never the machine clock. Callers depend on this port and the module binds it to the shared
// SimulationClock; only audit columns such as updated_at read the machine clock.

export const FLIGHT_CLOCK = Symbol('FLIGHT_CLOCK')

export interface FlightClock {
  now(): Date
}
