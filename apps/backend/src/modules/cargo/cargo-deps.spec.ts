jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

import { getAircraftCapacity, refundFull, seatsTakenOnFlight, setCargoRefundPort } from './cargo-deps'

function makeDb() {
  return {
    aircraft: { findUnique: jest.fn() },
    seat_inventory: { aggregate: jest.fn() },
    flight_setting: { findFirst: jest.fn() },
  }
}

describe('seatsTakenOnFlight', () => {
  it('adds the held and sold seats over every cabin', async () => {
    const db = makeDb()
    db.seat_inventory.aggregate.mockResolvedValue({ _sum: { held_count: 12, sold_count: 90 } })
    await expect(seatsTakenOnFlight(db as never, 'f1')).resolves.toBe(102)
    expect(db.seat_inventory.aggregate).toHaveBeenCalledWith(expect.objectContaining({ where: { flight_id: 'f1' } }))
  })

  it('is zero for a flight with no seat inventory', async () => {
    const db = makeDb()
    db.seat_inventory.aggregate.mockResolvedValue({ _sum: { held_count: null, sold_count: null } })
    await expect(seatsTakenOnFlight(db as never, 'f1')).resolves.toBe(0)
  })
})

describe('getAircraftCapacity', () => {
  const type = (layout: unknown) => ({ aircraft_type: { hold_weight_limit_kg: 18000, layout } })

  it('counts sellable seats from the cabin layout, leaving blocked seats out', async () => {
    const db = makeDb()
    db.aircraft.findUnique.mockResolvedValue(
      type({
        cabins: [{ cabin_class: 'economy', first_row: 1, last_row: 10, columns: ['A', 'B', 'C', 'D'], aisles_after: ['B'] }],
      }),
    )
    await expect(getAircraftCapacity(db as never, 'ac1')).resolves.toEqual({ holdLimitKg: 18000, sellableSeats: 40 })
  })

  it('falls back to 180 seats for a layout that is not in the cabin format', async () => {
    const db = makeDb()
    db.aircraft.findUnique.mockResolvedValue(type({ rows: 30, seats_per_row: 6 }))
    await expect(getAircraftCapacity(db as never, 'ac1')).resolves.toEqual({ holdLimitKg: 18000, sellableSeats: 180 })
  })

  it('falls back when the aircraft is missing', async () => {
    const db = makeDb()
    db.aircraft.findUnique.mockResolvedValue(null)
    await expect(getAircraftCapacity(db as never, 'ac1')).resolves.toEqual({ holdLimitKg: 4000, sellableSeats: 180 })
  })
})

describe('refundFull', () => {
  afterEach(() => setCargoRefundPort(undefined))

  it('asks Feature 5 for the refund', async () => {
    const port = jest.fn().mockResolvedValue({ id: 'r-real' })
    setCargoRefundPort(port)

    const result = await refundFull('CB-000004', 'pay-4', 150, 'cancel')

    expect(result).toEqual({ refundId: 'r-real' })
    expect(port).toHaveBeenCalledWith({ bookingRef: 'CB-000004', paymentId: 'pay-4', amount: 150, reason: 'cancel' })
  })

  it('answers no refund id when the payment was only authorised and got voided', async () => {
    setCargoRefundPort(jest.fn().mockResolvedValue(undefined))
    expect(await refundFull('CB-000005', 'pay-5', 10, 'rejected')).toEqual({ refundId: undefined })
  })

  it('passes a Feature 5 failure on to the caller', async () => {
    setCargoRefundPort(jest.fn().mockRejectedValue(new Error('provider down')))
    await expect(refundFull('CB-000006', 'pay-6', 10, 'flight')).rejects.toThrow('provider down')
  })

  it('refuses to refund when Feature 5 is not registered, instead of recording a refund itself', async () => {
    await expect(refundFull('CB-000007', 'pay-7', 10, 'cancel')).rejects.toThrow('not registered')
  })
})
