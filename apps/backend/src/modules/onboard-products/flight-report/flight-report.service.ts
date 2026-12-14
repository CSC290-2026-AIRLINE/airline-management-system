// FlightReportService: per-flight report. The "initial" column is
// derived from the flight's aircraft stock at submit time. The
// validation enforces remaining >= 0 for every line. After validation
// we apply the completion rules (meals -> discard all, snacks/bevs/
// duty-free only discard damaged or expired) and close the catering
// order. product_sale.unit_cost_amount is filled from the earliest
// valid aircraft batch for each sold product.

import { Injectable } from '@nestjs/common'
import { DbService } from '../../../db/db.service'
import { ApiErrorException } from '../common/api-error'
import { AuditService } from '../common/audit.service'
import { SystemClock } from '../common/clock'
import { SalesService } from '../sales/sales.service'
import { CateringOrdersService } from '../catering-orders/catering-orders.service'

// Notes on the aircraft stock movements written at submit. The report view
// finds the closeout discards by this note, so the writer and the reader
// share it.
export const CLOSEOUT_DISCARD_NOTE = 'discarded at flight closeout'
// Units served or sold on board. The ledger has no consumption type, and an
// adjust needs one of the four reasons, so these are adjust +
// count_correction on an aircraft. A report on stock corrections should
// leave out the rows with this note.
export const FLIGHT_CONSUMPTION_NOTE = 'served or sold on flight'

export interface FlightReportLineDto {
  id: string
  productId: string
  productName: string
  initialQuantity: number
  served: number
  sold: number
  wasted: number
  damaged: number
  remaining: number
  carriedOver?: number
}

export interface FlightReportDto {
  id: string
  flightId: string
  flightNumber: string
  route: string
  status: 'submitted' | 'void'
  submittedAt: string | null
  lines: FlightReportLineDto[]
}

export interface SubmitFlightReportLineInput {
  productId: string
  served: number
  wasted: number
  damaged: number
}

export interface SubmitFlightReportInput {
  lines: SubmitFlightReportLineInput[]
}

@Injectable()
export class FlightReportService {
  constructor(
    private readonly db: DbService,
    private readonly audit: AuditService,
    private readonly clock: SystemClock,
    private readonly sales: SalesService,
    private readonly cateringOrders: CateringOrdersService,
  ) {}

  async getByFlight(flightId: string): Promise<FlightReportDto | null> {
    const row = await this.db.flight_report.findUnique({
      where: { flight_id: flightId },
      include: {
        flight: { include: { route: true } },
        flight_report_line: { include: { product: true } },
      },
    })
    if (!row) return null
    const discards = await this.db.stock_movement.groupBy({
      by: ['product_id'],
      where: { flight_id: flightId, aircraft_id: { not: null }, type: 'discard', note: CLOSEOUT_DISCARD_NOTE },
      _sum: { quantity: true },
    })
    const discardedByProduct = new Map(discards.map((entry) => [entry.product_id, -(entry._sum.quantity ?? 0)]))
    return {
      id: row.id,
      flightId: row.flight_id,
      flightNumber: row.flight.flight_number,
      route: `${row.flight.route.origin} → ${row.flight.route.destination}`,
      status: row.status as 'submitted' | 'void',
      submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
      lines: row.flight_report_line.map((l) => ({
        id: l.id,
        productId: l.product_id,
        productName: l.product.name,
        initialQuantity: l.initial_quantity,
        served: l.served,
        sold: l.sold,
        wasted: l.wasted,
        damaged: l.damaged,
        remaining: l.remaining,
        carriedOver: l.product.category === 'meal' ? 0 : Math.max(0, l.remaining - (discardedByProduct.get(l.product_id) ?? 0)),
      })),
    }
  }

