// Green "Ordering open" banner with a live-ticking countdown, or grey
// "Ordering closed" when the cutoff has passed. Ticks once per minute
// (the cutoff is hours/days away, so minute precision is plenty).

import { useEffect, useState } from 'react'
import { Alert, AlertDescription } from '@customer-web/components/ui/alert'
import { formatCountdown, formatDateTime } from './format'

interface Props {
  cutoffAt: string | null
  isOpen: boolean
  // True in the last minutes before the cutoff, when ordering is still open on the server but a card payment cannot finish.
  closingSoon?: boolean
  // The least time a card payment needs, in minutes.
  minPaymentMinutes?: number
  clockOffsetMs?: number
  preorderEnabled?: boolean
  // The cabin's order window in hours, from its resolved cabin setting.
  windowHours: number | null
  // The departure airport's time zone, so the close time matches the flight times.
  timeZone?: string | null
}

export function CountdownBanner({
  cutoffAt,
  isOpen,
  closingSoon,
  minPaymentMinutes,
  windowHours,
  timeZone,
  clockOffsetMs = 0,
  preorderEnabled,
}: Props) {
  // Captured once on mount; refreshed by the interval below. Capturing
  // via useState initializer avoids the "synchronous setState in effect"
  // rule — the value is stable for the first render, then the interval
  // takes over and updates through the (async) timer callback.
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])

  if (!isOpen) {
    return (
      <Alert role="status" className="text-muted-foreground">
        <AlertDescription className="col-start-2 text-muted-foreground">
          {preorderEnabled === false
            ? 'Preordering is unavailable in this cabin.'
            : closingSoon && cutoffAt
              ? `Preordering is closed: orders need at least ${minPaymentMinutes ?? 3} minutes to pay before the ${formatDateTime(cutoffAt, timeZone)} cutoff.`
              : cutoffAt
                ? `Preordering closed at ${formatDateTime(cutoffAt, timeZone)}.`
                : 'Preordering is closed for this flight.'}
        </AlertDescription>
      </Alert>
    )
  }

  const msRemaining = cutoffAt ? new Date(cutoffAt).getTime() - (now + clockOffsetMs) : 0
  const countdown = msRemaining > 0 ? formatCountdown(msRemaining) : '0 m'

  return (
    <Alert role="status" className="border-green-200 bg-green-50 text-green-800">
      <AlertDescription className="col-start-2 text-green-800">
        Ordering open · Orders close {cutoffAt ? formatDateTime(cutoffAt, timeZone) : ''}
        {windowHours ? `, ${windowHours} hours before departure` : ''}, in {countdown}.
      </AlertDescription>
    </Alert>
  )
}
