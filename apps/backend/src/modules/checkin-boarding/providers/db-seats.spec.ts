import type { DbService } from '@backend/db/db.service'
import { DbSeats } from './db-seats'
import { DEMO_LAYOUT } from './demo-data'
import { FixtureClock } from './fixture-providers'

// The generated Prisma client is ESM only: the provider under test never reaches a real database.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const NOW = new Date('2026-11-11T01:00:00.000Z')
const clock = new FixtureClock()

const seatRow = (over: Record<string, unknown> = {}) => ({
  id: 'sa-1',
  booking_coupon_id: 'bc-1',
  flight_id: 'flt-fy204',
  seat_code: '5B',
  status: 'held',
  hold_expires_at: new Date(NOW.getTime() + 300_000),
  fee_amount: 0,
  payment_id: null,
  assigned_at: null,
  released_at: null,
  ...over,
})

const couponRow = {
  id: 'bc-1',
  booking_passenger_id: 'bp-1',
  flight_id: 'flt-fy204',
  booking_segment: { cabin: 'economy' },
}

function build(over: Record<string, unknown> = {}) {
  const db = {
    seat_assignment: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockResolvedValue(seatRow()),
      update: jest.fn().mockResolvedValue(seatRow({ status: 'assigned' })),
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
    booking_coupon: { findFirst: jest.fn().mockResolvedValue(couponRow) },
    // The aircraft of the flight and the cabins it sells: the seat list is built from them.
    flight: { findUnique: jest.fn().mockResolvedValue({ aircraft: { aircraft_type: { layout: DEMO_LAYOUT } }, seat_inventory: [] }) },
    seat_fee: { findMany: jest.fn().mockResolvedValue([]), findFirst: jest.fn().mockResolvedValue(null) },
    ...over,
  }
  // The fake transaction runs the callback on the same fake client: no rollback is simulated.
  const fake = db as typeof db & { $transaction: jest.Mock }
  fake.$transaction = jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(fake))
  return { seats: new DbSeats(fake as unknown as DbService, clock), db: fake }
}

const statusOf = async (seats: DbSeats, code: string, viewer: { bookingPassengerId: string | null; cabin: 'economy' | null }) => {
  const map = await seats.seatMap('flt-fy204', viewer)
  return map.rows.flatMap((row) => row.seats).find((seat) => seat.code === code)?.status
}

