import { useNavigate, useSearch } from '@tanstack/react-router'
import type { BiFilters, BiGroup, BiRevenueMode } from '../api/bi'
import { defaultFilters } from '../lib-comparison'

/**
 * The applied filters as the `/bi` route's search params, so they stay when the user moves to another view and back,
 * and after a reload. A missing value means the default; an empty `from`/`to` means all dates.
 */
export interface BiSearch {
  from?: string
  to?: string
  route?: string
  group?: BiGroup
  mode?: BiRevenueMode
}

const GROUPS: readonly BiGroup[] = ['day', 'week', 'month']
const MODES: readonly BiRevenueMode[] = ['after_refunds', 'before_refunds']
const DATE = /^(\d{4}-\d{2}-\d{2})?$/

export function validateBiSearch(search: Record<string, unknown>): BiSearch {
  const result: BiSearch = {}
  if (typeof search.from === 'string' && DATE.test(search.from)) result.from = search.from
  if (typeof search.to === 'string' && DATE.test(search.to)) result.to = search.to
  if (typeof search.route === 'string' && search.route) result.route = search.route
  const group = GROUPS.find((item) => item === search.group)
  if (group) result.group = group
  const mode = MODES.find((item) => item === search.mode)
  if (mode) result.mode = mode
  return result
}

/** The filters every Apply-based view loads, shared across the views, and `apply` to change them. */
export function useAppliedFilters(): [BiFilters, (next: BiFilters) => void] {
  const search = useSearch({ from: '/_authenticated/bi' })
  const navigate = useNavigate()
  const defaults = defaultFilters()
  const filters: BiFilters = {
    from: search.from ?? defaults.from,
    to: search.to ?? defaults.to,
    routeId: search.route ?? '',
    group: search.group ?? defaults.group,
    revenueMode: search.mode ?? defaults.revenueMode,
  }
  function apply(next: BiFilters) {
    void navigate({
      to: '.',
      search: { from: next.from, to: next.to, route: next.routeId || undefined, group: next.group, mode: next.revenueMode },
      replace: true,
    })
  }
  return [filters, apply]
}
