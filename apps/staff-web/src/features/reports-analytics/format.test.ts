// Run inside apps/staff-web: node --test "src/features/reports-analytics/**/*.test.ts"
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatDateTime, formatDayMonth, formatDayMonthYear, formatRange, formatTime, formatUpdatedAt } from './format.ts'

test('instants are shown in Bangkok time, the zone the report days are cut in', () => {
  assert.equal(formatTime('2026-11-12T23:41:00Z'), '06:41')
  assert.equal(formatDateTime('2026-11-12T23:41:00Z'), '13 Nov, 06:41')
  assert.equal(formatDayMonthYear('2026-11-12T23:41:00Z'), '13 Nov 2026')
  assert.equal(formatUpdatedAt('2026-11-12T23:53:00Z'), 'Friday 13 Nov, 06:53 am')
})

test('calendar days stay on their own day', () => {
  assert.equal(formatDayMonth('2026-10-14'), '14 Oct')
  assert.equal(formatDayMonthYear('2026-11-12'), '12 Nov 2026')
  assert.equal(formatRange('2026-10-14', '2026-11-12'), '14 Oct – 12 Nov 2026')
})
