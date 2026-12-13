import type { Prisma } from '../../../db/generated/prisma/client'

// An earlier flight on the same aircraft that was loaded but has no flight
// report yet. Its stock is still on board and its closeout has not decided
// what stays (meals go, unused snacks stay), so the aircraft stock cannot
// count toward the next flight until that report is in.
export async function unreportedEarlierFlight(
  db: Pick<Prisma.TransactionClient, 'flight'>,
  flight: { id: string; aircraft_id: string; scheduled_dep_at: Date },
) {
  return db.flight.findFirst({
    where: {
      aircraft_id: flight.aircraft_id,
      id: { not: flight.id },
      scheduled_dep_at: { lt: flight.scheduled_dep_at },
      status: { not: 'cancelled' },
      flight_report: { is: null },
      stock_transfer: { some: {} },
    },
    orderBy: { scheduled_dep_at: 'desc' },
    select: { id: true, flight_number: true, service_date: true },
  })
}

export function unreportedFlightMessage(flight: { flight_number: string; service_date: Date }) {
  return `Submit the flight report for ${flight.flight_number} on ${flight.service_date.toISOString().slice(0, 10)} first: its stock is still on this aircraft.`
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
