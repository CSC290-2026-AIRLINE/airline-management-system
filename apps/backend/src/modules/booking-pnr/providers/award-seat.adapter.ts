import { Injectable } from '@nestjs/common'
import type { AwardInventory, AwardSeatPort } from '@backend/modules/loyalty/award-seats.port'
import type { BookingTransaction } from '../contracts'
import { lockAwardSeats, writeAwardSeats } from '../inventory/award-seats'

/**
 * Feature 3b's side of feature 11's award release. The award seat counts live in 3b's `seat_inventory`, so 3b writes
 * them; feature 11 keeps the miles price. Both calls run inside the caller's transaction.
 */
@Injectable()
export class AwardSeatAdapter implements AwardSeatPort {
  lock(tx: BookingTransaction, flightId: string, cabin: string): Promise<AwardInventory | null> {
    return lockAwardSeats(tx, flightId, cabin)
  }

  setAwardSeats(tx: BookingTransaction, flightId: string, cabin: string, count: number): Promise<void> {
    return writeAwardSeats(tx, flightId, cabin, count)
  }
}
