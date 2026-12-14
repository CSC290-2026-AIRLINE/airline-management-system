// SalesService: CRUD over product_sale. payment_id is opaque to F12
// (F5 owns payments). Total amount is quantity * unit_price_amount.
// Unit cost is filled in by the flight-report submit using the
// earliest-expiring valid aircraft batch.

import { randomUUID } from 'node:crypto'
import { Injectable } from '@nestjs/common'
import { DbService } from '../../../db/db.service'
import type { Prisma } from '../../../db/generated/prisma/client'
import { ApiErrorException } from '../common/api-error'
import { CateringSettingsService } from '../common/catering-settings.service'
import { StubPaymentsService } from '../common/cross-module-ports'
import { toNumber } from '../common/mapping'

export interface ProductSaleDto {
  id: string
  flightId: string
  productId: string
  productName: string
  quantity: number
  unitPriceAmount: number
  unitCostAmount: number | null
  totalAmount: number
  currency: string
  paymentId: string
  soldAt: string
}

@Injectable()
export class SalesService {
  constructor(
    private readonly db: DbService,
    private readonly payments: StubPaymentsService,
    private readonly cateringSettings: CateringSettingsService,
  ) {}

  async listByFlight(flightId: string): Promise<ProductSaleDto[]> {
    const rows = await this.db.product_sale.findMany({
      where: { flight_id: flightId },
      include: { product: true },
      orderBy: { sold_at: 'asc' },
    })
    return rows.map(this.toDto)
  }

  async create(flightId: string, input: { productId: string; quantity: number; unitPriceAmount: number }): Promise<ProductSaleDto> {
    if (!Number.isInteger(input.quantity) || input.quantity <= 0) {
      throw new ApiErrorException('REPORT_INVALID', 'quantity must be a positive integer.', 400)
    }
    if (!Number.isFinite(input.unitPriceAmount) || input.unitPriceAmount <= 0) {
      throw new ApiErrorException('REPORT_INVALID', 'unitPriceAmount must be more than 0.', 400)
    }
    return this.withOpenReport(flightId, async (tx, aircraftId) => {
      const product = await tx.product.findFirst({ where: { id: input.productId, deleted_at: null } })
      if (!product) throw new ApiErrorException('PRODUCT_NOT_OFFERED', 'Product not found.', 404)
      const onAircraft = await tx.aircraft_stock.count({
        where: { aircraft_id: aircraftId, product_id: input.productId, quantity: { gt: 0 } },
      })
      if (onAircraft === 0) {
        throw new ApiErrorException('PRODUCT_NOT_OFFERED', 'Product is not loaded on the aircraft for this flight.', 409)
      }
      await this.assertOnBoard(tx, flightId, aircraftId, input.productId, input.quantity, product.name)
      const currency = await this.cateringSettings.baseCurrency()
      const total = input.quantity * input.unitPriceAmount
      const payment = await this.payments.collect({
        reference: `sale:${flightId}:${input.productId}:${randomUUID()}`,
        amount: total,
        currency,
        customerId: null,
      })
      // Nothing is stored unless F5 confirms the payment.
      if (payment.status !== 'paid') {
        throw new ApiErrorException('PAYMENT_FAILED', 'The payment was not accepted.', 402)
      }
      const now = new Date()
      const row = await tx.product_sale.create({
        data: {
          flight_id: flightId,
          product_id: input.productId,
          quantity: input.quantity,
          unit_price_amount: input.unitPriceAmount,
          total_amount: total,
          currency,
          payment_id: payment.paymentId,
          sold_at: now,
        },
        include: { product: true },
      })
      return this.toDto(row)
    })
  }

  async update(flightId: string, saleId: string, patch: { quantity?: number; unitPriceAmount?: number }): Promise<ProductSaleDto> {
    return this.withOpenReport(flightId, async (tx, aircraftId) => {
      const existing = await tx.product_sale.findUnique({ where: { id: saleId }, include: { product: true } })
      if (!existing || existing.flight_id !== flightId) throw new ApiErrorException('NOT_FOUND', 'Sale not found.', 404)
      const data: Record<string, number> = {}
      if (patch.quantity !== undefined) {
        if (!Number.isInteger(patch.quantity) || patch.quantity <= 0) {
          throw new ApiErrorException('REPORT_INVALID', 'quantity must be a positive integer.', 400)
        }
        data.quantity = patch.quantity
        if (patch.quantity > existing.quantity) {
          await this.assertOnBoard(tx, flightId, aircraftId, existing.product_id, patch.quantity, existing.product.name, saleId)
        }
      }
      if (patch.unitPriceAmount !== undefined) {
        if (!Number.isFinite(patch.unitPriceAmount) || patch.unitPriceAmount < 0) {
          throw new ApiErrorException('REPORT_INVALID', 'unitPriceAmount must be 0 or more.', 400)
        }
        data.unit_price_amount = patch.unitPriceAmount
      }
      const newQty = data.quantity ?? existing.quantity
      const newPrice = data.unit_price_amount ?? Number(existing.unit_price_amount)
      data.total_amount = newQty * newPrice
      const row = await tx.product_sale.update({ where: { id: saleId }, data, include: { product: true } })
      return this.toDto(row)
    })
  }

