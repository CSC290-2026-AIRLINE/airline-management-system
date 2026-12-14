// StockTransfersService test: moving the catering order to the aircraft
// gives back the warehouse reservation of the flight's paid orders.
// Before, quantity_on_hand dropped but quantity_reserved kept the
// units, so available stock went negative after every flight.

import type { DbService } from '../../../db/db.service'
import type { AuditService } from '../common/audit.service'
import type { ReservationsService } from '../common/reservations.service'
import { StockTransfersService } from './stock-transfers.service'

jest.mock('../../../db/db.service', () => ({ DbService: class {} }))

const NOW = new Date('2026-11-23T10:00:00Z')

const INPUT = {
  flightId: 'flight-1',
  aircraftId: 'aircraft-1',
  warehouseId: 'wh-1',
  lines: [{ productId: 'meal-a', quantity: 5 }],
  staffId: 'staff-1',
  occurredAt: NOW,
}

const paidOrder = (id: string, lines: Array<{ product_id: string; quantity: number }>) => ({ id, product_order_line: lines })

function setup(
  opts: {
    paidOrders?: unknown[]
    released?: unknown[]
    alreadyTransferred?: unknown[]
    onboard?: unknown[]
    openFlight?: unknown
    laterFlight?: unknown
    departed?: boolean
    warehouseBatches?: unknown[]
    warehouseStock?: unknown
  } = {},
) {
  const tx = {
    $queryRaw: jest.fn(),
    flight: {
      findUniqueOrThrow: jest.fn().mockResolvedValue({
        id: 'flight-1',
        aircraft_id: 'aircraft-1',
        scheduled_dep_at: new Date('2026-11-23T11:00:00Z'),
        dep_at: opts.departed ? NOW : new Date('2026-11-23T11:00:00Z'),
        status: 'scheduled',
      }),
      findFirst: jest
        .fn()
        .mockResolvedValueOnce(opts.openFlight ?? null)
        .mockResolvedValue(opts.laterFlight ?? null),
    },
    catering_order: {
      findUnique: jest.fn().mockResolvedValue({ status: 'generated' }),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    stock_transfer: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockResolvedValue({
        id: 'transfer-1',
        flight_id: 'flight-1',
        aircraft_id: 'aircraft-1',
        warehouse_id: 'wh-1',
        transferred_at: NOW,
        staff_id: 'staff-1',
      }),
    },
    stock_batch: {
      findMany: jest
        .fn()
        .mockResolvedValue(opts.warehouseBatches ?? [{ id: 'batch-1', quantity_remaining: 50, is_damaged: false, expires_at: null }]),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    warehouse_stock: {
      update: jest.fn(),
      findUnique: jest
        .fn()
        .mockResolvedValue(opts.warehouseStock ?? { quantity_on_hand: 100, quantity_reserved: 0, product: { name: 'Meal A' } }),
    },
    aircraft_stock: { upsert: jest.fn(), findMany: jest.fn().mockResolvedValue(opts.onboard ?? []) },
    stock_transfer_line: { create: jest.fn().mockResolvedValue({ id: 'stl-1' }) },
    stock_movement: { create: jest.fn(), findMany: jest.fn().mockResolvedValue(opts.released ?? []) },
    product_order: { findMany: jest.fn().mockResolvedValue(opts.paidOrders ?? []) },
  }
  const db = {
    $transaction: jest.fn((fn: (t: typeof tx) => unknown) => fn(tx)),
    stock_transfer_line: { findMany: jest.fn().mockResolvedValue(opts.alreadyTransferred ?? []) },
    // The earlier transfer, returned when a retry has nothing to move.
    stock_transfer: {
      findMany: jest.fn().mockResolvedValue(
        opts.alreadyTransferred
          ? [
              {
                id: 'transfer-0',
                flight_id: 'flight-1',
                aircraft_id: 'aircraft-1',
                warehouse_id: 'wh-1',
                transferred_at: NOW,
                staff_id: 'staff-1',
                stock_transfer_line: [],
              },
            ]
          : [],
      ),
    },
  }
  const reservations = { release: jest.fn().mockResolvedValue(true) }
  const service = new StockTransfersService(
    db as unknown as DbService,
    { record: jest.fn() } as unknown as AuditService,
    { now: () => NOW },
    reservations as unknown as ReservationsService,
  )
  return { service, tx, reservations }
}

describe('StockTransfersService reservation release', () => {
  it('releases the reservation of every paid order for the moved products', async () => {
    const { service, reservations } = setup({
      paidOrders: [
        paidOrder('order-1', [
          { product_id: 'meal-a', quantity: 2 },
          { product_id: 'meal-a', quantity: 1 },
        ]),
        paidOrder('order-2', [{ product_id: 'snack-b', quantity: 4 }]),
      ],
    })

    await service.transferToAircraft(INPUT)

    // order-2's product was not moved, so its stock stays held.
    expect(reservations.release).toHaveBeenCalledTimes(1)
    expect(reservations.release).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ warehouseId: 'wh-1', productId: 'meal-a', quantity: 3, orderId: 'order-1', flightId: 'flight-1' }),
    )
  })

  it('skips an order whose reservation was already released, so the transaction is not aborted', async () => {
    const { service, reservations } = setup({
      paidOrders: [paidOrder('order-1', [{ product_id: 'meal-a', quantity: 2 }])],
      released: [{ product_order_id: 'order-1', product_id: 'meal-a' }],
    })

    await service.transferToAircraft(INPUT)

    expect(reservations.release).not.toHaveBeenCalled()
  })

  it('loads only the difference after excluding onboard stock that expires before arrival', async () => {
    const product = { name: 'Chocolate', category: 'snack' }
    const { service, tx } = setup({
      onboard: [
        { product_id: 'meal-a', quantity: 55, stock_batch: { product, is_damaged: false, expires_at: null } },
        { product_id: 'meal-a', quantity: 5, stock_batch: { product, is_damaged: false, expires_at: new Date('2026-11-23T11:00:00Z') } },
      ],
    })
    const result = await service.transferToAircraft(
      { ...INPUT, lines: [{ productId: 'meal-a', quantity: 70 }] },
      new Date('2026-11-23T12:00:00Z'),
    )
    expect(result?.lines.map((line) => line.quantity)).toEqual([15])
    expect(tx.stock_batch.updateMany).toHaveBeenCalledWith(expect.objectContaining({ data: { quantity_remaining: { decrement: 15 } } }))
  })

  it('tops up a transferred order that now needs more', async () => {
    const product = { name: 'Meal A', category: 'meal' }
    const { service, tx } = setup({
      onboard: [{ product_id: 'meal-a', quantity: 5, stock_batch: { product, is_damaged: false, expires_at: null } }],
    })
    // The flight already has a transfer: the order was not marked loaded, and a refresh then raised it from 5 to 8.
    tx.stock_transfer.findMany.mockResolvedValue([{ id: 'transfer-0', stock_transfer_line: [] }])
    const result = await service.transferToAircraft(
      { ...INPUT, lines: [{ productId: 'meal-a', quantity: 8 }] },
      new Date('2026-11-23T12:00:00Z'),
    )
    expect(result?.lines.map((line) => line.quantity)).toEqual([3])
  })

  it('marks the order loaded within the aircraft transaction when carryover covers everything', async () => {
    const { service, tx } = setup({
      onboard: [
        {
          product_id: 'meal-a',
          quantity: 5,
          stock_batch: { product: { name: 'Chocolate', category: 'snack' }, is_damaged: false, expires_at: null },
        },
      ],
    })
    await expect(service.transferToAircraft(INPUT, new Date('2026-11-23T12:00:00Z'))).resolves.toBeNull()
    expect(tx.catering_order.updateMany).toHaveBeenCalledWith({
      where: { flight_id: INPUT.flightId, status: 'generated' },
      data: { status: 'loaded', loaded_at: NOW },
    })
    expect(tx.stock_transfer.create).not.toHaveBeenCalled()
  })

  it.each([{ departed: true }, { laterFlight: { flight_number: 'FL402' } }])('blocks loading out of flight order (%j)', async (options) => {
    const { service, tx } = setup(options)
    await expect(service.transferToAircraft(INPUT, new Date('2026-11-23T12:00:00Z'))).rejects.toMatchObject({
      response: { error: { code: 'CATERING_CLOSED' } },
    })
    expect(tx.aircraft_stock.findMany).not.toHaveBeenCalled()
    expect(tx.stock_transfer.create).not.toHaveBeenCalled()
  })

  it('moves and releases nothing on a retry once everything is on the aircraft', async () => {
    const { service, tx, reservations } = setup({
      paidOrders: [paidOrder('order-1', [{ product_id: 'meal-a', quantity: 2 }])],
      alreadyTransferred: [{ product_id: 'meal-a', quantity: 5 }],
    })

    await service.transferToAircraft(INPUT)

    expect(tx.stock_transfer.create).not.toHaveBeenCalled()
    expect(reservations.release).not.toHaveBeenCalled()
  })

  it('waits for the report of an earlier loaded flight on the same aircraft', async () => {
    const { service, tx } = setup({
      openFlight: {
        id: 'flight-0',
        flight_number: 'FL400',
        service_date: new Date('2026-11-23T00:00:00Z'),
        catering_order: { status: 'generated' },
        _count: { stock_transfer: 1 },
      },
    })
    await expect(service.transferToAircraft(INPUT, new Date('2026-11-23T12:00:00Z'))).rejects.toMatchObject({
      response: { error: { code: 'PREVIOUS_FLIGHT_OPEN', details: { flightId: 'flight-0', waitingFor: 'report' } } },
    })
    expect(tx.flight.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          aircraft_id: 'aircraft-1',
          flight_report: { is: null },
          status: { not: 'cancelled' },
          // Loaded with a transfer, loaded from onboard stock alone, or not departed yet.
          OR: [{ stock_transfer: { some: {} } }, { catering_order: { is: { status: 'loaded' } } }, { dep_at: { gt: NOW } }],
        }),
      }),
    )
    expect(tx.stock_transfer.create).not.toHaveBeenCalled()
  })

  it('waits for an earlier flight that has not loaded or departed yet', async () => {
    const { service, tx } = setup({
      openFlight: {
        id: 'flight-0',
        flight_number: 'FL400',
        service_date: new Date('2026-11-23T00:00:00Z'),
        catering_order: { status: 'generated' },
        _count: { stock_transfer: 0 },
      },
    })
    await expect(service.transferToAircraft(INPUT, new Date('2026-11-23T12:00:00Z'))).rejects.toMatchObject({
      response: {
        error: {
          code: 'PREVIOUS_FLIGHT_OPEN',
          message: expect.stringContaining('flies this aircraft first'),
          details: { waitingFor: 'load' },
        },
      },
    })
    expect(tx.stock_transfer.create).not.toHaveBeenCalled()
  })

  it('names the product when the warehouse cannot cover a line', async () => {
    const { service, tx } = setup({
      warehouseStock: { quantity_on_hand: 6, quantity_reserved: 3, product: { name: 'Meal A' } },
    })
    await expect(service.transferToAircraft(INPUT, new Date('2026-11-23T12:00:00Z'))).rejects.toMatchObject({
      response: {
        error: { code: 'STOCK_SHORTFALL', message: 'Only 3 of 5 Meal A can be loaded from the warehouse.', details: { short: 2 } },
      },
    })
    expect(tx.stock_batch.updateMany).not.toHaveBeenCalled()
  })

  it('says a batch expires before arrival when it has not expired yet', async () => {
    const { service } = setup({
      warehouseBatches: [{ id: 'batch-1', quantity_remaining: 50, is_damaged: false, expires_at: new Date('2026-11-23T11:30:00Z') }],
    })
    await expect(service.transferToAircraft(INPUT, new Date('2026-11-23T12:00:00Z'))).rejects.toMatchObject({
      response: { error: { code: 'BATCH_EXPIRED', message: expect.stringContaining('before the flight arrives') } },
    })
  })
})
