import type { Prisma } from '../../../db/generated/prisma/client'

export interface BlockingFlight {
  flightId: string
  flightNumber: string
  serviceDate: string
  // 'report': it was loaded and its flight report is not in yet.
  // 'load': it has not departed yet, so it loads (or flies) first.
  waitingFor: 'report' | 'load'
}

// An earlier flight on the same aircraft that this flight's load has to wait
// for. Until its report is in, its stock is still on board and its closeout
// has not decided what stays (meals go, unused snacks stay), so nothing on
// board can count toward a later flight. A flight counts as loaded once it
// has a stock transfer or its catering order is loaded, which covers an
// order that onboard stock covered without a transfer. A later flight also
// waits for an earlier one that has not departed: loaded first, its meals
// would count as the earlier flight's and be discarded at that closeout.
export async function blockingEarlierFlight(
  db: Pick<Prisma.TransactionClient, 'flight'>,
  flight: { id: string; aircraft_id: string; scheduled_dep_at: Date },
  now: Date,
): Promise<BlockingFlight | null> {
  const earlier = await db.flight.findFirst({
    where: {
      aircraft_id: flight.aircraft_id,
      id: { not: flight.id },
      scheduled_dep_at: { lt: flight.scheduled_dep_at },
      status: { not: 'cancelled' },
      flight_report: { is: null },
      OR: [{ stock_transfer: { some: {} } }, { catering_order: { is: { status: 'loaded' } } }, { dep_at: { gt: now } }],
    },
    orderBy: { scheduled_dep_at: 'asc' },
    select: {
      id: true,
      flight_number: true,
      service_date: true,
      catering_order: { select: { status: true } },
      _count: { select: { stock_transfer: true } },
    },
  })
  if (!earlier) return null
  const loaded = earlier._count.stock_transfer > 0 || earlier.catering_order?.status === 'loaded'
  return {
    flightId: earlier.id,
    flightNumber: earlier.flight_number,
    serviceDate: earlier.service_date.toISOString().slice(0, 10),
    waitingFor: loaded ? 'report' : 'load',
  }
}

export function blockingFlightMessage(flight: BlockingFlight) {
  return flight.waitingFor === 'report'
    ? `Submit the flight report for ${flight.flightNumber} on ${flight.serviceDate} first: its stock is still on this aircraft.`
    : `${flight.flightNumber} on ${flight.serviceDate} flies this aircraft first. Load this flight after it departs.`
}

export async function aircraftCarryover(
  db: Pick<Prisma.TransactionClient, 'aircraft_stock'>,
  aircraftId: string,
  usableThrough: Date,
  now: Date,
) {
  const rows = await db.aircraft_stock.findMany({
    where: { aircraft_id: aircraftId, quantity: { gt: 0 } },
    include: { stock_batch: { include: { product: { select: { name: true, category: true } } } } },
  })
  const usable = new Map<string, number>()
  const warnings: Array<{
    productName: string
    quantity: number
    reason: 'damaged' | 'expired' | 'expires_before_arrival' | 'expiring_soon'
  }> = []
  for (const row of rows) {
    const batch = row.stock_batch
    const expiry = batch.expires_at
    const warning = batch.is_damaged
      ? 'damaged'
      : expiry && expiry <= now
        ? 'expired'
        : expiry && expiry <= usableThrough
          ? 'expires_before_arrival'
          : expiry && expiry.getTime() - usableThrough.getTime() <= 24 * 3600_000
            ? 'expiring_soon'
            : null
    if (warning) warnings.push({ productName: batch.product.name, quantity: row.quantity, reason: warning })
    if (!warning || warning === 'expiring_soon') {
      usable.set(row.product_id, (usable.get(row.product_id) ?? 0) + row.quantity)
    }
  }
  return { usable, warnings }
}
