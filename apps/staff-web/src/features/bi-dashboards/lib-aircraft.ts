/**
 * The aircraft that were in service on at least one day of the range. An aircraft outside service for the whole range
 * has no per-day figure and is not part of the fleet for those dates, so the fleet count and the ranking leave it out.
 */
export function inServiceAircraft<T extends { available_days: number; out_of_service_days: number }>(aircraft: T[]): T[] {
  return aircraft.filter((a) => a.available_days + a.out_of_service_days > 0)
}
