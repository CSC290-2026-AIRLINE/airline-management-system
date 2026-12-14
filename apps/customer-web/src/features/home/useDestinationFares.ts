import { useEffect, useState } from 'react'
import { useBookingSearchApi } from '@customer-web/features/booking-search/api/client'
import type { DestinationFaresResponse } from '@customer-web/features/booking-search/api/types'

export type DestinationFares = { status: 'loading' } | { status: 'error' } | ({ status: 'ready' } & DestinationFaresResponse)

/** The destinations reachable from one departure airport, each with its cheapest economy fare. */
export function useDestinationFares(origin: string): DestinationFares {
  const { destinationFares } = useBookingSearchApi()
  // Keyed by origin, so a change of origin reads as loading again without resetting state inside the effect.
  const [result, setResult] = useState<{ origin: string; value: DestinationFares } | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    destinationFares(origin, controller.signal).then(
      (response) => setResult({ origin, value: { status: 'ready', ...response } }),
      () => {
        if (!controller.signal.aborted) setResult({ origin, value: { status: 'error' } })
      },
    )
    return () => controller.abort()
    // `destinationFares` is a new function every render but only reads VITE_API_URL, like in FlightSearchPage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [origin])

  return result?.origin === origin ? result.value : { status: 'loading' }
}