describe('DbSeats', () => {
  it('a live hold by someone else shows the seat as taken', async () => {
    const { seats, db } = build()
    db.seat_assignment.findMany.mockResolvedValue([seatRow()])
    await expect(statusOf(seats, '5B', { bookingPassengerId: null, cabin: null })).resolves.toBe('taken')
  })

  it('an expired hold does not take the seat', async () => {
    const { seats, db } = build()
    db.seat_assignment.findMany.mockResolvedValue([seatRow({ hold_expires_at: new Date(NOW.getTime() - 1) })])
    await expect(statusOf(seats, '5B', { bookingPassengerId: null, cabin: null })).resolves.toBe('free')
  })

  it('a released seat is free, whatever the expiry of its row says', async () => {
    const { seats, db } = build()
    db.seat_assignment.findMany.mockResolvedValue([
      seatRow({ status: 'released', hold_expires_at: new Date(NOW.getTime() + 300_000), released_at: NOW }),
    ])
    await expect(statusOf(seats, '5B', { bookingPassengerId: null, cabin: null })).resolves.toBe('free')
  })

  it('the seat of another cabin is blocked for the viewer', async () => {
    const { seats } = build()
    await expect(statusOf(seats, '1A', { bookingPassengerId: 'bp-1', cabin: 'economy' })).resolves.toBe('blocked')
  })

  it('holding a taken seat raises SEAT_TAKEN', async () => {
    const { seats, db } = build()
    db.seat_assignment.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    await expect(seats.hold('flt-fy204', '5B', 'bp-1', 300_000)).rejects.toMatchObject({ code: 'SEAT_TAKEN' })
  })

  it('a hold writes the coupon, the flight and the expiry', async () => {
    const { seats, db } = build()
    await seats.hold('flt-fy204', '5B', 'bp-1', 300_000)
    expect(db.seat_assignment.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        booking_coupon_id: 'bc-1',
        flight_id: 'flt-fy204',
        seat_code: '5B',
        status: 'held',
        hold_expires_at: new Date(NOW.getTime() + 300_000),
      }),
    })
  })

  it('a seat of another cabin cannot be held', async () => {
    const { seats } = build()
    await expect(seats.hold('flt-fy204', '1A', 'bp-1', 300_000)).rejects.toMatchObject({ code: 'SEAT_TAKEN' })
  })

  it('an expired hold of the seat is given back before the new one is written', async () => {
    const { seats, db } = build()
    await seats.hold('flt-fy204', '5B', 'bp-1', 300_000)
    expect(db.seat_assignment.updateMany).toHaveBeenCalledWith({
      where: { flight_id: 'flt-fy204', seat_code: '5B', status: 'held', hold_expires_at: { lte: NOW } },
      data: { status: 'released', released_at: NOW, updated_at: NOW },
    })
  })

  it('the release and the new row are written in one transaction', async () => {
    const { seats, db } = build()
    const order: string[] = []
    db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      order.push('tx:start')
      try {
        return await fn(db)
      } finally {
        order.push('tx:end')
      }
    })
    db.seat_assignment.updateMany.mockImplementation((args: { where?: { seat_code?: string } }) => {
      order.push(args.where?.seat_code ? 'sweep' : 'release')
      return Promise.resolve({ count: 1 })
    })
    db.seat_assignment.create.mockImplementation(() => {
      order.push('create')
      return Promise.resolve(seatRow())
    })

    await seats.hold('flt-fy204', '5B', 'bp-1', 300_000)
    expect(order).toEqual(['tx:start', 'release', 'sweep', 'create', 'tx:end'])
  })

  it('holding a seat gives back the earlier hold, not the seat the passenger has', async () => {
    const { seats, db } = build()
    await seats.hold('flt-fy204', '5B', 'bp-1', 300_000)
    const release = db.seat_assignment.updateMany.mock.calls[0][0]
    expect(release.where).toMatchObject({ booking_coupon_id: 'bc-1' })
    expect(release.where.status).toBe('held')
  })

  it('confirming a hold gives the seat the passenger had back first', async () => {
    const { seats, db } = build()
    db.seat_assignment.findUnique.mockResolvedValue(seatRow())
    const order: string[] = []
    db.seat_assignment.updateMany.mockImplementation((args: { where?: { status?: string } }) => {
      order.push(args.where?.status === 'assigned' ? 'release' : 'promote')
      return Promise.resolve({ count: 1 })
    })
    await seats.confirm('sa-1', 'pay-1')
    expect(db.$transaction).toHaveBeenCalled()
    expect(order).toEqual(['release', 'promote'])
    expect(db.seat_assignment.updateMany).toHaveBeenCalledWith({
      where: { booking_coupon_id: 'bc-1', status: 'assigned', id: { not: 'sa-1' } },
      data: { status: 'released', released_at: NOW, updated_at: NOW },
    })
  })

  it('an expired hold cannot be confirmed and the transaction rolls back', async () => {
    const { seats, db } = build()
    db.seat_assignment.findUnique.mockResolvedValue(seatRow({ hold_expires_at: new Date(NOW.getTime() - 1) }))
    db.seat_assignment.updateMany.mockResolvedValue({ count: 0 })
    let rolledBack = false
    db.$transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      try {
        return await fn(db)
      } catch (error) {
        rolledBack = true
        throw error
      }
    })
    await expect(seats.confirm('sa-1', null)).rejects.toMatchObject({ code: 'LOCK_EXPIRED' })
    expect(rolledBack).toBe(true)
  })

  it('confirming a paid seat records the payment id', async () => {
    const { seats, db } = build()
    db.seat_assignment.findUnique.mockResolvedValue(seatRow())
    db.seat_assignment.updateMany.mockResolvedValue({ count: 1 })
    await seats.confirm('sa-1', 'pay-1')
    expect(db.seat_assignment.updateMany).toHaveBeenCalledWith({
      where: { id: 'sa-1', status: 'held', hold_expires_at: { gt: NOW } },
      data: { status: 'assigned', assigned_at: NOW, payment_id: 'pay-1', updated_at: NOW },
    })
  })

  it('stretching a hold moves the end of a live hold only', async () => {
    const { seats, db } = build()
    const until = new Date(NOW.getTime() + 15 * 60_000)
    db.seat_assignment.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 })
    await expect(seats.extendHold('sa-1', until)).resolves.toBe(true)
    expect(db.seat_assignment.updateMany).toHaveBeenCalledWith({
      where: { id: 'sa-1', status: 'held', hold_expires_at: { gt: NOW } },
      data: { hold_expires_at: until, updated_at: NOW },
    })
    // Released, confirmed or run out: nothing to stretch.
    await expect(seats.extendHold('sa-1', until)).resolves.toBe(false)
  })

  it('a hold that is not live any more cannot be confirmed', async () => {
    const { seats, db } = build()
    db.seat_assignment.findUnique.mockResolvedValue(seatRow())
    db.seat_assignment.updateMany.mockResolvedValue({ count: 0 })
    await expect(seats.confirm('sa-1', null)).rejects.toMatchObject({ code: 'LOCK_EXPIRED' })
  })

  it('an expired hold cannot be confirmed', async () => {
    const { seats, db } = build()
    db.seat_assignment.findUnique.mockResolvedValue(seatRow({ hold_expires_at: new Date(NOW.getTime() - 1) }))
    await expect(seats.confirm('sa-1', null)).rejects.toMatchObject({ code: 'LOCK_EXPIRED' })
  })

  it('the assigned seat of a passenger is read back', async () => {
    const { seats, db } = build()
    db.seat_assignment.findFirst.mockResolvedValue(seatRow({ status: 'assigned', seat_code: '18B' }))
    await expect(seats.assigned('bp-1', 'flt-fy204')).resolves.toEqual({ seatCode: '18B', type: 'standard', paymentId: null })
    expect(db.seat_assignment.findFirst).toHaveBeenCalledWith({
      where: { booking_coupon: { booking_passenger_id: 'bp-1' }, flight_id: 'flt-fy204', status: 'assigned' },
    })
  })

  it('the assigned seats of several flights are read in one query, by flight and booking passenger', async () => {
    const { seats, db } = build()
    db.seat_assignment.findMany.mockResolvedValue([
      { ...seatRow({ status: 'assigned', seat_code: '14A' }), booking_coupon: { booking_passenger_id: 'bp-1' } },
      { ...seatRow({ status: 'assigned', seat_code: '9F', flight_id: 'flt-fy318' }), booking_coupon: { booking_passenger_id: 'bp-1' } },
    ])
    const found = await seats.assignedSeats(['flt-fy204', 'flt-fy318'])
    expect(found.get('flt-fy204')?.get('bp-1')).toBe('14A')
    expect(found.get('flt-fy318')?.get('bp-1')).toBe('9F')
    expect(db.seat_assignment.findMany).toHaveBeenCalledTimes(1)
    expect(db.seat_assignment.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { flight_id: { in: ['flt-fy204', 'flt-fy318'] }, status: 'assigned' } }),
    )
  })

  it('releasing the seats of a passenger touches one flight only', async () => {
    const { seats, db } = build()
    db.seat_assignment.updateMany.mockResolvedValue({ count: 1 })
    await seats.releaseAssigned('bp-1', 'flt-fy204')
    expect(db.seat_assignment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { booking_coupon: { booking_passenger_id: 'bp-1' }, flight_id: 'flt-fy204', status: { in: ['held', 'assigned'] } },
      }),
    )
  })

  it('a live hold is read back from its row, a released one is not', async () => {
    const { seats, db } = build()
    const coupon = { booking_coupon: { booking_passenger_id: 'bp-1' } }
    db.seat_assignment.findUnique.mockResolvedValueOnce({ ...seatRow({ fee_amount: 250 }), ...coupon })
    await expect(seats.lock('sa-1')).resolves.toMatchObject({ id: 'sa-1', seatCode: '5B', fee: 250, bookingPassengerId: 'bp-1' })
    db.seat_assignment.findUnique.mockResolvedValueOnce({ ...seatRow({ status: 'released' }), ...coupon })
    await expect(seats.lock('sa-1')).resolves.toBeNull()
  })

  it('a premium economy passenger gets a free seat of their cabin', async () => {
    const { seats, db } = build()
    db.booking_coupon.findFirst.mockResolvedValue({ ...couponRow, booking_segment: { cabin: 'premium_economy' } })
    await expect(seats.assignAnyStandard('flt-fy204', 'bp-1', { avoidExitRow: false })).resolves.toEqual({
      seatCode: '8A',
      type: 'standard',
    })
    await expect(seats.hold('flt-fy204', '9F', 'bp-1', 300_000)).resolves.toMatchObject({ seatCode: '9F' })
  })

  it('the seat map is the aircraft of the flight: a plain grid split by the seat inventory', async () => {
    const { seats, db } = build()
    db.flight.findUnique.mockResolvedValue({
      aircraft: { aircraft_type: { layout: { rows: 3, seats_per_row: 4 } } },
      seat_inventory: [
        { cabin: 'premium_economy', capacity: 4 },
        { cabin: 'economy', capacity: 8 },
      ],
    })
    const map = await seats.seatMap('flt-other', { bookingPassengerId: null, cabin: null })
    expect(map.rows.map((row) => row.seats.map((seat) => `${seat.code}:${seat.cabin}`))).toEqual([
      ['1A:premium_economy', '1B:premium_economy', '1C:premium_economy', '1D:premium_economy'],
      ['2A:economy', '2B:economy', '2C:economy', '2D:economy'],
      ['3A:economy', '3B:economy', '3C:economy', '3D:economy'],
    ])
    expect(db.flight.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'flt-other' } }))
  })

  it('a blocked seat of the layout is shown blocked, cannot be held and is never given out', async () => {
    const { seats, db } = build()
    db.flight.findUnique.mockResolvedValue({
      aircraft: {
        aircraft_type: {
          layout: { cabins: [{ cabin_class: 'economy', first_row: 1, last_row: 1, columns: ['A', 'B'], blocked_seats: ['1A'] }] },
        },
      },
      seat_inventory: [],
    })
    expect(await statusOf(seats, '1A', { bookingPassengerId: null, cabin: null })).toBe('blocked')
    await expect(seats.hold('flt-fy204', '1A', 'bp-1', 300_000)).rejects.toMatchObject({ code: 'SEAT_TAKEN' })
    await expect(seats.assignAnyStandard('flt-fy204', 'bp-1', { avoidExitRow: false })).resolves.toMatchObject({ seatCode: '1B' })
  })

  it('assignAnyStandard takes a free standard seat of the cabin', async () => {
    const { seats, db } = build()
    db.seat_assignment.create.mockResolvedValue(seatRow({ status: 'assigned', seat_code: '6A' }))
    await expect(seats.assignAnyStandard('flt-fy204', 'bp-1', { avoidExitRow: true })).resolves.toEqual({
      seatCode: '6A',
      type: 'standard',
    })
  })

  it('assignAnyStandard skips a seat that is taken', async () => {
    const { seats, db } = build()
    db.seat_assignment.findMany.mockResolvedValue([seatRow({ status: 'assigned', seat_code: '6A' })])
    db.seat_assignment.create.mockResolvedValue(seatRow({ status: 'assigned', seat_code: '6B' }))
    await expect(seats.assignAnyStandard('flt-fy204', 'bp-1', { avoidExitRow: true })).resolves.toMatchObject({ seatCode: '6B' })
  })

  it('assignAnyStandard takes the next seat when another passenger took the first', async () => {
    const { seats, db } = build()
    db.seat_assignment.create
      .mockRejectedValueOnce(Object.assign(new Error('unique'), { code: 'P2002' }))
      .mockResolvedValueOnce(seatRow({ status: 'assigned', seat_code: '6B' }))
    await expect(seats.assignAnyStandard('flt-fy204', 'bp-1', { avoidExitRow: true })).resolves.toMatchObject({ seatCode: '6B' })
  })

  it('assignAnyStandard answers SEAT_TAKEN when no free seat can be written', async () => {
    const { seats, db } = build()
    db.seat_assignment.create.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }))
    await expect(seats.assignAnyStandard('flt-fy204', 'bp-1', { avoidExitRow: true })).rejects.toMatchObject({
      code: 'SEAT_TAKEN',
    })
  })
})
