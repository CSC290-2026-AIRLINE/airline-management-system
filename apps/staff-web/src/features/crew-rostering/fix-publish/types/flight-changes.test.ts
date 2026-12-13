import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { changeTagFor, describeChange } from './flight-changes.ts'
import type { FlightChange } from './types.ts'

const change = (over: Partial<FlightChange>): FlightChange => ({
  legId: 'leg-1',
  flightId: 'flight-1',
  pairingCode: 'P-1',
  flightNumber: 'XX302',
  serviceDate: '2026-11-27',
  type: 'delayed',
  delayMinutes: 30,
  newDepAt: '2026-11-27T10:30:00.000Z',
  newDestination: null,
  fromAircraft: null,
  toAircraft: null,
  reasonCode: 'OTH',
  occurredAt: '2026-11-24T09:55:00.000Z',
  ...over,
})

describe('describeChange', () => {
  it('says how late a delayed flight is and when it now leaves, in Bangkok time', () => {
    assert.equal(describeChange(change({})), 'delayed 30 min, now leaves 17:30')
  })

  it('names the tail numbers, the diversion and the cancellation', () => {
    assert.equal(
      describeChange(change({ type: 'aircraft_changed', fromAircraft: 'HS-DM4', toAircraft: 'HS-O01' })),
      'aircraft changed HS-DM4 to HS-O01',
    )
    assert.equal(describeChange(change({ type: 'diverted', newDestination: 'KUL' })), 'diverted to KUL')
    assert.equal(describeChange(change({ type: 'cancelled' })), 'cancelled')
  })
})

describe('changeTagFor', () => {
  const item = (code: string, pairingCode = 'P-1') => ({ code, pairingCode }) as never

  it('tags a duty or rest break of the pairing, though the delayed leg is not the one the break names', () => {
    assert.equal(changeTagFor(item('DUTY_LIMIT'), [change({})]), 'XX302 delayed 30 min')
    assert.equal(changeTagFor(item('REST_SHORT'), [change({})]), 'XX302 delayed 30 min')
  })

  it('does not tag a break a changed time cannot cause, or one in another pairing', () => {
    assert.equal(changeTagFor(item('NO_LOCAL_CREW'), [change({})]), undefined)
    assert.equal(changeTagFor(item('DUTY_LIMIT', 'P-2'), [change({})]), undefined)
  })

  it('ties a wrong-fleet break to an aircraft change, and no break to a cancellation', () => {
    assert.equal(
      changeTagFor(item('WRONG_FLEET'), [change({ type: 'aircraft_changed', fromAircraft: 'HS-DM4', toAircraft: 'HS-O01' })]),
      'XX302 aircraft changed HS-DM4 to HS-O01',
    )
    assert.equal(changeTagFor(item('DUTY_LIMIT'), [change({ type: 'cancelled' })]), undefined)
    assert.equal(changeTagFor(item('DUTY_LIMIT'), [change({ type: 'aircraft_changed' })]), undefined)
  })

  it('uses the newest change of the pairing', () => {
    assert.equal(changeTagFor(item('DUTY_LIMIT'), [change({ delayMinutes: 60 }), change({ delayMinutes: 30 })]), 'XX302 delayed 60 min')
  })
})
