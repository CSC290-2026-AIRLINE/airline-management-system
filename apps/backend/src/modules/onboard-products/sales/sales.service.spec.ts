// SalesService test: a sale cannot be recorded for more than is on the
// aircraft (the report could then never balance), and sales are locked
// once the flight report is submitted (the report already took the sold
// units off the aircraft stock).

import type { DbService } from '../../../db/db.service'
import type { CateringSettingsService } from '../common/catering-settings.service'
import type { StubPaymentsService } from '../common/cross-module-ports'
import { SalesService } from './sales.service'

jest.mock('../../../db/db.service', () => ({ DbService: class {} }))

function setup(opts: { onBoard?: number; sold?: number; reported?: boolean } = {}) {
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([]),
    flight: { findUnique: jest.fn().mockResolvedValue({ id: 'flight-1', aircraft_id: 'aircraft-1' }) },
    flight_report: { findUnique: jest.fn().mockResolvedValue(opts.reported ? { id: 'report-1' } : null) },
    product: { findFirst: jest.fn().mockResolvedValue({ id: 'snack-a', name: 'Chips' }) },
    aircraft_stock: {
      count: jest.fn().mockResolvedValue(1),
      aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: opts.onBoard ?? 10 } }),
    },
    product_sale: {
      aggregate: jest.fn().mockResolvedValue({ _sum: { quantity: opts.sold ?? 0 } }),
      findUnique: jest.fn().mockResolvedValue({
        id: 'sale-1',
        flight_id: 'flight-1',
        product_id: 'snack-a',
        quantity: 2,
        unit_price_amount: 50,
        product: { name: 'Chips' },
      }),
      create: jest.fn().mockResolvedValue({
        id: 'sale-2',
        flight_id: 'flight-1',
        product_id: 'snack-a',
        product: { name: 'Chips' },
        quantity: 1,
        unit_price_amount: 50,
        unit_cost_amount: null,
        total_amount: 50,
        currency: 'THB',
        payment_id: 'pay-1',
        sold_at: new Date(),
      }),
      update: jest.fn(),
      delete: jest.fn(),
    },
  }
  const db = { $transaction: jest.fn((run: (client: typeof tx) => unknown) => run(tx)) }
  const payments = { collect: jest.fn().mockResolvedValue({ status: 'paid', paymentId: 'pay-1' }) }
  const service = new SalesService(
    db as unknown as DbService,
    payments as unknown as StubPaymentsService,
    { baseCurrency: jest.fn().mockResolvedValue('THB') } as unknown as CateringSettingsService,
  )
  return { service, db: tx, payments }
}

describe('SalesService on-board limits', () => {
  it('refuses a sale for more than is left on board, before taking payment', async () => {
    const { service, payments } = setup({ onBoard: 10, sold: 8 })
    await expect(service.create('flight-1', { productId: 'snack-a', quantity: 3, unitPriceAmount: 50 })).rejects.toMatchObject({
      response: { error: { code: 'STOCK_SHORTFALL', message: 'Only 2 Chips left on board to sell on this flight.' } },
    })
    expect(payments.collect).not.toHaveBeenCalled()
  })

  it('records a sale that fits what is on board', async () => {
    const { service, db } = setup({ onBoard: 10, sold: 8 })
    await service.create('flight-1', { productId: 'snack-a', quantity: 2, unitPriceAmount: 50 })
    expect(db.product_sale.create).toHaveBeenCalled()
  })

  it('checks a raised quantity against the other sales only', async () => {
    const { service, db } = setup({ onBoard: 10, sold: 7 })
    await expect(service.update('flight-1', 'sale-1', { quantity: 4 })).rejects.toMatchObject({
      response: { error: { code: 'STOCK_SHORTFALL' } },
    })
    expect(db.product_sale.aggregate).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { not: 'sale-1' } }) }),
    )
    expect(db.product_sale.update).not.toHaveBeenCalled()
  })
})

describe('SalesService after the flight report', () => {
  it('reads report status and stock only after taking the aircraft lock', async () => {
    const { service, db } = setup()
    const steps: string[] = []
    db.$queryRaw.mockImplementation(async () => {
      await Promise.resolve()
      steps.push('lock')
    })
    db.flight_report.findUnique.mockImplementation(() => {
      steps.push('report')
      return Promise.resolve(null)
    })
    db.product_sale.create.mockImplementationOnce(() => {
      steps.push('sale')
      return Promise.resolve({
        product: { name: 'Chips' },
        sold_at: new Date(),
        unit_price_amount: 50,
        total_amount: 50,
      })
    })
    await service.create('flight-1', { productId: 'snack-a', quantity: 1, unitPriceAmount: 50 })
    expect(steps).toEqual(['lock', 'report', 'sale'])
  })

  it('refuses new, changed and deleted sales once the report is submitted', async () => {
    const { service, db, payments } = setup({ reported: true })
    const locked = { response: { error: { code: 'REPORT_ALREADY_SUBMITTED' } } }
    await expect(service.create('flight-1', { productId: 'snack-a', quantity: 1, unitPriceAmount: 50 })).rejects.toMatchObject(locked)
    await expect(service.update('flight-1', 'sale-1', { quantity: 1 })).rejects.toMatchObject(locked)
    await expect(service.delete('flight-1', 'sale-1')).rejects.toMatchObject(locked)
    expect(payments.collect).not.toHaveBeenCalled()
    expect(db.product_sale.update).not.toHaveBeenCalled()
    expect(db.product_sale.delete).not.toHaveBeenCalled()
  })
})
