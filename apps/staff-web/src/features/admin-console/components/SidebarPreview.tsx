import flythonLogo from '../assets/flython-logo.svg'
import sidebarPattern from '../assets/sidebar-pattern.png'
import { NAV_ENTRIES } from '../nav-entries'
import { groupEntries, visibleEntries, type NavEntry } from '../nav-search'
import type { ScreenDto } from '../types'

function Group({ label, items }: { label: string; items: NavEntry[] }) {
  return (
    <div className="px-2 py-1">
      <p className="px-2 py-1.5 text-sm font-semibold text-sidebar-foreground">{label}</p>
      <ul className="flex flex-col gap-1">
        {items.map((item) => (
          <li key={`${item.to}:${item.label}`} className="flex h-8 items-center gap-2 rounded-md px-2 pl-4 text-sm text-sidebar-foreground">
            <item.icon className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{item.label}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * A non-interactive copy of the live sidebar (same groups, icons, colours and texture) showing only what `screens` lets
 * a role open. It reads the same `NAV_ENTRIES` and the same `visibleEntries` rule as `AppSidebar`, so a group a team adds
 * to the sidebar shows here too, and a link with no registered screen shows for every role, as it does in the sidebar.
 */
export function SidebarPreview({ screens, roleName }: { screens: ScreenDto[]; roleName: string }) {
  const groups = groupEntries(
    visibleEntries(
      NAV_ENTRIES,
      screens.map((s) => s.code),
    ),
  )

  return (
    <div
      className="relative isolate flex max-h-96 w-64 flex-col self-center overflow-hidden rounded-xl bg-sidebar text-sidebar-foreground"
      role="img"
      aria-label={`Sidebar for ${roleName}: ${screens.map((s) => s.name).join(', ')}`}
    >
      <img
        src={sidebarPattern}
        alt=""
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 -z-10 size-full object-cover mix-blend-luminosity"
      />
      <div className="px-4 pt-4 pb-2">
        <div className="flex items-center gap-2 px-2 py-1">
          <img src={flythonLogo} alt="Flython Airline" className="h-10 w-auto shrink-0" />
        </div>
        <p className="px-2 text-xs text-[#b7c1d1] uppercase">Admin workspace</p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto" aria-hidden="true">
        {groups.map(({ group, items }) => (
          <Group key={group} label={group} items={items} />
        ))}
      </div>
      <div className="border-t border-white/10 px-4 py-3">
        <div className="flex items-center gap-2 rounded-md border border-white/14 bg-white/6 px-2.5 py-1.5">
          <span className="size-[7px] shrink-0 rounded-full bg-emerald-400" aria-hidden="true" />
          <span className="text-xs text-white/65">Signed in as</span>
          <span className="truncate text-sm font-semibold text-white">{roleName}</span>
        </div>
      </div>
    </div>
  )
}
