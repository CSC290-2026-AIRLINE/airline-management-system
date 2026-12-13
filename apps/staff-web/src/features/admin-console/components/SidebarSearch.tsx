import { useEffect, useRef, type ComponentProps } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { Search, X } from 'lucide-react'
import { Label } from '@staff-web/components/ui/label'
import { SidebarGroup, SidebarGroupContent, SidebarInput } from '@staff-web/components/ui/sidebar'
import type { NavEntry } from '../nav-search'

/** The router types `to` as the union of registered routes. Every entry comes from a typed item list in `nav-items.ts`. */
export type LinkTo = ComponentProps<typeof Link>['to']

/**
 * The menu search box at the top of the sidebar. Ctrl/Cmd+K focuses it from anywhere, Escape clears it, and Enter opens the
 * first match.
 */
export function SidebarSearchInput({
  value,
  onChange,
  first,
  onPick,
}: {
  value: string
  onChange: (value: string) => void
  first?: NavEntry
  /** Called after Enter opens `first`, so the sidebar can clear the search and show where it landed. */
  onPick: (entry: NavEntry) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const navigate = useNavigate()

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        inputRef.current?.focus()
        inputRef.current?.select()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <form role="search" onSubmit={(event) => event.preventDefault()} className="group-data-[collapsible=icon]:hidden">
      <SidebarGroup className="px-0 py-0">
        <SidebarGroupContent className="relative">
          <Label htmlFor="menu-search" className="sr-only">
            Search menu
          </Label>
          <SidebarInput
            id="menu-search"
            ref={inputRef}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                if (value) {
                  event.preventDefault()
                  onChange('')
                } else inputRef.current?.blur()
              } else if (event.key === 'Enter' && first) {
                event.preventDefault()
                void navigate({ to: first.to as LinkTo, search: first.search as never })
                onPick(first)
              }
            }}
            placeholder="Search menu…"
            autoComplete="off"
            className="h-9 rounded-md border-white/20 bg-white/10 pr-8 pl-8 text-sm text-white shadow-none placeholder:text-white/60 focus-visible:border-sidebar-ring focus-visible:ring-sidebar-ring/40 dark:bg-white/10"
          />
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-white/60 select-none" />
          {value && (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => {
                onChange('')
                inputRef.current?.focus()
              }}
              className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 cursor-pointer items-center justify-center rounded text-white/70 hover:text-white focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none"
            >
              <X className="size-4" aria-hidden="true" />
            </button>
          )}
        </SidebarGroupContent>
      </SidebarGroup>
    </form>
  )
}
