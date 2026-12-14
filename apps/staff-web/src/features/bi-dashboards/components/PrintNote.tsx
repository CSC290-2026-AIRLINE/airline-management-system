import { formatCount } from '../lib-format'

/**
 * Printed under a list that shows fewer rows than it has, so a missing row is never silent. Print from the Export menu
 * loads every row first (up to the cap), so this appears when printing another way (Ctrl+P) or past the cap.
 */
export function PrintNote({ shown, total, itemName }: { shown: number; total: number; itemName: string }) {
  if (total <= shown) return null
  return (
    <p className="m-0 hidden text-[10px] text-muted-foreground print:block">
      Showing {formatCount(shown)} of {formatCount(total)} {itemName}. Print from the Export menu to include as many as fit, or use Export
      CSV for all of them.
    </p>
  )
}
