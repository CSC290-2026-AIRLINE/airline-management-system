import Fuse, { type Expression } from 'fuse.js'
import type { LucideIcon } from 'lucide-react'

/** One sidebar link as the menu search sees it: flat, with the group it lives under. */
export interface NavEntry {
  group: string
  label: string
  icon: LucideIcon
  to: string
  /** Query string the link needs, for the one screen that opens filtered. */
  search?: { status: string }
  /** Screen codes that open this page. The role needs any one of them; none listed means no screen is registered for it yet, so it shows for everyone. */
  screens?: readonly string[]
  /** The sidebar's own rule for lighting this item up on the current path. */
  isActive: (pathname: string) => boolean
}

/** True when `pathname` is `prefix` or a page under it. */
export const isUnder = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(prefix + '/')

/**
 * The entries that match every word of `query`, best match first. Words of three letters or more go through Fuse.js: fuzzy on
 * the label, so a small typo still matches, but only an exact piece of the group name, so "refnd" finds Refund Queue and not
 * everything under Payments & Refunds. Shorter words only match the start of a label word, because a letter or two matches
 * almost anywhere. The label counts for more than the group, each word is matched on its own so word order doesn't matter,
 * and ties keep the sidebar's order. A blank query returns everything in sidebar order.
 */
export function searchEntries<E extends Pick<NavEntry, 'group' | 'label'>>(entries: readonly E[], query: string): E[] {
  const words = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
  if (words.length === 0) return [...entries]
  const startsLabelWord = (entry: E, word: string) =>
    entry.label
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .some((labelWord) => labelWord.startsWith(word))
  const short = words.filter((word) => word.length < 3)
  const long = words.filter((word) => word.length >= 3)
  const candidates = entries.filter((entry) => short.every((word) => startsLabelWord(entry, word)))
  if (long.length === 0) return candidates
  const fuse = new Fuse(candidates, {
    keys: [
      { name: 'label', weight: 3 },
      { name: 'group', weight: 1 },
    ],
    useExtendedSearch: true,
    threshold: 0.3,
    ignoreLocation: true,
    includeScore: true,
  })
  // `'word` is Fuse's exact-substring token; a bare word is the fuzzy one.
  const expression: Expression = { $and: long.map((word): Expression => ({ $or: [{ label: word }, { group: `'${word}` }] })) }
  const results = fuse.search(expression)
  results.sort((a, b) => (a.score ?? 0) - (b.score ?? 0) || a.refIndex - b.refIndex)
  return results.map((result) => result.item)
}

/** Folds a ranked list into its groups. Groups come in the order of their best match, and items keep their rank within each. */
export function groupEntries<E extends Pick<NavEntry, 'group'>>(entries: readonly E[]): { group: string; items: E[] }[] {
  const groups: { group: string; items: E[] }[] = []
  for (const entry of entries) {
    const found = groups.find((g) => g.group === entry.group)
    if (found) found.items.push(entry)
    else groups.push({ group: entry.group, items: [entry] })
  }
  return groups
}

/**
 * The entries a role may see, given the screen codes `/me/screens` returned. An entry with no registered screen stays
 * visible, and `null` (the codes could not be loaded) hides nothing, so a failed request never empties the menu.
 */
export function visibleEntries<E extends Pick<NavEntry, 'screens'>>(entries: readonly E[], codes: readonly string[] | null): E[] {
  if (codes === null) return [...entries]
  return entries.filter((entry) => !entry.screens || entry.screens.some((code) => codes.includes(code)))
}

/**
 * The screens a page needs, found from its path with the sidebar's own entries: an entry owns the path when its active rule
 * says so or the path sits under the entry's route (so a detail page belongs to its list page). A role needs any one of the
 * owning entries' screens. `null` means no entry with a screen owns the path (the home page, settings, a route the menu does
 * not list), so the page is not guarded here.
 */
export function screensForPath(
  entries: readonly Pick<NavEntry, 'label' | 'to' | 'screens' | 'isActive'>[],
  pathname: string,
): { name: string; screens: string[] } | null {
  const owners = entries.filter((entry) => entry.screens && (entry.isActive(pathname) || isUnder(pathname, entry.to)))
  if (owners.length === 0) return null
  return { name: owners[0].label, screens: [...new Set(owners.flatMap((entry) => entry.screens ?? []))] }
}
