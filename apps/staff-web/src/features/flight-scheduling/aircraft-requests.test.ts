import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AircraftRequestRow, acceptedFor, aircraftGateReasons } from './aircraft-requests.ts'

const request = {
  purpose: 'new_flight',
  status: 'accepted',
  route_id: 'r1',
  flight_number: 'XX101',
  service_date: '2026-12-10T00:00:00.000Z',
  dep_at: '2026-12-10T03:00:00.000Z',
  arr_at: '2026-12-10T04:15:00.000Z',
} as AircraftRequestRow
const flight = { flight: 'XX101', date: '2026-12-10', routeId: 'r1', depAt: '2026-12-10T03:00:00Z', arrAt: '2026-12-10T04:15:00Z' }

describe('aircraft requests', () => {
  it('offers the button for aircraft gates, not for congestion alone', () => {
    assert.deepEqual(aircraftGateReasons([{ kind: 'congestion_exceeded', detail: 'full' }]), [])
    assert.deepEqual(aircraftGateReasons([{ kind: 'range_exceeded', detail: 'too far' }]), ['too far'])
  })

  it('matches an accepted request only while route and times are unchanged', () => {
    assert.ok(acceptedFor([request], flight))
    assert.equal(acceptedFor([request], { ...flight, depAt: '2026-12-10T05:00:00Z' }), undefined)
    assert.equal(acceptedFor([{ ...request, status: 'offered' }], flight), undefined)
  })
})
