import type { ReportPeriod } from './types'

/**
 * Chrome for the Reports & Analytics screen — the tabs and the period selector (the sidebar is the staff `AppShell`'s).
 * The numbers themselves come from the API (see `types.ts`, `fixtures.ts` and the `hooks/` folder).
 */

/** The period selector above the chart. */
export const PERIODS: { id: ReportPeriod; label: string }[] = [
  { id: 'today', label: 'Today' },
  { id: '7days', label: '7 days' },
  { id: '30days', label: '30 days' },
  { id: '3months', label: '3 months' },
  { id: '12months', label: '12 months' },
]

/** Text shown at the right of the chart header for each period. */
export const PERIOD_SUMMARY: Record<ReportPeriod, string> = {
  today: 'Today',
  '7days': 'Last 7 days',
  '30days': 'Last 30 days',
  '3months': 'Last 3 months',
  '12months': 'Last 12 months',
}

/** The tabs under the page title, with the line each screen explains itself with. */
export const TABS = [
  {
    id: 'overview',
    label: 'Overview Dashboard',
    description: 'See how passengers use the airport robot: sessions per day, questions asked, and how the robot answered them.',
  },
  {
    id: 'history',
    label: 'Session History',
    description: 'Every robot session, newest first. Check when passengers used the robot and how long each conversation lasted.',
  },
  {
    id: 'qa',
    label: 'All Q&A Logs',
    description: 'Every question passengers asked and what the robot answered, so you can check the answers are correct.',
  },
] as const

export type TabId = (typeof TABS)[number]['id']
