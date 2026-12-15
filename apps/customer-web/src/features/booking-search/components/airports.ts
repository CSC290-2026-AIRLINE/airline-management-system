import { useEffect, useState } from 'react'

export interface Airport {
  code: string
  city: string
  name: string
}

// The demo network the backend seeds (apps/backend/src/db/seed.ts). A fallback only: the real list comes from
// GET /api/search/airports, so a new airport appears without editing this file.
export const AIRPORTS: Airport[] = [
  { code: 'BKK', city: 'Bangkok', name: 'Suvarnabhumi' },
  { code: 'CNX', city: 'Chiang Mai', name: 'Chiang Mai' },
  { code: 'HKT', city: 'Phuket', name: 'Phuket' },
  { code: 'HKG', city: 'Hong Kong', name: 'Hong Kong Intl' },
  { code: 'ICN', city: 'Seoul', name: 'Incheon' },
  { code: 'NRT', city: 'Tokyo', name: 'Narita' },
  { code: 'SIN', city: 'Singapore', name: 'Changi' },
]

// The list the backend sends (every airport on an active route), once it has loaded. Until then, and if the request fails,
// the fixed list above is used, so the labels never come out empty.
let loaded: Airport[] | null = null

function find(code: string): Airport | undefined {
  return (loaded ?? AIRPORTS).find((candidate) => candidate.code === code) ?? AIRPORTS.find((candidate) => candidate.code === code)
}

export function airportLabel(code: string): string {
  const airport = find(code)
  if (!airport) return code
  return `${airport.city} (${airport.code})`
}

export function airportCity(code: string): string {
  return find(code)?.city ?? code
}

let request: Promise<Airport[]> | null = null

/** Fetches the airports a customer can fly from or to. Asked once per page load; a failed request is tried again next time. */
export function loadAirports(): Promise<Airport[]> {
  if (loaded) return Promise.resolve(loaded)
  request ??= (async () => {
    const apiUrl = import.meta.env.VITE_API_URL?.replace(/\/$/, '') ?? ''
    const response = await fetch(`${apiUrl}/api/search/airports`)
    if (!response.ok) throw new Error('Could not load the airports')
    const body = (await response.json()) as { airports: Airport[] }
    if (body.airports.length) loaded = body.airports
    return loaded ?? AIRPORTS
  })().finally(() => {
    request = null
  })
  return request
}

/** The airports for a dropdown: the fixed list at first, replaced by the backend's list when it arrives. */
export function useAirports(): Airport[] {
  const [airports, setAirports] = useState<Airport[]>(loaded ?? AIRPORTS)
  useEffect(() => {
    let active = true
    loadAirports()
      .then((list) => active && setAirports(list))
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [])
  return airports
}
