export interface WindowSettings {
  checkInOpensHours: number
  checkInClosesMinutes: number
  boardingStartsMinutes: number
}

export const DEFAULT_WINDOW_SETTINGS: WindowSettings = {
  checkInOpensHours: 24,
  checkInClosesMinutes: 60,
  boardingStartsMinutes: 40,
}

export interface Window {
  opensAt: Date
  closesAt: Date
  boardingAt: Date
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE

/** Derived from the current departure every time, so an F2 delay moves the window with no stored state. */
export function computeWindow(depAt: Date, settings: WindowSettings): Window {
  return {
    opensAt: new Date(depAt.getTime() - settings.checkInOpensHours * HOUR),
    closesAt: new Date(depAt.getTime() - settings.checkInClosesMinutes * MINUTE),
    boardingAt: new Date(depAt.getTime() - settings.boardingStartsMinutes * MINUTE),
  }
}

/** Opens at the first instant of the window, closes at the first instant outside it. */
export function isWindowOpen(now: Date, window: { opensAt: Date; closesAt: Date }): boolean {
  return window.opensAt.getTime() <= now.getTime() && now.getTime() < window.closesAt.getTime()
}

/** How long after its departure a flight stays on the counter and gate screens: long enough to close the gate. */
export const RECENT_DEPARTURE_HOURS = 12

/**
 * The flights the counter and the gate work with: the ones that left in the last hours and the ones whose check-in is
 * open or opens within a day.
 */
export function workingWindow(now: Date, settings: WindowSettings): { from: Date; to: Date } {
  return {
    from: new Date(now.getTime() - RECENT_DEPARTURE_HOURS * HOUR),
    to: new Date(now.getTime() + Math.max(settings.checkInOpensHours, 24) * HOUR),
  }
}
