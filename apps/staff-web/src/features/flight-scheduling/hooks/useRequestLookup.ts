import { useEffect, useRef, useState } from 'react'
import type { AircraftRequestRow } from '../aircraft-requests'
import { BASE, errorMessage } from './usePagedList'

type Fetcher = (url: string) => Promise<Response>

/** Every page of the aircraft requests that match a query. */
export async function listRequests(fetcher: Fetcher, query: string): Promise<AircraftRequestRow[]> {
  const rows: AircraftRequestRow[] = []
  let cursor: string | null = null
  do {
    const res: Response = await fetcher(`${BASE}/aircraft-requests?${query}&limit=100${cursor ? `&cursor=${cursor}` : ''}`)
    if (!res.ok) throw new Error(await errorMessage(res))
    const page = (await res.json()) as { data: AircraftRequestRow[]; nextCursor: string | null }
    rows.push(...page.data)
    cursor = page.nextCursor
  } while (cursor)
  return rows
}

export interface RequestLookup {
  rows: AircraftRequestRow[]
  loading: boolean
  error: string | null
  reload: () => void
}

/** The requests the "Request aircraft" buttons of a page look through, loaded once for all of them. `null` loads nothing. */
export function useRequestLookup(fetcher: Fetcher, queries: string[] | null): RequestLookup {
  const fetchRef = useRef(fetcher)
  useEffect(() => {
    fetchRef.current = fetcher
  })
  const key = queries?.join('|') ?? null
  const [state, setState] = useState<{ key: string; rows: AircraftRequestRow[]; error: string | null } | null>(null)
  const [version, setVersion] = useState(0)

  useEffect(() => {
    if (key === null) return
    let stale = false
    Promise.all(key.split('|').map((query) => listRequests((url) => fetchRef.current(url), query)))
      .then((pages) => !stale && setState({ key, rows: pages.flat(), error: null }))
      .catch((e: unknown) => !stale && setState({ key, rows: [], error: e instanceof Error ? e.message : String(e) }))
    return () => {
      stale = true
    }
  }, [key, version])

  const current = state?.key === key ? state : null
  return {
    loading: key !== null && current === null,
    rows: current?.rows ?? [],
    error: current?.error ?? null,
    reload: () => setVersion((v) => v + 1),
  }
}
