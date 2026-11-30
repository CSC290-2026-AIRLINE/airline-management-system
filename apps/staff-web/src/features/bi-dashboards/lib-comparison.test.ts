import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { defaultFilters } from './lib-comparison.ts'

describe('defaultFilters', () => {
  it('takes the month in Bangkok, so 1 December 05:00 Bangkok already defaults to November', () => {
    const filters = defaultFilters(new Date('2026-11-30T22:00:00Z'))
    assert.equal(filters.from, '2026-11-01')
    assert.equal(filters.to, '2026-11-30')
  })

  it('crosses the year', () => {
    const filters = defaultFilters(new Date('2026-01-15T00:00:00Z'))
    assert.equal(filters.from, '2025-12-01')
    assert.equal(filters.to, '2025-12-31')
  })
})
