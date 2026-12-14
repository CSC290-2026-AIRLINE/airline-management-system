// StockTransfersService: FEFO pull from the warehouse into the
// aircraft.
//
// Rules from the doc:
//   - the batch with the earliest expiry goes first;
//   - an expired or damaged batch is never transferred (BATCH_EXPIRED);
//   - a line the warehouse cannot cover is a STOCK_SHORTFALL;
//   - a batch that expires before the flight arrives is not loaded
//     either (BATCH_EXPIRED);
//   - the catering order loads only what usable aircraft stock does not
//     already cover, so a retry moves nothing and returns the transfers
//     that already exist;
//   - it waits for an earlier flight on the same aircraft that is loaded
//     without a flight report, or has not departed yet
//     (PREVIOUS_FLIGHT_OPEN): that flight's stock would count toward
//     this one.

import { Injectable } from '@nestjs/common'
import type { Prisma } from '../../../db/generated/prisma/client'
import { DbService } from '../../../db/db.service'
import { ApiErrorException } from '../common/api-error'
import { AuditService } from '../common/audit.service'
import { aircraftCarryover, blockingEarlierFlight, blockingFlightMessage } from '../common/aircraft-carryover'
import { SystemClock } from '../common/clock'
import { ReservationsService } from '../common/reservations.service'

export interface StockTransferLineInput {
  productId: string
  quantity: number
}

export interface StockTransferDto {
  id: string
  flightId: string
  aircraftId: string
  warehouseId: string
  transferredAt: string
  staffId: string
  lines: Array<{ id: string; productId: string; stockBatchId: string; quantity: number }>
}

export interface TransferToAircraftInput {
  flightId: string
  aircraftId: string
  warehouseId: string
  lines: StockTransferLineInput[]
  staffId: string
  occurredAt: Date
}

