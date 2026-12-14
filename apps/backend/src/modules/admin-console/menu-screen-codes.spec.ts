import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * A menu link whose screen code no feature registered would be hidden from every role but Admin, or (worse, for a typo
 * in a code that nobody checks) shown to everyone. The staff sidebar names its codes in the frontend and the backend
 * registers them, so nothing ties the two together at build time. This test reads both sides and does.
 *
 * It reads the frontend's source as text: the backend cannot import it, and the sidebar's code lives in a few small files.
 */
const MODULES = join(__dirname, '..')
const FRONTEND = join(__dirname, '..', '..', '..', '..', 'staff-web', 'src', 'features')
const CODE = /['"](f\d+\.[a-z0-9_]+|core\.[a-z0-9_]+)['"]/g

/** The files that name the codes the sidebar uses: the menu entries, the group item lists, the BI views, the baggage desk. */
const FRONTEND_FILES = ['admin-console/nav-entries.ts', 'admin-console/nav-items.ts', 'bi-dashboards/bi-views.ts', 'baggage/constants.ts']

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
  })
}

const codesIn = (text: string) => [...text.matchAll(CODE)].map((match) => match[1])

/**
 * Every code a feature registers: the source files that declare screens (they carry a `kind: 'assignable' | 'core' | 'admin'`),
 * and the `..._SCREEN = 'f14.operations'` constants that features register by name from another file.
 */
function registeredCodes(): Set<string> {
  const registered = new Set<string>()
  for (const file of files(MODULES).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))) {
    const text = readFileSync(file, 'utf8')
    if (/kind: '(assignable|core|admin)'/.test(text)) codesIn(text).forEach((code) => registered.add(code))
    for (const match of text.matchAll(/\b[A-Z_]*SCREEN[A-Z_]*\s*=\s*['"]([a-z0-9]+\.[a-z0-9_]+)['"]/g)) registered.add(match[1])
  }
  return registered
}

describe('screen codes the staff sidebar uses', () => {
  const registered = registeredCodes()

  it('finds the registered screens', () => {
    expect(registered.size).toBeGreaterThan(40)
  })

  it.each(FRONTEND_FILES)('%s names only registered screens', (file) => {
    const codes = [...new Set(codesIn(readFileSync(join(FRONTEND, file), 'utf8')))]
    expect(codes.length).toBeGreaterThan(0)
    expect(codes.filter((code) => !registered.has(code))).toEqual([])
  })

  /**
   * The other half of the same rule: a screen that no sidebar item opens is a screen an admin can grant but nobody can
   * reach — the Role access matrix would list it and the app would have no page for it. The core screens are the
   * exception: Home and My profile are on every account, not in the sidebar.
   */
  it('every registered screen has a sidebar item that opens it', () => {
    const named = new Set(FRONTEND_FILES.flatMap((file) => codesIn(readFileSync(join(FRONTEND, file), 'utf8'))))
    const orphans = [...registered].filter((code) => !named.has(code) && !code.startsWith('core.')).sort()
    expect(orphans).toEqual([])
  })
})
