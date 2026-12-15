/**
 * The page buttons to show: the first and last three, and the current page with its neighbours, with `…` for what is left
 * out, for example 1 2 3 4 … 12 13 14. A gap of one page shows that page instead.
 */
export function pageNumbers(current: number, total: number): (number | '…')[] {
  const wanted = [1, 2, 3, current - 1, current, current + 1, total - 2, total - 1, total]
  const pages = [...new Set(wanted.filter((n) => n >= 1 && n <= total))].sort((a, b) => a - b)
  return pages.flatMap((page, i) => {
    const gap = page - (pages[i - 1] ?? 0)
    if (gap === 1) return [page]
    return gap === 2 ? [page - 1, page] : ['…' as const, page]
  })
}

/** The page a typed number asks for, kept within 1 and the last page; null when it is not a whole number. */
export function typedPage(text: string, total: number): number | null {
  const trimmed = text.trim()
  if (!/^\d+$/.test(trimmed)) return null
  return Math.min(Math.max(Number(trimmed), 1), total)
}