@Injectable()
export class StockTransfersService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly clock: SystemClock,
    private readonly reservations: ReservationsService,
  ) {}

  // The catering order's lines, moved to the aircraft. This is the
  // POST /staff/flights/:flightId/stock-transfers step; marking the
  // order loaded is a separate step.
  async transferCateringOrder(flightId: string, staffId: string): Promise<StockTransferDto[]> {
    const order = await this.db.catering_order.findUnique({
      where: { flight_id: flightId },
      include: { catering_order_line: true, flight: true },
    })
    if (!order) {
      throw new ApiErrorException('NOT_FOUND', 'Catering order not found. The job generates it at the cutoff.', 404)
    }
    if (order.status === 'loaded' || order.status === 'closed') {
      // Already transferred: the retry has nothing to do.
      return this.listByFlight(flightId)
    }
    if (order.status !== 'generated') throw new ApiErrorException('CATERING_CLOSED', 'Catering order is unavailable for loading.', 409)
    const grouped = new Map<string, number>()
    for (const line of order.catering_order_line) {
      grouped.set(line.product_id, (grouped.get(line.product_id) ?? 0) + line.quantity_required)
    }
    const transfer = await this.transferToAircraft(
      {
        flightId,
        aircraftId: order.flight.aircraft_id,
        warehouseId: order.warehouse_id,
        lines: [...grouped.entries()].map(([productId, quantity]) => ({ productId, quantity })),
        staffId,
        occurredAt: this.clock.now(),
      },
      order.flight.scheduled_arr_at,
    )
    if (!transfer) return this.listByFlight(flightId)
    return [transfer, ...(await this.listByFlight(flightId)).filter((t) => t.id !== transfer.id)]
  }

  // The main path: it takes a list of (product, quantity) pairs,
  // FEFO-picks the batches, and writes the transfer + aircraft_stock +
  // stock_movements atomically.
  async transferToAircraft(input: TransferToAircraftInput): Promise<StockTransferDto>
  async transferToAircraft(input: TransferToAircraftInput, usableThrough: Date): Promise<StockTransferDto | null>
  async transferToAircraft(input: TransferToAircraftInput, usableThrough?: Date): Promise<StockTransferDto | null> {
    return this.db.$transaction(async (tx) => {
      if (usableThrough) {
        await tx.$queryRaw`SELECT id FROM aircraft WHERE id = ${input.aircraftId}::uuid FOR UPDATE`
        const flight = await tx.flight.findUniqueOrThrow({
          where: { id: input.flightId },
          select: { id: true, aircraft_id: true, scheduled_dep_at: true, dep_at: true, status: true },
        })
        const order = await tx.catering_order.findUnique({ where: { flight_id: input.flightId }, select: { status: true } })
        if (order?.status === 'loaded' || order?.status === 'closed') return null
        if (order?.status !== 'generated') {
          throw new ApiErrorException('CATERING_CLOSED', 'Catering order is unavailable for loading.', 409)
        }
        const existing = await this.listByFlight(input.flightId, tx)
        if (existing.length > 0) return existing[0]
        if (
          flight.aircraft_id !== input.aircraftId ||
          flight.dep_at <= input.occurredAt ||
          ['cancelled', 'departed', 'holding', 'diverted', 'arrived', 'closed'].includes(flight.status)
        ) {
          throw new ApiErrorException('CATERING_CLOSED', 'This flight is no longer available for loading.', 409)
        }
        const blocking = await blockingEarlierFlight(tx, flight, input.occurredAt)
        if (blocking) {
          throw new ApiErrorException('PREVIOUS_FLIGHT_OPEN', blockingFlightMessage(blocking), 409, {
            flightId: blocking.flightId,
            waitingFor: blocking.waitingFor,
          })
        }
        const later = await tx.flight.findFirst({
          where: {
            aircraft_id: input.aircraftId,
            scheduled_dep_at: { gt: flight.scheduled_dep_at },
            OR: [{ stock_transfer: { some: {} } }, { catering_order: { is: { status: { in: ['loaded', 'closed'] } } } }],
          },
          select: { flight_number: true },
        })
        if (later) {
          throw new ApiErrorException('CATERING_CLOSED', `Flight ${later.flight_number} has already loaded this aircraft.`, 409)
        }
      }
      const through = usableThrough && usableThrough > input.occurredAt ? usableThrough : input.occurredAt
      const already = usableThrough
        ? (await aircraftCarryover(tx, input.aircraftId, through, input.occurredAt)).usable
        : await this.transferredQuantities(input.flightId)
      const pending = input.lines
        .map((line) => ({ productId: line.productId, quantity: Math.max(0, line.quantity - (already.get(line.productId) ?? 0)) }))
        .filter((line) => line.quantity > 0)

      // Everything the caller asked for is already on the aircraft:
      // the retry has nothing to move.
      if (pending.length === 0) {
        if (usableThrough) {
          await this.releasePaidReservations(tx, input)
          const loaded = await tx.catering_order.updateMany({
            where: { flight_id: input.flightId, status: 'generated' },
            data: { status: 'loaded', loaded_at: input.occurredAt },
          })
          if (loaded.count === 0) {
            throw new ApiErrorException('CATERING_CLOSED', 'Catering order is unavailable for loading.', 409)
          }
          return null
        }
        const existing = await this.listByFlight(input.flightId)
        if (existing.length > 0) return existing[0]
        throw new ApiErrorException('STOCK_SHORTFALL', 'There is nothing left to transfer for this flight.', 409)
      }

      await this.releasePaidReservations(tx, input)
      const transfer = await tx.stock_transfer.create({
        data: {
          flight_id: input.flightId,
          aircraft_id: input.aircraftId,
          warehouse_id: input.warehouseId,
          transferred_at: input.occurredAt,
          staff_id: input.staffId,
        },
      })
      const lineDtos: StockTransferDto['lines'] = []
      for (const line of pending) {
        if (!Number.isInteger(line.quantity) || line.quantity <= 0) {
          throw new ApiErrorException('LINE_INVALID', 'quantity must be a positive integer.', 400)
        }
        const batches = await tx.stock_batch.findMany({
          where: { warehouse_id: input.warehouseId, product_id: line.productId, quantity_remaining: { gt: 0 } },
          orderBy: [{ expires_at: 'asc' }, { received_at: 'asc' }],
        })
        const usable = batches.filter((b) => !b.is_damaged && (b.expires_at == null || b.expires_at > through))
        if (usable.length === 0 && batches.length > 0) {
          const blocked = batches[0]
          const expiry = blocked.expires_at?.toISOString()
          throw new ApiErrorException(
            'BATCH_EXPIRED',
            blocked.is_damaged
              ? `The only batch of product ${line.productId} is damaged.`
              : blocked.expires_at && blocked.expires_at > input.occurredAt
                ? `The only batch of product ${line.productId} expires on ${expiry}, before the flight arrives.`
                : `The only batch of product ${line.productId} expired on ${expiry}.`,
            409,
            {
              product: line.productId,
              batchId: blocked.id,
              reason: blocked.is_damaged ? 'damage' : 'expired',
            },
          )
        }
        if (usableThrough) {
          // What this flight can take: on hand minus what other orders still hold
          // (this flight's paid orders were released above), from batches that
          // stay valid. Checked up front so a real shortfall names the product.
          const stock = await tx.warehouse_stock.findUnique({
            where: { warehouse_id_product_id: { warehouse_id: input.warehouseId, product_id: line.productId } },
            select: { quantity_on_hand: true, quantity_reserved: true, product: { select: { name: true } } },
          })
          const free = Math.max(0, (stock?.quantity_on_hand ?? 0) - (stock?.quantity_reserved ?? 0))
          const available = Math.min(
            free,
            usable.reduce((sum, batch) => sum + batch.quantity_remaining, 0),
          )
          if (available < line.quantity) {
            throw new ApiErrorException(
              'STOCK_SHORTFALL',
              `Only ${available} of ${line.quantity} ${stock?.product.name ?? `product ${line.productId}`} can be loaded from the warehouse.`,
              409,
              { product: line.productId, short: line.quantity - available },
            )
          }
        }
        let remaining = line.quantity
        for (const batch of usable) {
          if (remaining <= 0) break
          const take = Math.min(batch.quantity_remaining, remaining)
          if (usableThrough) {
            const warehouse = await tx.$executeRaw`
              UPDATE warehouse_stock SET quantity_on_hand = quantity_on_hand - ${take}, updated_at = now()
              WHERE warehouse_id = ${input.warehouseId}::uuid AND product_id = ${line.productId}::uuid
                AND quantity_on_hand - quantity_reserved >= ${take}
            `
            const batchUpdate = await tx.stock_batch.updateMany({
              where: { id: batch.id, quantity_remaining: { gte: take } },
              data: { quantity_remaining: { decrement: take } },
            })
            if (!warehouse || !batchUpdate.count) {
              throw new ApiErrorException('STOCK_SHORTFALL', 'Warehouse stock changed. Reload the catering plan before retrying.', 409)
            }
          } else {
            await tx.stock_batch.update({
              where: { id: batch.id },
              data: { quantity_remaining: batch.quantity_remaining - take },
            })
            await tx.warehouse_stock.update({
              where: { warehouse_id_product_id: { warehouse_id: input.warehouseId, product_id: line.productId } },
              data: { quantity_on_hand: { decrement: take } },
            })
          }
          // Upsert aircraft_stock (aircraft, batch) -> +take.
          await tx.aircraft_stock.upsert({
            where: { aircraft_id_stock_batch_id: { aircraft_id: input.aircraftId, stock_batch_id: batch.id } },
            create: { aircraft_id: input.aircraftId, product_id: line.productId, stock_batch_id: batch.id, quantity: take },
            update: { quantity: { increment: take } },
          })
          const stl = await tx.stock_transfer_line.create({
            data: { stock_transfer_id: transfer.id, stock_batch_id: batch.id, product_id: line.productId, quantity: take },
          })
          lineDtos.push({ id: stl.id, productId: line.productId, stockBatchId: batch.id, quantity: take })
          // Two stock_movement rows: one outbound at the warehouse, one
          // inbound on the aircraft. Same transfer_id, same product+batch.
          await tx.stock_movement.create({
            data: {
              product_id: line.productId,
              warehouse_id: input.warehouseId,
              stock_batch_id: batch.id,
              stock_transfer_id: transfer.id,
              flight_id: input.flightId,
              type: 'transfer',
              quantity: -take,
              reason: null,
              note: 'transfer to aircraft',
              created_by_staff_id: input.staffId,
              occurred_at: input.occurredAt,
            },
          })
          await tx.stock_movement.create({
            data: {
              product_id: line.productId,
              aircraft_id: input.aircraftId,
              stock_batch_id: batch.id,
              stock_transfer_id: transfer.id,
              flight_id: input.flightId,
              type: 'transfer',
              quantity: take,
              reason: null,
              note: 'transfer to aircraft',
              created_by_staff_id: input.staffId,
              occurred_at: input.occurredAt,
            },
          })
          remaining -= take
        }
        if (remaining > 0) {
          throw new ApiErrorException(
            'STOCK_SHORTFALL',
            `Only ${line.quantity - remaining} of ${line.quantity} available for product ${line.productId}.`,
            409,
            { product: line.productId, short: remaining },
          )
        }
      }
      await this.audit.record(
        {
          actorType: 'staff',
          actorId: input.staffId,
          actorRole: 'catering',
          sourceFeature: 'onboard-products',
          action: 'stock_transfer.to_aircraft',
          entityType: 'stock_transfer',
          entityId: transfer.id,
          summary: `Transferred ${lineDtos.length} line(s) to aircraft ${input.aircraftId} for flight ${input.flightId}.`,
        },
        tx,
      )
      return {
        id: transfer.id,
        flightId: transfer.flight_id,
        aircraftId: transfer.aircraft_id,
        warehouseId: transfer.warehouse_id,
        transferredAt: transfer.transferred_at.toISOString(),
        staffId: transfer.staff_id,
        lines: lineDtos,
      }
    })
  }

  async listByFlight(flightId: string, db: Prisma.TransactionClient = this.db): Promise<StockTransferDto[]> {
    const rows = await db.stock_transfer.findMany({
      where: { flight_id: flightId },
      include: { stock_transfer_line: true },
      orderBy: { transferred_at: 'desc' },
    })
    return rows.map((r) => ({
      id: r.id,
      flightId: r.flight_id,
      aircraftId: r.aircraft_id,
      warehouseId: r.warehouse_id,
      transferredAt: r.transferred_at.toISOString(),
      staffId: r.staff_id,
      lines: r.stock_transfer_line.map((l) => ({
        id: l.id,
        productId: l.product_id,
        stockBatchId: l.stock_batch_id,
        quantity: l.quantity,
      })),
    }))
  }

  // The paid orders' stock is now on the aircraft, so their warehouse
  // reservation is given back. Without this, quantity_reserved keeps the
  // units after quantity_on_hand has dropped, and available stock goes
  // negative. release() is idempotent per (order, product), so a later
  // cancel or refund of the same order cannot release twice. The pairs
  // already released are skipped up front: release() detects a repeat
  // through a unique violation, and inside this transaction that error
  // would abort the whole transfer.
  private async releasePaidReservations(tx: Prisma.TransactionClient, input: TransferToAircraftInput): Promise<void> {
    const products = new Set(input.lines.map((l) => l.productId))
    const orders = await tx.product_order.findMany({
      where: { flight_id: input.flightId, status: 'confirmed' },
      include: { product_order_line: { where: { deleted_at: null } } },
    })
    if (orders.length === 0) return
    const released = await tx.stock_movement.findMany({
      where: { type: 'release', product_order_id: { in: orders.map((o) => o.id) } },
      select: { product_order_id: true, product_id: true },
    })
    const done = new Set(released.map((r) => `${r.product_order_id}|${r.product_id}`))
    for (const order of orders) {
      const byProduct = new Map<string, number>()
      for (const line of order.product_order_line) {
        if (!products.has(line.product_id) || done.has(`${order.id}|${line.product_id}`)) continue
        byProduct.set(line.product_id, (byProduct.get(line.product_id) ?? 0) + line.quantity)
      }
      for (const [productId, quantity] of byProduct) {
        await this.reservations.release(tx, {
          warehouseId: input.warehouseId,
          productId,
          quantity,
          orderId: order.id,
          flightId: input.flightId,
          occurredAt: input.occurredAt,
        })
      }
    }
  }

  // How much of every product already went to the aircraft for this
  // flight. It is what makes a retried transfer a no-op.
  private async transferredQuantities(flightId: string): Promise<Map<string, number>> {
    const lines = await this.db.stock_transfer_line.findMany({
      where: { stock_transfer: { flight_id: flightId } },
      select: { product_id: true, quantity: true },
    })
    const out = new Map<string, number>()
    for (const line of lines) {
      out.set(line.product_id, (out.get(line.product_id) ?? 0) + line.quantity)
    }
    return out
  }
}
