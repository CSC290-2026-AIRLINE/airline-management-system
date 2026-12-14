import type { ReactNode } from 'react'
import { Button } from '@staff-web/components/ui/button'
import { Card } from '@staff-web/components/ui/card'
import { Input } from '@staff-web/components/ui/input'

interface FilterBarProps {
  /** What the user typed in the search field. */
  search: string
  onSearchChange: (value: string) => void
  /** Placeholder of the search field, which is also its accessible name. */
  searchPlaceholder: string
  /** Puts every filter back to the one the design starts with. */
  onClear: () => void
  /** The dropdowns between the search field and the clear button. */
  children: ReactNode
  /** Shown after the clear button — the status pill. */
  after?: ReactNode
}

/** The filter row above the Session History and All Q&A tables. */
export function FilterBar({ search, onSearchChange, searchPlaceholder, onClear, children, after }: FilterBarProps) {
  return (
    <Card className="flex-row flex-wrap items-center gap-3 px-5 py-4 shadow-none">
      <Input
        type="search"
        className="w-full sm:w-80"
        value={search}
        placeholder={searchPlaceholder}
        aria-label={searchPlaceholder}
        onChange={(event) => onSearchChange(event.target.value)}
      />
      {children}
      <Button type="button" variant="outline" onClick={onClear}>
        Clear
      </Button>
      {after && <div className="sm:ml-auto">{after}</div>}
    </Card>
  )
}
