import { useEffect, useState, type ReactNode } from 'react'
import { Link, useRouterState } from '@tanstack/react-router'
import { ChevronRight, LogOut } from 'lucide-react'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@staff-web/components/ui/collapsible'
import { ScrollArea } from '@staff-web/components/ui/scroll-area'
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarTrigger,
  useSidebar,
} from '@staff-web/components/ui/sidebar'
import flythonLogo from '../assets/flython-logo.svg'
import flythonLogoMark from '../assets/flython-logo-mark.svg'
import sidebarPattern from '../assets/sidebar-pattern.png'
import { groupKey, readOpen, writeOpen } from '../hooks/persisted-open'
import { NAV_ENTRIES } from '../nav-entries'
import { groupEntries, searchEntries, visibleEntries, type NavEntry } from '../nav-search'
import { useMyAccess } from './MyAccessProvider'
import { SidebarSearchInput, type LinkTo } from './SidebarSearch'

/**
 * A sidebar group whose header opens and closes it. Closed = quiet and chevron right; open = bright and chevron down.
 * In the collapsed icon rail the header is hidden, a bar closes the group, and every item's icon shows, even in a closed group.
 */
function NavGroup({
  label,
  defaultOpen = true,
  persist = true,
  children,
}: {
  label: string
  defaultOpen?: boolean
  /** False for the search results: always open, and leaves the saved open/closed state of the real group alone. */
  persist?: boolean
  children: ReactNode
}) {
  return (
    <Collapsible
      defaultOpen={persist ? readOpen(groupKey(label), defaultOpen) : defaultOpen}
      onOpenChange={persist ? (open) => writeOpen(groupKey(label), open) : undefined}
      className="group/collapsible"
    >
      <SidebarGroup className="py-1">
        <SidebarGroupLabel asChild>
          <CollapsibleTrigger className="cursor-pointer text-sm font-medium text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground data-[state=open]:font-semibold data-[state=open]:text-sidebar-foreground">
            {label}
            <ChevronRight className="ml-auto size-4 transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90 motion-reduce:transition-none" />
          </CollapsibleTrigger>
        </SidebarGroupLabel>
        <CollapsibleContent className="group-data-[collapsible=icon]:block!">
          <SidebarGroupContent>
            <SidebarMenu>{children}</SidebarMenu>
          </SidebarGroupContent>
        </CollapsibleContent>
      </SidebarGroup>
      {/* Collapsed rail: a bar under the group, since its header is hidden. */}
      <div aria-hidden="true" className="mx-2 my-1 hidden h-px bg-sidebar-foreground/25 group-data-[collapsible=icon]:block" />
    </Collapsible>
  )
}

/** Identifies a sidebar link, so the sidebar can scroll to it. */
const navKey = (entry: NavEntry) => `${entry.to}:${entry.label}`

/** One sidebar link, used for the groups and for the search matches alike. */
function NavLinkItem({
  entry,
  pathname,
  indent,
  onPick,
}: {
  entry: NavEntry
  pathname: string
  indent: boolean
  /** Called when the link is clicked; the search uses it to put the sidebar back on the page it opened. */
  onPick?: (entry: NavEntry) => void
}) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={entry.isActive(pathname)} tooltip={entry.label} className={indent ? 'pl-4' : undefined}>
        <Link to={entry.to as LinkTo} search={entry.search as never} data-nav-key={navKey(entry)} onClick={() => onPick?.(entry)}>
          <entry.icon />
          <span>{entry.label}</span>
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  )
}

/** The matches in the sidebar's own style: a lone match is just its item, several sit under their (open) group header. */
function SearchResults({ entries, pathname, onPick }: { entries: NavEntry[]; pathname: string; onPick: (entry: NavEntry) => void }) {
  if (entries.length === 0) {
    return (
      <p role="status" className="px-4 py-3 text-sm text-sidebar-foreground/70">
        No menu items match.
      </p>
    )
  }
  return (
    <>
      <p role="status" className="sr-only">
        {entries.length} {entries.length === 1 ? 'match' : 'matches'}
      </p>
      {entries.length === 1 ? (
        <SidebarGroup className="py-1">
          <SidebarGroupContent>
            <SidebarMenu>
              <NavLinkItem entry={entries[0]} pathname={pathname} indent={false} onPick={onPick} />
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      ) : (
        groupEntries(entries).map(({ group, items }) => (
          <NavGroup key={group} label={group} persist={false}>
            {items.map((entry) => (
              <NavLinkItem key={navKey(entry)} entry={entry} pathname={pathname} indent onPick={onPick} />
            ))}
          </NavGroup>
        ))
      )}
    </>
  )
}

/**
 * The admin workspace sidebar: the shadcn `Sidebar` (icon-collapsible on desktop, a sheet on a phone). Administration
 * comes first — its three screens are live links — then the pricing screens and the F15 menu of the other teams' screens.
 *
 * `expandedGroup` names the one group that starts open, for the pages whose design shows a single group expanded. The
 * admin console passes nothing and keeps every group open.
 */
