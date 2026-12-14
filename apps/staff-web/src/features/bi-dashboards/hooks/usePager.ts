import { useState } from 'react'

/** A long list shows one page at a time, or all of its rows. */
export type ListMode = 'pages' | 'all'

/**
 * The most rows "Show all" loads from the server for a drill-down list. It matches the backend's request limit, so a huge
 * list never lands in the browser whole; the CSV export has every row.
 */
export const ALL_ROWS_LIMIT = 1000

/**
 * Page state for a list the screen already holds. The page number is kept inside the list's length, so a shorter list
 * (new dates, a refresh) never leaves the pager on a page that no longer exists.
 */
export function usePager<T>(items: T[], pageSize: number) {
  const [requested, setPage] = useState(0)
  const [mode, setMode] = useState<ListMode>('pages')
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const page = Math.min(requested, pageCount - 1)
  const rows = mode === 'all' ? items : items.slice(page * pageSize, (page + 1) * pageSize)
  return { page, setPage, mode, setMode, start: mode === 'all' ? 0 : page * pageSize, rows, total: items.length }
}
