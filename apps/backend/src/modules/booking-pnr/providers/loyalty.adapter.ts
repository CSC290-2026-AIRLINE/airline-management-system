import { Injectable } from '@nestjs/common'
import { LoyaltyAwardService } from '@backend/modules/loyalty/loyalty-award.service'
import type { BookingTransaction, LoyaltyPort } from '../contracts'

@Injectable()
export class LoyaltyAdapter implements LoyaltyPort {
  constructor(private readonly awards: LoyaltyAwardService) {}

  async redeem(tx: BookingTransaction, bookingId: string): Promise<number> {
    return (await this.awards.redeem(tx, bookingId, { seatsAlreadyHeld: true })).milesSpent
  }

  milesCost(tx: BookingTransaction, bookingId: string): Promise<number | null> {
    return this.awards.milesCost(tx, bookingId)
  }

  async reverse(tx: BookingTransaction, couponIds: string[]): Promise<number> {
    return (await this.awards.reverseRedemption(tx, couponIds)).milesReturned
  }

  spentMiles(couponIds: string[]): Promise<number> {
    return this.awards.spentMiles(couponIds)
  }
}