  async delete(flightId: string, saleId: string): Promise<void> {
    await this.withOpenReport(flightId, async (tx) => {
      const existing = await tx.product_sale.findUnique({ where: { id: saleId } })
      if (!existing || existing.flight_id !== flightId) throw new ApiErrorException('NOT_FOUND', 'Sale not found.', 404)
      await tx.product_sale.delete({ where: { id: saleId } })
    })
  }

  // Submitting the flight report takes the sold units off the aircraft
  // stock, so a sale changed afterwards would leave that stock wrong and
  // the next flight's carryover too high. The staff page locks them too.
  private async withOpenReport<T>(flightId: string, action: (tx: Prisma.TransactionClient, aircraftId: string) => Promise<T>): Promise<T> {
    return this.db.$transaction(async (tx) => {
      const flight = await tx.flight.findUnique({ where: { id: flightId }, select: { aircraft_id: true } })
      if (!flight) throw new ApiErrorException('NOT_FOUND', 'Flight not found.', 404)
      await tx.$queryRaw`SELECT id FROM aircraft WHERE id = ${flight.aircraft_id}::uuid FOR UPDATE`
      const report = await tx.flight_report.findUnique({ where: { flight_id: flightId }, select: { id: true } })
      if (report) {
        throw new ApiErrorException('REPORT_ALREADY_SUBMITTED', 'The flight report is submitted, so its sales can no longer change.', 409)
      }
      return action(tx, flight.aircraft_id)
    })
  }

  // A flight cannot sell more of a product than is on the aircraft: the
  // report could then never balance (REPORT_MISMATCH), and the next flight
  // would wait for it forever.
  private async assertOnBoard(
    tx: Prisma.TransactionClient,
    flightId: string,
    aircraftId: string,
    productId: string,
    quantity: number,
    productName: string,
    excludeSaleId?: string,
  ): Promise<void> {
    const [stock, sold] = await Promise.all([
      tx.aircraft_stock.aggregate({
        where: { aircraft_id: aircraftId, product_id: productId, quantity: { gt: 0 } },
        _sum: { quantity: true },
      }),
      tx.product_sale.aggregate({
        where: { flight_id: flightId, product_id: productId, ...(excludeSaleId ? { id: { not: excludeSaleId } } : {}) },
        _sum: { quantity: true },
      }),
    ])
    const left = (stock._sum.quantity ?? 0) - (sold._sum.quantity ?? 0)
    if (quantity > left) {
      throw new ApiErrorException(
        'STOCK_SHORTFALL',
        `Only ${Math.max(0, left)} ${productName} left on board to sell on this flight.`,
        409,
        { product: productId, short: quantity - Math.max(0, left) },
      )
    }
  }

  // Fills unit_cost_amount on every product_sale row for a flight,
  // using the earliest-expiring valid batch on the aircraft. Called
  // from flight-report.submit.
  async fillUnitCosts(flightId: string, aircraftId: string, db: Prisma.TransactionClient = this.db): Promise<void> {
    const sales = await db.product_sale.findMany({ where: { flight_id: flightId } })
    for (const sale of sales) {
      const batch = await db.aircraft_stock.findFirst({
        where: { aircraft_id: aircraftId, product_id: sale.product_id, quantity: { gt: 0 } },
        include: { stock_batch: true },
        orderBy: [{ stock_batch: { expires_at: 'asc' } }],
      })
      let cost: number | null = null
      if (batch && !batch.stock_batch.is_damaged) {
        cost = Number(batch.stock_batch.unit_cost_amount)
      }
      if (cost == null) {
        const product = await db.product.findUnique({ where: { id: sale.product_id } })
        if (product?.purchase_cost_amount != null) cost = Number(product.purchase_cost_amount)
      }
      await db.product_sale.update({ where: { id: sale.id }, data: { unit_cost_amount: cost } })
    }
  }

  private toDto = (row: {
    id: string
    flight_id: string
    product_id: string
    product: { name: string }
    quantity: number
    unit_price_amount: { toNumber: () => number } | number | string
    unit_cost_amount: { toNumber: () => number } | number | string | null
    total_amount: { toNumber: () => number } | number | string
    currency: string
    payment_id: string
    sold_at: Date
  }): ProductSaleDto => ({
    id: row.id,
    flightId: row.flight_id,
    productId: row.product_id,
    productName: row.product.name,
    quantity: row.quantity,
    unitPriceAmount: toNumber(row.unit_price_amount),
    unitCostAmount: row.unit_cost_amount == null ? null : toNumber(row.unit_cost_amount),
    totalAmount: toNumber(row.total_amount),
    currency: row.currency,
    paymentId: row.payment_id,
    soldAt: row.sold_at.toISOString(),
  })
}
