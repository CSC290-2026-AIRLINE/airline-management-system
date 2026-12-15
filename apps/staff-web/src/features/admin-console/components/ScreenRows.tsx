import { Badge } from '@staff-web/components/ui/badge'
import { Checkbox } from '@staff-web/components/ui/checkbox'
import { Tooltip, TooltipContent, TooltipTrigger } from '@staff-web/components/ui/tooltip'
import { cn } from '@staff-web/lib/utils'
import type { GrantRow } from '../screen-groups'
import type { ScreenDto, ScreenKind } from '../types'

/** What every locked row says when you hover it. */
export const LOCKED_TIP = 'Core and Admin screens can’t be given or taken away, and an admin role always sees every screen'

/** What every row says when the whole role is read-only (the system's No access role). */
export const SYSTEM_ROLE_TIP = 'This role is managed by the system; its screens can’t be changed'

/**
 * One screen's line — the checkbox, the name, and the badge on the right.
 *
 * The lock rules live here so the Role access matrix and the Create role dialog cannot drift apart:
 *   - a `core` screen is ticked and locked — everybody has it;
 *   - an `admin` screen is locked — only an admin role sees it;
 *   - an `assignable` screen can be ticked and unticked, unless the role is an admin role (which sees everything).
 *
 * `isChecked` is a callback rather than a set, because whether a core or admin screen shows as ticked depends on the
 * role, not on the grants.
 */
function ScreenLine({
  screen,
  label,
  caption,
  indent = false,
  isChecked,
  unsavedIds,
  isAdminRole,
  readOnly,
  tip,
  onToggle,
}: {
  screen: ScreenDto
  /** What the line says. */
  label: string
  /** The screen's own name, when it differs from the label — the name the grant is known by. */
  caption?: string
  /** True for the second and later screens of a page — they sit under the page's name. */
  indent?: boolean
  isChecked: (screen: ScreenDto) => boolean
  unsavedIds: Set<string>
  isAdminRole: boolean
  readOnly: boolean
  tip: string
  onToggle: (screenId: string, kind: ScreenKind) => void
}) {
  const locked = screen.kind !== 'assignable' || isAdminRole || readOnly
  const checked = isChecked(screen)
  const unsaved = unsavedIds.has(screen.id)
  const row = (
    <li
      className={cn(
        'flex h-12 items-center gap-5 border-b border-border pr-1.5 pl-4 text-sm text-foreground max-tablet:h-10 max-tablet:gap-3 max-tablet:border-0 max-tablet:pl-0',
        indent && 'pl-11',
        locked ? 'cursor-default hover:bg-accent' : 'cursor-pointer hover:bg-accent',
      )}
      onClick={() => onToggle(screen.id, screen.kind)}
    >
      <Checkbox
        checked={checked}
        aria-disabled={locked}
        aria-label={caption ? `${label} — ${caption}` : label}
        className={cn(
          locked && 'data-[state=checked]:border-input data-[state=checked]:bg-muted data-[state=checked]:text-muted-foreground',
        )}
        onClick={(e) => {
          e.stopPropagation()
          onToggle(screen.id, screen.kind)
        }}
      />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {caption && <span className="shrink-0 truncate text-xs text-muted-foreground">{caption}</span>}
      {screen.kind === 'core' && (
        <Badge variant="secondary" className="w-20 text-muted-foreground">
          Core
        </Badge>
      )}
      {screen.kind === 'admin' && !isAdminRole && (
        <Badge variant="secondary" className="w-20 text-muted-foreground">
          Admin
        </Badge>
      )}
      {unsaved && <Badge className="w-20 bg-warning-soft text-warning">Unsaved</Badge>}
      {locked && <span className="sr-only">{tip}</span>}
    </li>
  )
  if (!locked) return row
  return (
    <Tooltip>
      <TooltipTrigger asChild>{row}</TooltipTrigger>
      <TooltipContent side="top" align="start" className="bg-foreground px-2 py-1.5 font-sans text-white [&>svg]:hidden">
        {tip}
      </TooltipContent>
    </Tooltip>
  )
}

/**
 * The rows of one group — the pages of the staff app, with the screens that open them.
 *
 * A page that one screen opens is a single line: the page's name, and the name of the screen behind it when that screen
 * opens other pages too (the four complaint pages all open the one "Service & Compensation" screen, and the caption says
 * so on each of them). A page that several screens open — the Business intelligence page, with one screen per report —
 * shows its name and then a line per screen, each with its own box.
 */
export function ScreenRows({
  rows,
  isChecked,
  unsavedIds,
  isAdminRole,
  readOnly = false,
  onToggle,
}: {
  rows: GrantRow[]
  isChecked: (screen: ScreenDto) => boolean
  /** Ids whose tick state differs from the last save — they carry the "Unsaved" badge. */
  unsavedIds: Set<string>
  isAdminRole: boolean
  /** True for a system role: every row is locked. */
  readOnly?: boolean
  onToggle: (screenId: string, kind: ScreenKind) => void
}) {
  const tip = readOnly ? SYSTEM_ROLE_TIP : LOCKED_TIP
  return (
    <ul>
      {rows.map((row) => {
        if (row.screens.length === 0) {
          /* A page whose screen is not registered yet: it opens for everybody, so there is nothing to grant. */
          return (
            <li
              key={row.key}
              className="flex h-12 items-center gap-5 border-b border-border pr-1.5 pl-4 text-sm text-muted-foreground max-tablet:h-10 max-tablet:border-0 max-tablet:pl-0"
            >
              <span className="min-w-0 flex-1 truncate">{row.label}</span>
              <span className="shrink-0 text-xs">No screen registered yet</span>
            </li>
          )
        }
        if (row.screens.length === 1) {
          const screen = row.screens[0]
          /* The screen's own name, when the row's page is only one of the pages that screen opens. */
          const caption = row.shared && screen.name.trim().toLowerCase() !== row.label.trim().toLowerCase() ? screen.name : undefined
          return (
            <ScreenLine
              key={row.key}
              screen={screen}
              label={row.label}
              caption={caption}
              isChecked={isChecked}
              unsavedIds={unsavedIds}
              isAdminRole={isAdminRole}
              readOnly={readOnly}
              tip={tip}
              onToggle={onToggle}
            />
          )
        }
        return (
          <li key={row.key}>
            <p className="flex h-8 items-center border-b border-border pl-4 text-xs font-semibold text-muted-foreground max-tablet:pl-0">
              {row.label}
            </p>
            <ul>
              {row.screens.map((screen) => (
                <ScreenLine
                  key={screen.id}
                  screen={screen}
                  label={screen.name}
                  indent
                  isChecked={isChecked}
                  unsavedIds={unsavedIds}
                  isAdminRole={isAdminRole}
                  readOnly={readOnly}
                  tip={tip}
                  onToggle={onToggle}
                />
              ))}
            </ul>
          </li>
        )
      })}
    </ul>
  )
}
