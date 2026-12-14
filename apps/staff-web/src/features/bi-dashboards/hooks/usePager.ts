import { useState } from 'react'

/**
 * Page state for a list the screen already holds. The page number is kept inside the list's length, so a shorter list
 * (new dates, a refresh) never leaves the pager on a page that no longer exists.
 */
export function usePager<T>(items: T[], pageSize: number) {
  const [requested, setPage] = useState(0)
  const pageCount = Math.max(1, Math.ceil(items.length / pageSize))
  const page = Math.min(requested, pageCount - 1)
  return { page, setPage, start: page * pageSize, rows: items.slice(page * pageSize, (page + 1) * pageSize), total: items.length }
}
