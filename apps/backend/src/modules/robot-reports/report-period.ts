export const REPORT_PERIODS = ['today', '7days', '30days', '3months', '12months'] as const
export type ReportPeriod = (typeof REPORT_PERIODS)[number]

/** Days of each window, today included. The months are counted as 90 and 365 days, so every window is a whole number of days. */
const PERIOD_DAYS: Record<ReportPeriod, number> = { today: 1, '7days': 7, '30days': 30, '3months': 90, '12months': 365 }

/** Days are cut in Bangkok time, like Features 6 and 14. Bangkok has no daylight saving, so a fixed offset is exact. */
export const REPORT_TIME_ZONE = 'Asia/Bangkok'
const OFFSET_MS = 7 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

/** The Bangkok calendar day (`YYYY-MM-DD`) an instant falls on. */
export function bangkokDay(instant: Date): string {
  return new Date(instant.getTime() + OFFSET_MS).toISOString().slice(0, 10)
}

/** The instant a Bangkok calendar day starts. */
export function startOfBangkokDay(day: string): Date {
  return new Date(Date.parse(`${day}T00:00:00Z`) - OFFSET_MS)
}

export function addDays(day: string, days: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

export interface ReportWindow {
  /** First day of the window, `YYYY-MM-DD`. */
  firstDay: string
  /** Last day of the window, which is today. */
  lastDay: string
  /** Every day of the window, oldest first. */
  days: string[]
  /** Start of the first day. */
  from: Date
  /** The start of the day after the last one. A session belongs to the window when `from <= started_at < to`. */
  to: Date
  /** Start of the window of the same length just before this one. */
  previousFrom: Date
  /**
   * End of the previous window: `now` moved back by the window's length. Today is only partly over, so the previous
   * window stops at the same time of day, and "vs previous" compares like with like.
   */
  previousTo: Date
}

export function reportWindow(period: ReportPeriod, now: Date): ReportWindow {
  const length = PERIOD_DAYS[period]
  const lastDay = bangkokDay(now)
  const firstDay = addDays(lastDay, -(length - 1))
  return {
    firstDay,
    lastDay,
    days: Array.from({ length }, (_, index) => addDays(firstDay, index)),
    from: startOfBangkokDay(firstDay),
    to: startOfBangkokDay(addDays(lastDay, 1)),
    previousFrom: startOfBangkokDay(addDays(firstDay, -length)),
    previousTo: new Date(now.getTime() - length * DAY_MS),
  }
}
