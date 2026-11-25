import { formatDay } from '../../build-pairings/types/format'
import { describeChange } from '../types/flight-changes'
import type { FlightChange } from '../types/types'
import { NoticeStrip } from './notice-strip'

const SHOWN = 4

/**
 * The Flight Scheduling changes made since the roster was built (the blue strip of the design). A break whose leg is in this list may be
 * its result, and is tagged in the list below. A cancelled flight is named here but raises no break: the rule table has no code for it.
 */
export function FlightChangesNote({ changes }: { changes: readonly FlightChange[] }) {
  if (changes.length === 0) return null
  const lines = changes
    .slice(0, SHOWN)
    .map((change) => `${change.flightNumber} · ${formatDay(`${change.serviceDate}T00:00:00Z`)} ${describeChange(change)}`)
  const more = changes.length - SHOWN
  const cancelled = changes.some((change) => change.type === 'cancelled')
  return (
    <NoticeStrip tone="info">
      Flight change from Feature 2: {lines.join('; ')}
      {more > 0 ? `; and ${more} more` : ''}. The roster was re-checked; a break these changes caused is tagged in the list.
      {cancelled ? ' A cancelled flight is not flagged as a break yet.' : ''}
    </NoticeStrip>
  )
}
