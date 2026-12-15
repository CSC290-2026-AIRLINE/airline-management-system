import { useCallback, useEffect, useRef, useState } from 'react'
import { useBookingPnrApi } from '../api/client'
import type { BookingDetail } from '../api/types'

const POLL_MS = 4000

interface LoadedStatus {
  reference: string
  booking: BookingDetail | null
  error: string | null
}

/**
 * The held booking as the server has it. The receipt is restored from the tab draft, so this reads the booking once on
 * mount (the customer may have paid from their own account, or the hold may have ended) and, while a hosted payment
 * page is open (`poll`), every few seconds until the status is final or a lookup fails. `refresh` asks again now.
 */
export function useStaffBookingStatus(reference: string, poll: boolean) {
  const currentApi = useBookingPnrApi()
  const api = useRef(currentApi)
  const requestRef = useRef(0)
  const [loaded, setLoaded] = useState<LoadedStatus | null>(null)
  useEffect(() => {
    api.current = currentApi
  }, [currentApi])

  const refresh = useCallback(async () => {
    if (!reference) return
    const requestId = ++requestRef.current
    try {
      const booking = await api.current.getStaffBooking(reference)
      if (requestRef.current === requestId) setLoaded({ reference, booking, error: null })
    } catch (cause) {
      if (requestRef.current !== requestId) return
      setLoaded((previous) => ({
        reference,
        booking: previous?.reference === reference ? previous.booking : null,
        error: cause instanceof Error ? cause.message : 'Booking status is unavailable.',
      }))
    }
  }, [reference])

  useEffect(() => {
    if (!reference) return
    void refresh()
  }, [reference, refresh])

  const current = reference && loaded?.reference === reference ? loaded : null
  const status = current?.booking?.status
  const settled = status === 'confirmed' || status === 'cancelled' || status === 'expired'
  /* A failed lookup stops the automatic checks; the page offers a manual Try again instead of asking every few seconds. */
  const waiting = poll && !settled && !current?.error
  useEffect(() => {
    if (!reference || !waiting) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [reference, waiting, refresh])

  return { booking: current?.booking ?? null, error: current?.error ?? null, refresh }
}
