import { NAV_ENTRIES } from './nav-entries'
import type { NavEntry } from './nav-search'
import type { ScreenDto } from './types'

/**
 * One row of the Role access matrix: a page of the staff app and the screens that open it.
 *
 * The rows come from the sidebar's own entries, so the matrix reads like the menu: Feature 13 sits under "Service &
 * Compensation" with its four complaint pages, Features 3 and 7 under one "Customer Management" group with five pages,
 * and Feature 14 under "Reports". The screen is still the thing that is granted — a page that several screens open (the
 * Business intelligence page has one screen per report) lists them, and a page whose screen another page shares (the
 * four complaint pages share one) shows the same screen name on each row.
 */
export interface GrantRow {
  /** The page's path and label — the key of the row. */
  key: string
  /** The page's label, as the sidebar shows it. */
  label: string
  /** The screens that open the page. The grant behind the row. */
  screens: ScreenDto[]
  /**
   * True when the page's screen opens another page as well — the four complaint pages share one screen, the four baggage
   * pages share another. The row then names that screen, so the admin can see the rows are one grant.
   */
  shared: boolean
}

/** One group of the matrix: the sidebar's group and the pages in it. */
export interface DisplayGroup {
  key: string
  /** The sidebar's group name. */
  title: string
  /** The feature numbers behind the group's screens — the search matches them (`F4`). */
  featureNos: string[]
  /** Set when every screen in the group is `admin` — the header then carries the lock note. */
  locked: boolean
  rows: GrantRow[]
}

/**
 * The matrix's groups and rows, built from the sidebar's entries and the screens the API knows.
 *
 * Every sidebar page becomes a row. The screens that no page opens get a row of their own, so every registered screen
 * stays visible and grantable: the core screens head the matrix in their own group, and a screen a team registered
 * before it put its page in the menu sits at the end under "Not in the menu yet".
 */
export function buildGroups(screens: ScreenDto[], entries: readonly NavEntry[] = NAV_ENTRIES): DisplayGroup[] {
  const byCode = new Map(screens.map((s) => [s.code, s]))
  /** The screens a page in the sidebar already shows. */
  const onAPage = new Set<string>()
  const groups: DisplayGroup[] = []
  const byTitle = new Map<string, DisplayGroup>()

  for (const entry of entries) {
    const rowScreens: ScreenDto[] = []
    for (const code of entry.screens ?? []) {
      const screen = byCode.get(code)
      if (!screen) continue
      rowScreens.push(screen)
      onAPage.add(screen.code)
    }
    let group = byTitle.get(entry.group)
    if (!group) {
      group = { key: entry.group, title: entry.group, featureNos: [], locked: false, rows: [] }
      byTitle.set(entry.group, group)
      groups.push(group)
    }
    group.rows.push({ key: `${entry.group}:${entry.to}:${entry.label}`, label: entry.label, screens: rowScreens, shared: false })
  }

  /* A screen that opens more than one page is one grant for several rows — the row says which screen it is. */
  const pagesPerScreen = new Map<string, number>()
  for (const group of groups) {
    for (const row of group.rows) {
      for (const s of row.screens) pagesPerScreen.set(s.code, (pagesPerScreen.get(s.code) ?? 0) + 1)
    }
  }
  for (const group of groups) {
    for (const row of group.rows) {
      row.shared = row.screens.some((s) => (pagesPerScreen.get(s.code) ?? 0) > 1)
    }
  }

  /* The core screens everybody holds have no page of their own, so they head the matrix in their own group. */
  const coreScreens = screens.filter((s) => s.kind === 'core' && !onAPage.has(s.code))
  if (coreScreens.length > 0) {
    groups.unshift({
      key: 'core',
      title: 'CORE (EVERYONE)',
      featureNos: [...new Set(coreScreens.map((s) => s.feature_no))],
      locked: true,
      rows: coreScreens.map((s) => ({ key: s.code, label: s.name, screens: [s], shared: false })),
    })
  }

  /* A screen with no page of its own is still grantable, so it keeps a row of its own at the end: the settings card
     inside the baggage desk page is one of these. */
  const unlinked = screens.filter((s) => s.kind !== 'core' && !onAPage.has(s.code))
  if (unlinked.length > 0) {
    groups.push({
      key: 'unlinked',
      title: 'OTHER SCREENS',
      featureNos: [...new Set(unlinked.map((s) => s.feature_no))],
      locked: false,
      rows: unlinked.map((s) => ({ key: s.code, label: s.name, screens: [s], shared: false })),
    })
  }

  /* The feature numbers behind each group, and whether the whole group is admin-only. */
  for (const group of groups) {
    if (group.key === 'core') continue
    const featureNos = new Set<string>()
    let allAdmin = true
    for (const row of group.rows) {
      for (const s of row.screens) {
        featureNos.add(s.feature_no)
        if (s.kind !== 'admin') allAdmin = false
      }
    }
    group.featureNos = [...featureNos]
    group.locked = group.rows.length > 0 && allAdmin
  }

  return groups
}

/**
 * Does this feature match the search? The search box says "e.g. F4, Pricing, Refunds" — so it takes the feature number
 * (`4`, `F4`) or a page or screen name.
 *
 * The number is compared as a whole (`4` must not match `14`), so a search for a feature number finds the pages of that
 * feature and not every group whose name happens to contain the digit.
 */
function featureMatches(featureNo: string, needle: string): boolean {
  const no = featureNo.replace(/^0+(?=\d)/, '').toLowerCase()
  return needle === no || needle === `f${no}`
}

/** Does this row match the search — by the page's label, by a screen's name or code, or by the feature behind it? */
function rowMatches(row: GrantRow, needle: string): boolean {
  if (row.label.toLowerCase().includes(needle)) return true
  for (const s of row.screens) {
    if (s.name.toLowerCase().includes(needle)) return true
    if (s.code.toLowerCase().includes(needle)) return true
    if (featureMatches(s.feature_no, needle)) return true
  }
  return false
}

/**
 * The groups left after a search. A group survives when its own name matches — then it keeps every page — or when one
 * of its pages does, and then it keeps only the pages that matched, so searching "F3" narrows the Customer Management
 * group to the two booking pages instead of just hiding whole groups.
 */
export function filterGroups(groups: DisplayGroup[], query: string): DisplayGroup[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return groups
  const out: DisplayGroup[] = []
  for (const group of groups) {
    if (group.title.toLowerCase().includes(needle)) {
      out.push(group)
      continue
    }
    const rows = group.rows.filter((row) => rowMatches(row, needle))
    if (rows.length > 0) out.push({ ...group, rows })
  }
  return out
}
