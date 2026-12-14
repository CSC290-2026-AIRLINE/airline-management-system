// Which actions the backend accepts for a flight now, so the page can disable the others instead of showing a 409.
export function flightActions(status: string, depAt: string, arrAt: string, now: number) {
  const departed = now >= Date.parse(depAt)
  const arrived = now >= Date.parse(arrAt)
  const onGround = status === 'scheduled' || status === 'delayed'
  return {
    /** Why the flight can no longer be changed, to follow "This flight". */
    reason: status === 'cancelled' ? 'is cancelled' : arrived ? 'has arrived' : departed ? 'has departed' : `is ${status}`,
    /** Delay, cancel, reschedule and change aircraft. */
    change: onGround && !departed,
    divert: !arrived && (onGround || status === 'holding' || status === 'departed' || status === 'diverted'),
    hold: departed && !arrived && (onGround || status === 'departed'),
  }
}
