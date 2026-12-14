import { Inject, Injectable } from '@nestjs/common'
import { LoyaltyAwardService } from '@backend/modules/loyalty/loyalty-award.service'
import {
  PRICING_PORT,
  type AwardQuoteRequest,
  type BookingTransaction,
  type LoyaltyPort,
  type MilesQuote,
  type PricingPort,
  type RedeemResult,
  type ReversalResult,
} from '../contracts'

/**
 * Award seats and miles through feature 11's exported `LoyaltyAwardService`. Feature 11 owns the price of a seat and
 * the member's balance; this adapter only asks. Feature 4 prices the taxes on a zero base fare, because an award seat
 * has no fare class to quote.
 */
@Injectable()
export class LoyaltyAwardAdapter implements LoyaltyPort {
  constructor(
    private readonly awards: LoyaltyAwardService,
    @Inject(PRICING_PORT) private readonly pricing: PricingPort,
  ) {}

  isEnabled(): boolean {
    return true
  }

  /**
   * Miles and taxes for the party, or null when the cabin has no released award seats or an award on that flight is
   * closed (inside feature 11's cutoff). The caller decides the answer: a hold refuses the booking.
   */
  async quoteAward(request: AwardQuoteRequest): Promise<MilesQuote | null> {
    const [offers, taxes] = await Promise.all([
      this.awards.awardAvailability(
        [{ flightId: request.flightId, cabin: request.cabin }],
        // The party size is all feature 3 needs: a lap infant takes no seat, so only seated passengers are counted.
        { adults: request.passengerCount, children: 0, infants: 0 },
      ),
      this.pricing.quoteTaxes({ cabin: request.cabin }),
    ])
    const offer = offers[0]
    if (!offer?.open || !offer.available) return null
    return { miles: offer.milesTotal, taxes }
  }

  // The seats are already held by the caller, so Feature 11 checks the balance and writes the redeem rows only.
  async redeem(tx: BookingTransaction, bookingId: string): Promise<RedeemResult> {
    const result = await this.awards.redeem(tx, bookingId, { seatsAlreadyHeld: true })
    return { milesSpent: result.milesSpent }
  }

  async reverseRedemption(tx: BookingTransaction, couponIds: readonly string[]): Promise<ReversalResult> {
    const result = await this.awards.reverseRedemption(tx, couponIds)
    return { milesReturned: result.milesReturned }
  }

  milesForBooking(bookingId: string): Promise<number> {
    return this.awards.milesForBooking(bookingId)
  }
}
