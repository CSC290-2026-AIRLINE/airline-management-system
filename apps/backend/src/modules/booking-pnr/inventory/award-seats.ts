import { HttpStatus } from '@nestjs/common'
import type { Prisma } from '@backend/db/generated/prisma/client'
import type { AwardInventory } from '@backend/modules/loyalty/award-seats.port'
import { LoyaltyError } from '@backend/modules/loyalty/loyalty-error'

interface InventoryRow {
  capacity: number
  award_limit: number
  award_held_count: number
  award_sold_count: number
}

/**
 * The `seat_inventory` side of feature 11's award release, owned by feature 3b because it owns the table. The caller
 * runs both inside its own transaction, so the miles price and `award_limit` commit together.
 */
export async function lockAwardSeats(tx: Prisma.TransactionClient, flightId: string, cabin: string): Promise<AwardInventory | null> {
  const rows = await tx.$queryRaw<InventoryRow[]>`
    SELECT capacity, award_limit, award_held_count, award_sold_count
      FROM seat_inventory
     WHERE flight_id = ${flightId}::uuid AND cabin = ${cabin}
       FOR UPDATE`
  const row = rows[0]
  if (!row) return null
  return { capacity: row.capacity, awardLimit: row.award_limit, awardHeld: row.award_held_count, awardSold: row.award_sold_count }
}

/**
 * Sets `award_limit` to `count` under the cabin's row lock. It never goes below the award seats already held or sold.
 * Raising it past the unsold seats fails on 3b's `seat_inventory_no_oversell` trigger, which the caller maps to 409.
 */
export async function writeAwardSeats(tx: Prisma.TransactionClient, flightId: string, cabin: string, count: number): Promise<void> {
  const inv = await lockAwardSeats(tx, flightId, cabin)
  if (!inv) throw new LoyaltyError(HttpStatus.NOT_FOUND, 'AWARD_CABIN_NOT_FOUND', 'This flight has no such cabin.')
  if (count < inv.awardHeld + inv.awardSold) {
    throw new LoyaltyError(
      HttpStatus.CONFLICT,
      'AWARD_BELOW_TAKEN',
      `Can’t go below the ${inv.awardHeld + inv.awardSold} award seats already redeemed.`,
    )
  }
  if (count === inv.awardLimit) return
  await tx.seat_inventory.update({
    where: { flight_id_cabin: { flight_id: flightId, cabin } },
    data: { award_limit: count, updated_at: new Date() },
    select: { flight_id: true },
  })
}
