import type { Prisma } from '@backend/db/generated/prisma/client'

export const AWARD_SEAT_PORT = Symbol('AWARD_SEAT_PORT')

/** One cabin's award seats in feature 3's `seat_inventory`. */
export interface AwardInventory {
  capacity: number
  awardLimit: number
  awardHeld: number
  awardSold: number
}

/**
 * The two feature 3b inventory calls Feature 11 needs. Both run inside the caller's transaction, so writing the miles
 * price and setting `award_limit` commit together.
 *
 *   - `lock` takes the cabin's row lock (the same lock 3b takes to hold a seat) and reads the award counts, or null
 *     when the flight has no such cabin.
 *   - `setAwardSeats` sets `award_limit` to `count`; it never goes below the award seats held or sold.
 *
 * Feature 3b owns `seat_inventory`, so it provides the adapter (`AwardSeatAdapter`).
 */
export interface AwardSeatPort {
  lock(tx: Prisma.TransactionClient, flightId: string, cabin: string): Promise<AwardInventory | null>
  setAwardSeats(tx: Prisma.TransactionClient, flightId: string, cabin: string, count: number): Promise<void>
}
