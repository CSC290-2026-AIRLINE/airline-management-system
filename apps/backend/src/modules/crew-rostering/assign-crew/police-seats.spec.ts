import type { DbService } from '@backend/db/db.service'
import { countFreeFrontAisleSeats, Feature3PoliceSeats, FRONT_ROWS } from './police-seats'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

type State = 'available' | 'held' | 'taken' | 'blocked'
/** A 3-3 row: A B C | D E F, the aisle between C and D, so D has `aisleBefore` and C is the seat before the aisle. */
const row = (n: number, states: Partial<Record<string, State>> = {}) => ({
  row: n,
  seats: ['A', 'B', 'C', 'D', 'E', 'F'].map((column) => ({
    seatCode: `${n}${column}`,
    column,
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
    const rows = [row(1, { C: 'taken', D: 'held' }), row(2, { C: 'blocked' }), row(3)]

    // row 1: none, row 2: D only, row 3: C and D
    expect(countFreeFrontAisleSeats(rows)).toBe(3)
  })

  it('looks only at the first rows, whatever order they arrive in', () => {
    const rows = [row(30), row(1), row(2)]

    expect(countFreeFrontAisleSeats(rows)).toBe(6)
  })
})

describe('Feature3PoliceSeats', () => {
  function setup(options: { layout?: unknown; taken?: { seat_code: string; status: string }[]; fails?: boolean } = {}) {
    const db = { seat_assignment: { findMany: jest.fn().mockResolvedValue(options.taken ?? []) } }
    const layouts = {
      getSeatMap: options.fails
        ? jest.fn().mockRejectedValue(new Error('The aircraft seat layout is unavailable'))
        : jest.fn().mockResolvedValue(options.layout ?? { cabins: [], rows: [row(1), row(2)] }),
    }
    return { db, layouts, source: new Feature3PoliceSeats(db as unknown as DbService, layouts) }
  }

  it('takes the seats Feature 3 has held or assigned out of the count, reading only', async () => {
    const { source, db } = setup({
      taken: [
        { seat_code: '1C', status: 'assigned' },
        { seat_code: '1D', status: 'held' },
      ],
    })

    expect(await source.freeSeats('flight-1')).toBe(2)
    expect(db.seat_assignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { flight_id: 'flight-1', status: { in: ['held', 'assigned'] } } }),
    )
  })

  it('answers null when Feature 3 has no usable seat map for the aircraft', async () => {
    const { source } = setup({ fails: true })

    expect(await source.freeSeats('flight-1')).toBeNull()
  })
})