export function AppSidebar({ roleName, onSignOut, expandedGroup }: { roleName: string; onSignOut: () => void; expandedGroup?: string }) {
  const { toggleSidebar, state, isMobile } = useSidebar()
  const [query, setQuery] = useState('')
  // Only the screens this role holds: the groups and the search read the same list.
  const { codes } = useMyAccess()
  const visible = visibleEntries(NAV_ENTRIES, codes)
  const pathname = useRouterState({ select: (s) => s.location.pathname })
  const groupIsOpen = (label: string) => (expandedGroup === undefined ? true : label === expandedGroup)
  // The icon rail has no room for the box, so a half-typed search must not keep hiding the groups there.
  const searching = query.trim() !== '' && (isMobile || state === 'expanded')
  const matches = searching ? searchEntries(visible, query) : []
  // The link a search just opened. Its group is remounted open (`n` changes its key, and the saved state says open), then
  // the sidebar scrolls to it, so the menu lands on the page you picked.
  const [reveal, setReveal] = useState<{ group: string; key: string; n: number } | null>(null)
  const pick = (entry: NavEntry) => {
    writeOpen(groupKey(entry.group), true)
    setQuery('')
    setReveal((previous) => ({ group: entry.group, key: navKey(entry), n: (previous?.n ?? 0) + 1 }))
  }
  // Most workspaces mount their own shell, so opening a page from another workspace builds a fresh sidebar and the scroll
  // above is lost with the old one. A new sidebar scrolls to the page it is on instead.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      document.querySelector('[data-nav-key][data-active="true"]')?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [])
  useEffect(() => {
    if (!reveal) return
    const frame = requestAnimationFrame(() => {
      document.querySelector(`[data-nav-key="${CSS.escape(reveal.key)}"]`)?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [reveal])

  return (
    <Sidebar collapsible="icon">
      {/* The navy texture from the F15 frame, blended into the sidebar colour (its opacity is baked into the PNG). The sections below sit above it. */}
      <img
        src={sidebarPattern}
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 size-full object-cover mix-blend-luminosity"
      />
      <SidebarHeader className="relative">
        <div className="flex items-center gap-2 px-2 py-1 group-data-[collapsible=icon]:flex-col group-data-[collapsible=icon]:px-0">
          <img src={flythonLogo} alt="Flython Airline" className="h-10 w-auto shrink-0 group-data-[collapsible=icon]:hidden" />
          <button
            type="button"
            aria-label="Expand sidebar"
            onClick={toggleSidebar}
            className="hidden size-8 shrink-0 cursor-pointer items-center justify-center rounded-md border border-white/25 bg-white/15 shadow-md ring-sidebar-ring transition-colors group-data-[collapsible=icon]:flex hover:bg-white/25 focus-visible:ring-2"
          >
            <img src={flythonLogoMark} alt="" className="h-auto w-6" />
          </button>
          {/* Desktop collapse toggle (also Ctrl/Cmd+B). Collapsed, the logo below takes its place as the expand button. */}
          <SidebarTrigger aria-label="Collapse sidebar" className="ml-auto hidden md:inline-flex group-data-[collapsible=icon]:hidden" />
        </div>
        <p className="px-2 text-xs text-[#b7c1d1] uppercase group-data-[collapsible=icon]:hidden">Admin workspace</p>
        <SidebarSearchInput value={query} onChange={setQuery} first={matches[0]} onPick={pick} />
      </SidebarHeader>

      <SidebarContent className="relative gap-0 overflow-hidden">
        {/* Thin overlay scrollbar that only shows while scrolling (Radix `type="scroll"`). Radix wraps the content in a
            `display: table` div, which breaks truncation, so it is made a block. */}
        <ScrollArea
          type="scroll"
          className="min-h-0 flex-1 [&_[data-slot=scroll-area-scrollbar]]:w-1.5 [&_[data-slot=scroll-area-thumb]]:bg-sidebar-foreground/30 [&_[data-slot=scroll-area-viewport]>div]:block!"
        >
          {searching && <SearchResults entries={matches} pathname={pathname} onPick={pick} />}
          {/* Hidden, not unmounted, while searching, so each group keeps its open or closed state. */}
          <div hidden={searching}>
            {groupEntries(visible).map(({ group, items }) => (
              <NavGroup key={`${group}:${reveal?.group === group ? reveal.n : 0}`} label={group} defaultOpen={groupIsOpen(group)}>
                {items.map((entry) => (
                  <NavLinkItem key={navKey(entry)} entry={entry} pathname={pathname} indent />
                ))}
              </NavGroup>
            ))}
          </div>
        </ScrollArea>
      </SidebarContent>

      <SidebarFooter className="relative border-t border-white/10 bg-sidebar">
        <SidebarMenu>
          <SidebarMenuItem>
            <div
              title="Menu shows the screens your role can open."
              className="flex items-center gap-2 rounded-md border border-white/14 bg-white/6 px-2.5 py-1.5 group-data-[collapsible=icon]:hidden"
            >
              <span className="size-[7px] shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
              <span className="text-xs text-white/65">Signed in as</span>
              <span className="truncate text-sm font-semibold text-white">{roleName}</span>
            </div>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <SidebarMenuButton tooltip="Sign out" onClick={onSignOut}>
              <LogOut />
              <span>Sign out</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </Sidebar>
  )
}
