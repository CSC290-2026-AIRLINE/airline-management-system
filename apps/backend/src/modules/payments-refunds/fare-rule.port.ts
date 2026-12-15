/** The DI token for Feature 4's fare rule check. */
export const FARE_RULE_PORT = 'FARE_RULE_PORT'

/** What Feature 4's `quote-fee` says about cancelling a fare: refundable or not, and the fee it keeps. */
export interface FareRuleFee {
  allowed: boolean
  /** The cancellation fee, or null when the fare is not refundable. */
  fee: number | null
  currency: string
}

/**
 * What Feature 5b needs from Feature 4 to check a refund request against the fare rules: `FareQuoteService` provides it,
 * reading the rules frozen on the coupon's quote (`fare_rule_snapshot`), so 5b keeps no fee rule table of its own.
 *
 * It is a port so the unit tests need no pricing module. Without it a request reads as inside the rules and staff decide.
 */
export interface FareRulePort {
  fee: (fareQuoteId: string, type: 'cancel') => Promise<FareRuleFee>
}
