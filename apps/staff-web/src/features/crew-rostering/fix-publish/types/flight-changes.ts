import { formatTime } from '../../build-pairings/types/format.ts'
import type { FixBreak, FlightChange } from './types'

/** `delayed 30 min, now leaves 17:30`: what Flight Scheduling did to one flight, in the words the roster uses. */
export function describeChange(change: FlightChange): string {
  const leaves = change.newDepAt === null ? '' : `, now leaves ${formatTime(change.newDepAt)}`
  switch (change.type) {
    case 'delayed':
      return `delayed ${change.delayMinutes ?? '?'} min${leaves}`
    case 'rescheduled':
      return `rescheduled${leaves}`
    case 'aircraft_changed':
      return `aircraft changed${change.fromAircraft && change.toAircraft ? ` ${change.fromAircraft} to ${change.toAircraft}` : ''}`
    case 'diverted':
      return `diverted${change.newDestination ? ` to ${change.newDestination}` : ''}`
    case 'cancelled':
      return 'cancelled'
  }
}

/** The shortest label for a break row's tag: `XX302 delayed 30 min`, `XX302 cancelled`. */
function tagOf(change: FlightChange): string {
  const what = change.type === 'delayed' ? `delayed ${change.delayMinutes ?? '?'} min` : describeChange(change).split(',')[0]
  return `${change.flightNumber} ${what}`
}

/** The rules a moved time can break. A break of any other rule on the same pairing is not a result of the change. */
const TIME_RULES: ReadonlySet<string> = new Set(['DUTY_LIMIT', 'REST_SHORT', 'OVERLAP', 'HOURS_28D'])
/** The rules a changed aircraft can break. */
const AIRCRAFT_RULES: ReadonlySet<string> = new Set(['WRONG_FLEET', 'NO_TYPE_RATING'])

/**
 * The tag for a break row when Flight Scheduling changed a flight of its pairing and the rule is one that change can break, else
 * `undefined`. It matches on the pairing, not the leg: a duty break names the first leg of the duty and a delay may be on the last.
 */
export function changeTagFor(item: Pick<FixBreak, 'code' | 'pairingCode'>, changes: readonly FlightChange[]): string | undefined {
  // The list is newest first, so the first match is the newest change that could explain this break.
  const cause = changes.find(
    (change) =>
      change.pairingCode === item.pairingCode &&
      (change.type === 'aircraft_changed' ? AIRCRAFT_RULES.has(item.code) : change.type !== 'cancelled' && TIME_RULES.has(item.code)),
  )
  return cause === undefined ? undefined : tagOf(cause)
}
