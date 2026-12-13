import type { DbService } from '@backend/db/db.service'
import { countFreeFrontAisleSeats, Feature3PoliceSeats, FRONT_ROWS } from './police-seats'
import type { SeatMapPort } from '@backend/modules/booking-pnr/contracts'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

type State = 'available' | 'held' | 'taken' | 'blocked'
type Options = { states?: Partial<Record<string, State>>; cabin?: string; type?: string }
/** A 3-3 row: A B C | D E F, the aisle between C and D, so D has `aisleBefore` and C is the seat before the aisle. */
const row = (n: number, { states = {}, cabin = 'economy', type = 'standard' }: Options = {}) => ({
  row: n,
  seats: ['A', 'B', 'C', 'D', 'E', 'F'].map((column) => ({
    seatCode: `${n}${column}`,
    column,
    cabin,
    type,
    blocked: states[column] === 'blocked',
    aisleBefore: column === 'D',
    state: states[column] ?? 'available',
  })),
})

describe('countFreeFrontAisleSeats', () => {
  it('counts the two seats beside the aisle in each of the front rows', () => {
    const rows = Array.from({ length: 10 }, (_, i) => row(i + 1))

    expect(countFreeFrontAisleSeats(rows)).toBe(FRONT_ROWS * 2)
  })

  it('leaves out seats that are held, taken or blocked, and window and middle seats', () => {
    const rows = [row(1, { states: { C: 'taken', D: 'held' } }), row(2, { states: { C: 'blocked' } }), row(3)]

    // row 1: none, row 2: D only, row 3: C and D
    expect(countFreeFrontAisleSeats(rows)).toBe(3)
  })

  it('looks only at the first rows, whatever order they arrive in', () => {
    const rows = [row(30), row(1), row(2)]

    expect(countFreeFrontAisleSeats(rows)).toBe(6)
  })

  it('starts at the front of economy and skips seats that carry a fee', () => {
    const business = Array.from({ length: FRONT_ROWS }, (_, i) => row(i + 1, { cabin: 'business' }))
    const rows = [...business, row(10, { type: 'extra_legroom' }), row(11, { type: 'exit' }), row(12)]

    // Business rows are not counted; rows 10 and 11 are the front of economy but paid, so only row 12's two aisle seats count.
    expect(countFreeFrontAisleSeats(rows)).toBe(2)
  })
})

describe('Feature3PoliceSeats', () => {
  const layoutError = Object.assign(new Error('The aircraft seat layout is unavailable'), { name: 'BookingError' })

  function setup(options: { taken?: { flight_id: string; seat_code: string; status: string }[]; fails?: Error } = {}) {
    const db = { seat_assignment: { findMany: jest.fn().mockResolvedValue(options.taken ?? []) } }
    const layouts = {
      getSeatMap: jest.fn((flightId: string) =>
        options.fails && flightId === 'flight-2' ? Promise.reject(options.fails) : Promise.resolve({ cabins: [], rows: [row(1), row(2)] }),
      ),
    }
    return { db, layouts, source: new Feature3PoliceSeats(db as unknown as DbService, layouts as unknown as SeatMapPort) }
  }

  it('takes the seats Feature 3 has held or assigned out of the count, in one read for every flight', async () => {
    const { source, db } = setup({
      taken: [
        { flight_id: 'flight-1', seat_code: '1C', status: 'assigned' },
        { flight_id: 'flight-1', seat_code: '1D', status: 'held' },
        { flight_id: 'flight-2', seat_code: '2C', status: 'assigned' },
      ],
    })

    expect([...(await source.freeSeats(['flight-1', 'flight-2', 'flight-1']))]).toEqual([
      ['flight-1', 2],
      ['flight-2', 3],
    ])
    expect(db.seat_assignment.findMany).toHaveBeenCalledTimes(1)
    expect(db.seat_assignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { flight_id: { in: ['flight-1', 'flight-2'] }, status: { in: ['held', 'assigned'] } } }),
    )
  })

  it('leaves out a flight Feature 3 has no usable seat map for', async () => {
    const { source } = setup({ fails: layoutError })

    expect([...(await source.freeSeats(['flight-1', 'flight-2']))]).toEqual([['flight-1', 4]])
  })

  it('passes on any other failure instead of skipping the check', async () => {
    const { source } = setup({ fails: new Error('connection lost') })

    await expect(source.freeSeats(['flight-1', 'flight-2'])).rejects.toThrow('connection lost')
  })
})
