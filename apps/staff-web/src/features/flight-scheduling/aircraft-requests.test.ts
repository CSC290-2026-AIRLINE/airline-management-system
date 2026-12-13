import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  type AircraftRequestRow,
  acceptedFor,
  aircraftGateReasons,
  fillable,
  openRequestOf,
  previewOfRequest,
} from './aircraft-requests.ts'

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

  it('treats a pending, offered or accepted new-flight request as already sent', () => {
    assert.ok(openRequestOf([{ ...request, status: 'pending' }]))
    assert.ok(openRequestOf([{ ...request, status: 'offered' }]))
    assert.ok(openRequestOf([request]))
    assert.equal(
      openRequestOf([
        { ...request, purpose: 'replacement' },
        { ...request, status: 'rejected' },
      ]),
      undefined,
    )
  })

  it('never replaces an aircraft staff already chose', () => {
    const row = { ...flight, key: 'XX101-2026-12-10', skipped: false, aircraft: '' }
    const accepted = [{ ...request, offered_aircraft_id: 'offered' }]
    assert.equal(fillable([row], [row], accepted)[0].aircraft, 'offered')
    assert.deepEqual(fillable([row], [{ key: row.key, aircraft: 'by-hand' }], accepted), [])
  })

  it('rebuilds the previewed flight in each airport local time, so it matches its request again', () => {
    const late = { ...request, dep_at: '2026-12-10T16:43:00.000Z', arr_at: '2026-12-10T17:58:00.000Z' }
    const row = previewOfRequest(late, 'Asia/Bangkok', 'Asia/Bangkok')
    assert.deepEqual([row.date, row.departs, row.arrives, row.overnight], ['2026-12-10', '23:43', '00:58', true])
    assert.ok(acceptedFor([late], row))
  })

  it('matches an accepted request only while route and times are unchanged', () => {
    assert.ok(acceptedFor([request], flight))
    assert.equal(acceptedFor([request], { ...flight, depAt: '2026-12-10T05:00:00Z' }), undefined)
    assert.equal(acceptedFor([{ ...request, status: 'offered' }], flight), undefined)
  })
})
