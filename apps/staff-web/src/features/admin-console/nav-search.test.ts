import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { groupEntries, isUnder, searchEntries, screensForPath, visibleEntries } from './nav-search.ts'

const entries = [
  { group: 'Crew & Rostering', label: 'Roster runs' },
  { group: 'Crew & Rostering', label: 'Crew' },
  { group: 'Payments & Refunds', label: 'Refund Queue' },
  { group: 'Payments & Refunds', label: 'Payment Lookup' },
  { group: 'Loyalty Programme', label: 'Member Lookup' },
  { group: 'Flight Scheduling', label: 'Schedule board' },
]

const labels = (query: string) => searchEntries(entries, query).map((e) => e.label)

describe('searchEntries', () => {
  it('returns everything in sidebar order for a blank query', () => {
    assert.deepEqual(
      labels('  '),
      entries.map((e) => e.label),
    )
  })

  it('ignores case and punctuation', () => {
    assert.deepEqual(labels('LOOKUP'), ['Payment Lookup', 'Member Lookup'])
    assert.deepEqual(labels('schedule-board'), ['Schedule board'])
  })

  it('ranks the start of a label above its group name', () => {
    assert.deepEqual(labels('crew'), ['Crew', 'Roster runs'])
    assert.deepEqual(labels('pay'), ['Payment Lookup', 'Refund Queue'])
  })

  it('needs every word, in any order', () => {
    assert.deepEqual(labels('lookup pay'), ['Payment Lookup'])
    assert.deepEqual(labels('pay lookup'), ['Payment Lookup'])
  })

  it('forgives a small typo in a longer word', () => {
    assert.deepEqual(labels('refnd'), ['Refund Queue'])
    assert.deepEqual(labels('pament'), ['Payment Lookup'])
  })

  it('is not set off by one or two letters in the middle of a word', () => {
    assert.deepEqual(labels('ay'), [])
    assert.deepEqual(labels('ue'), [])
  })

  it('matches a single letter only at the start of a label word, never a group', () => {
    assert.deepEqual(labels('p'), ['Payment Lookup'])
  })

  it('returns nothing when no entry matches', () => {
    assert.deepEqual(labels('zzz'), [])
  })

  it('keeps sidebar order between equal matches', () => {
    assert.deepEqual(labels('r'), ['Roster runs', 'Refund Queue'])
  })
})

describe('groupEntries', () => {
  it('orders groups by their best match and keeps rank inside each', () => {
    const ranked = searchEntries(entries, 'lookup')
    assert.deepEqual(
      groupEntries(ranked).map((g) => [g.group, g.items.map((e) => e.label)]),
      [
        ['Payments & Refunds', ['Payment Lookup']],
        ['Loyalty Programme', ['Member Lookup']],
      ],
    )
  })
})

describe('visibleEntries', () => {
  const items = [
    { label: 'Fare Setup', screens: ['f04.fare_setup'] },
    { label: 'Reports', screens: ['f14.operations', 'f14.finance'] },
    { label: 'Fleet' },
  ]
  const names = (codes: string[] | null) => visibleEntries(items, codes).map((i) => i.label)

  it('hides a coded item the role does not hold, and keeps one with no registered screen', () => {
    assert.deepEqual(names([]), ['Fleet'])
    assert.deepEqual(names(['f04.fare_setup']), ['Fare Setup', 'Fleet'])
  })

  it('shows an item when the role holds any one of its screens', () => {
    assert.deepEqual(names(['f14.finance']), ['Reports', 'Fleet'])
  })

  it('hides nothing when the codes could not be loaded', () => {
    assert.deepEqual(names(null), ['Fare Setup', 'Reports', 'Fleet'])
  })
})

describe('screensForPath', () => {
  const owns = (prefix: string) => (path: string) => path === prefix || path.startsWith(prefix + '/')
  const items = [
    { label: 'Complaint queue', to: '/complaints', screens: ['f13.service_compensation'], isActive: (p: string) => p === '/complaints' },
    { label: 'Fleet', to: '/aircraft', screens: ['f09.fleet_aircraft'], isActive: owns('/aircraft') },
    { label: 'Aircraft types', to: '/aircraft-types', screens: ['f09.aircraft_types'], isActive: owns('/aircraft-types') },
    { label: 'Open to all', to: '/open', isActive: owns('/open') },
  ]

  it('finds the screen of a page and of a detail page beneath it', () => {
    assert.deepEqual(screensForPath(items, '/aircraft'), { name: 'Fleet', screens: ['f09.fleet_aircraft'] })
    assert.deepEqual(screensForPath(items, '/complaints/123'), { name: 'Complaint queue', screens: ['f13.service_compensation'] })
  })

  it('does not mix up routes that share a prefix', () => {
    assert.deepEqual(screensForPath(items, '/aircraft-types/7'), { name: 'Aircraft types', screens: ['f09.aircraft_types'] })
  })

  it('leaves a page with no screen, and a route the menu does not list, unguarded', () => {
    assert.equal(screensForPath(items, '/open'), null)
    assert.equal(screensForPath(items, '/settings'), null)
  })
})

describe('isUnder', () => {
  it('matches the path itself and pages beneath it, not lookalike prefixes', () => {
    assert.equal(isUnder('/aircraft', '/aircraft'), true)
    assert.equal(isUnder('/aircraft/42', '/aircraft'), true)
    assert.equal(isUnder('/aircraft-types', '/aircraft'), false)
  })
})
