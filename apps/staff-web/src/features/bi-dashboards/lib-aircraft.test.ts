import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { inServiceAircraft } from './lib-aircraft.ts'

describe('inServiceAircraft', () => {
  it('keeps aircraft that flew or were grounded on some day of the range', () => {
    const flying = { tail_number: 'HS-XA1', available_days: 30, out_of_service_days: 0 }
    const grounded = { tail_number: 'HS-XA3', available_days: 0, out_of_service_days: 2 }
    assert.deepEqual(inServiceAircraft([flying, grounded]), [flying, grounded])
  })

  it('drops aircraft that were not in service on any day of the range', () => {
    const notYetInService = { tail_number: 'HS-NEW', available_days: 0, out_of_service_days: 0 }
    const flying = { tail_number: 'HS-XA1', available_days: 30, out_of_service_days: 0 }
    assert.deepEqual(inServiceAircraft([notYetInService, flying]), [flying])
  })

  it('returns an empty list when no aircraft was in service', () => {
    const idle = [
      { tail_number: 'HS-F6A', available_days: 0, out_of_service_days: 0 },
      { tail_number: 'HS-F6B', available_days: 0, out_of_service_days: 0 },
    ]
    assert.deepEqual(inServiceAircraft(idle), [])
  })
})