  // List reportable flights (status in {loaded, closed}, or has a
  // catering order that is loaded / closed). The picker in the
  // staff-web uses this to populate the chips.
  async listReportableFlights(): Promise<
    Array<{
      id: string
      flightNumber: string
      routeId: string
      departureAirport: string
      arrivalAirport: string
      scheduledDeparture: string
      aircraftId: string
      reportSubmitted: boolean
    }>
  > {
    const flights = await this.db.flight.findMany({
      where: { catering_order: { status: { in: ['loaded', 'closed'] } } },
      include: { route: true, flight_report: true, catering_order: true },
      orderBy: { scheduled_dep_at: 'asc' },
    })
    return flights.map((f) => ({
      id: f.id,
      flightNumber: f.flight_number,
      routeId: f.route_id,
      departureAirport: f.route.origin,
      arrivalAirport: f.route.destination,
      scheduledDeparture: f.scheduled_dep_at.toISOString(),
      aircraftId: f.aircraft_id,
      reportSubmitted: f.flight_report != null,
    }))
  }

  async submit(flightId: string, input: SubmitFlightReportInput, staffId: string): Promise<FlightReportDto> {
    const existing = await this.db.flight_report.findUnique({ where: { flight_id: flightId } })
    if (existing) throw new ApiErrorException('REPORT_ALREADY_SUBMITTED', 'This flight already has a submitted report.', 409)
    const flight = await this.db.flight.findUnique({
      where: { id: flightId },
      include: { route: { include: { airport_route_originToairport: true, airport_route_destinationToairport: true } } },
    })
    if (!flight) throw new ApiErrorException('NOT_FOUND', 'Flight not found.', 404)
    const now = this.clock.now()
    return this.db
      .$transaction(async (tx) => {
        await tx.$queryRaw`SELECT id FROM aircraft WHERE id = ${flight.aircraft_id}::uuid FOR UPDATE`
        // A concurrent submit for this flight may have committed while this one waited for the lock.
        if (await tx.flight_report.findUnique({ where: { flight_id: flightId }, select: { id: true } })) {
          throw new ApiErrorException('REPORT_ALREADY_SUBMITTED', 'This flight already has a submitted report.', 409)
        }
        const aircraft_stock = await tx.aircraft_stock.findMany({
          orderBy: [{ stock_batch: { expires_at: 'asc' } }, { id: 'asc' }],
          where: { aircraft_id: flight.aircraft_id, quantity: { gt: 0 } },
          include: { stock_batch: { include: { product: true } } },
        })
        // Group aircraft stock by product; initial = sum of quantities.
        const initialByProduct = new Map<string, { quantity: number; product: { id: string; name: string; category: string } }>()
        for (const row of aircraft_stock) {
          const prev = initialByProduct.get(row.product_id)
          if (prev) prev.quantity += row.quantity
          else
            initialByProduct.set(row.product_id, {
              quantity: row.quantity,
              product: { id: row.product_id, name: row.stock_batch.product.name, category: row.stock_batch.product.category },
            })
        }
        // Compute sold totals from product_sale.
        const sales = await tx.product_sale.findMany({ where: { flight_id: flightId } })
        const soldByProduct = new Map<string, number>()
        for (const s of sales) soldByProduct.set(s.product_id, (soldByProduct.get(s.product_id) ?? 0) + s.quantity)
        const reported = new Set(input.lines.map((line) => line.productId))
        if (
          reported.size !== input.lines.length ||
          [...initialByProduct.keys()].some((id) => !reported.has(id)) ||
          [...soldByProduct.keys()].some((id) => !reported.has(id))
        ) {
          throw new ApiErrorException('REPORT_INVALID', 'Report each onboard or sold product exactly once.', 400)
        }
        // Validate every input line.
        for (const line of input.lines) {
          if (!Number.isInteger(line.served) || line.served < 0) {
            throw new ApiErrorException('REPORT_INVALID', 'served must be a non-negative integer.', 400)
          }
          if (!Number.isInteger(line.wasted) || line.wasted < 0) {
            throw new ApiErrorException('REPORT_INVALID', 'wasted must be a non-negative integer.', 400)
          }
          if (!Number.isInteger(line.damaged) || line.damaged < 0) {
            throw new ApiErrorException('REPORT_INVALID', 'damaged must be a non-negative integer.', 400)
          }
          const initial = initialByProduct.get(line.productId)?.quantity ?? 0
          const sold = soldByProduct.get(line.productId) ?? 0
          const remaining = initial - line.served - sold - line.wasted - line.damaged
          if (remaining < 0) {
            throw new ApiErrorException(
              'REPORT_MISMATCH',
              `${initialByProduct.get(line.productId)?.product.name ?? line.productId}: remaining would be ${remaining} (served + sold + wasted + damaged exceeds initial).`,
              409,
            )
          }
        }

        await this.sales.fillUnitCosts(flightId, flight.aircraft_id, tx)
        const report = await tx.flight_report.create({
          data: {
            flight_id: flightId,
            status: 'submitted',
            submitted_by_staff_id: staffId,
            submitted_at: now,
          },
        })
        for (const line of input.lines) {
          const initial = initialByProduct.get(line.productId)?.quantity ?? 0
          const sold = soldByProduct.get(line.productId) ?? 0
          const remaining = initial - line.served - sold - line.wasted - line.damaged
          const product = initialByProduct.get(line.productId)?.product
          await tx.flight_report_line.create({
            data: {
              flight_report_id: report.id,
              product_id: line.productId,
              initial_quantity: initial,
              served: line.served,
              sold,
              wasted: line.wasted,
              damaged: line.damaged,
              remaining,
            },
          })
          const stockRows = aircraft_stock.filter((row) => row.product_id === line.productId)
          let consumed = line.served + sold
          let damaged = line.damaged
          let wasted = line.wasted
          for (const row of stockRows) {
            const used = Math.min(consumed, row.quantity)
            consumed -= used
            const broken = Math.min(damaged, row.quantity - used)
            damaged -= broken
            const thrownAway = Math.min(wasted, row.quantity - used - broken)
            wasted -= thrownAway
            const leftover = row.quantity - used - broken - thrownAway
            const batch = row.stock_batch
            const expired = batch.expires_at != null && batch.expires_at <= now
            const discardLeftover = product?.category === 'meal' || batch.is_damaged || expired
            const carryover = discardLeftover ? 0 : leftover
            if (carryover === row.quantity) continue
            await tx.aircraft_stock.update({ where: { id: row.id }, data: { quantity: carryover } })
            for (const movement of [
              { quantity: used, type: 'adjust', reason: 'count_correction', note: FLIGHT_CONSUMPTION_NOTE },
              { quantity: broken, type: 'discard', reason: 'damage', note: 'damaged on flight' },
              { quantity: thrownAway, type: 'discard', reason: null, note: 'wasted on flight' },
              {
                quantity: leftover - carryover,
                type: 'discard',
                reason: batch.is_damaged ? 'damage' : expired ? 'expired' : null,
                note: CLOSEOUT_DISCARD_NOTE,
              },
            ]) {
              if (!movement.quantity) continue
              await tx.stock_movement.create({
                data: {
                  product_id: row.product_id,
                  aircraft_id: row.aircraft_id,
                  stock_batch_id: row.stock_batch_id,
                  flight_id: flightId,
                  type: movement.type,
                  quantity: -movement.quantity,
                  reason: movement.reason,
                  note: movement.note,
                  created_by_staff_id: staffId,
                  occurred_at: now,
                },
              })
            }
          }
        }
        await this.audit.record(
          {
            actorType: 'staff',
            actorId: staffId,
            actorRole: 'catering',
            sourceFeature: 'onboard-products',
            action: 'flight_report.submit',
            entityType: 'flight_report',
            entityId: report.id,
            summary: `Submitted flight report for flight ${flightId}: ${input.lines.length} line(s).`,
          },
          tx,
        )
        return report
      })
      .then(async (report) => {
        // Close the catering order after the report and stock changes commit.
        try {
          await this.cateringOrders.close(flightId, staffId)
        } catch {
          /* catering order might not exist; ignore */
        }
        const fresh = await this.getByFlight(flightId)
        return (
          fresh ?? {
            id: report.id,
            flightId,
            flightNumber: flight.flight_number,
            route: `${flight.route.origin} → ${flight.route.destination}`,
            status: 'submitted' as const,
            submittedAt: now.toISOString(),
            lines: [],
          }
        )
      })
  }
}
