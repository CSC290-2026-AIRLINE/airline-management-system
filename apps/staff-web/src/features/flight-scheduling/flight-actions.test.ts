import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { flightActions } from './flight-actions.ts'

const DEP = '2026-12-10T03:00:00Z'
const ARR = '2026-12-10T05:00:00Z'
const at = (status: string, time: string) => flightActions(status, DEP, ARR, Date.parse(time))

describe('flight actions', () => {
  it('allows changes only for a scheduled or delayed flight before departure', () => {
    assert.deepEqual(at('delayed', '2026-12-10T02:00:00Z'), { change: true, divert: true, hold: false })
    assert.equal(at('diverted', '2026-12-10T02:00:00Z').change, false)
    assert.deepEqual(at('scheduled', '2026-12-10T04:00:00Z'), { change: false, divert: true, hold: true })
  })

  it('allows nothing new once the flight has arrived', () => {
    assert.deepEqual(at('scheduled', '2026-12-10T06:00:00Z'), { change: false, divert: false, hold: false })
  })
})
