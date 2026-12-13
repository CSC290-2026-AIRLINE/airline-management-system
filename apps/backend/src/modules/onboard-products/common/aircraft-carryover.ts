import type { Prisma } from '../../../db/generated/prisma/client'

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
