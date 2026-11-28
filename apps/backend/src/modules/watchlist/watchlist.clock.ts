// Feature-local port for business time; the module binds it to the shared SimulationClock.
export abstract class WatchlistClock {
  abstract now(): Date
}
