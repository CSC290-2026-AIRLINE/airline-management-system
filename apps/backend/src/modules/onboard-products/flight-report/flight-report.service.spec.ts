import type { DbService } from '../../../db/db.service'
import type { CateringOrdersService } from '../catering-orders/catering-orders.service'
import type { AuditService } from '../common/audit.service'
import type { SalesService } from '../sales/sales.service'
import { FlightReportService } from './flight-report.service'

jest.mock('../../../db/db.service', () => ({ DbService: class {} }))

it('writes the remaining usable quantity back to the aircraft when a report is submitted', async () => {
  const now = new Date('2026-12-13T12:00:00Z')
  const flight = { id: 'flight', aircraft_id: 'aircraft', flight_number: 'FL405', route: { origin: 'BKK', destination: 'NRT' } }
  const tx = {
    $queryRaw: jest.fn(),
    aircraft_stock: {
      findMany: jest.fn().mockResolvedValue([
        {
          id: 'stock',
          product_id: 'snack',
          quantity: 60,
          aircraft_id: 'aircraft',
          stock_batch_id: 'batch',
          stock_batch: { is_damaged: false, expires_at: null, product: { id: 'snack', name: 'Chocolate', category: 'snack' } },
        },
      ]),
      update: jest.fn(),
    },
    product_sale: { findMany: jest.fn().mockResolvedValue([{ product_id: 'snack', quantity: 5 }]) },
    flight_report: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'report' }) },
    flight_report_line: { create: jest.fn() },
    stock_movement: { create: jest.fn() },
  }
  const db = {
    $transaction: (work: (tx: unknown) => Promise<unknown>) => work(tx),
    flight_report: { findUnique: jest.fn().mockResolvedValue(null) },
    flight: { findUnique: jest.fn().mockResolvedValue(flight) },
  }
  const service = new FlightReportService(
    db as unknown as DbService,
    { record: jest.fn() } as unknown as AuditService,
    { now: () => now },
    { fillUnitCosts: jest.fn() } as unknown as SalesService,
    { close: jest.fn() } as unknown as CateringOrdersService,
  )

  await service.submit(flight.id, { lines: [{ productId: 'snack', served: 0, wasted: 3, damaged: 2 }] }, 'staff')
  expect(tx.aircraft_stock.update).toHaveBeenCalledWith({ where: { id: 'stock' }, data: { quantity: 50 } })
  expect(tx.flight_report_line.create).toHaveBeenCalledWith({ data: expect.objectContaining({ sold: 5, remaining: 50 }) })
  expect(tx.stock_movement.create.mock.calls.map(([arg]) => arg.data.quantity)).toEqual([-5, -2, -3])
})

it('answers 409 when another submit for the flight commits while this one waits for the aircraft lock', async () => {
  const flight = { id: 'flight', aircraft_id: 'aircraft', flight_number: 'FL405', route: { origin: 'BKK', destination: 'NRT' } }
  const tx = {
    $queryRaw: jest.fn(),
    aircraft_stock: { findMany: jest.fn(), update: jest.fn() },
    flight_report: { findUnique: jest.fn().mockResolvedValue({ id: 'report' }), create: jest.fn() },
  }
  const db = {
    $transaction: (work: (tx: unknown) => Promise<unknown>) => work(tx),
    flight_report: { findUnique: jest.fn().mockResolvedValue(null) },
    flight: { findUnique: jest.fn().mockResolvedValue(flight) },
  }
  const service = new FlightReportService(
    db as unknown as DbService,
    { record: jest.fn() } as unknown as AuditService,
    { now: () => new Date('2026-12-13T12:00:00Z') },
    { fillUnitCosts: jest.fn() } as unknown as SalesService,
    { close: jest.fn() } as unknown as CateringOrdersService,
  )

  await expect(service.submit(flight.id, { lines: [] }, 'staff')).rejects.toMatchObject({
    response: { error: { code: 'REPORT_ALREADY_SUBMITTED' } },
  })
  expect(tx.flight_report.create).not.toHaveBeenCalled()
  expect(tx.aircraft_stock.update).not.toHaveBeenCalled()
})
