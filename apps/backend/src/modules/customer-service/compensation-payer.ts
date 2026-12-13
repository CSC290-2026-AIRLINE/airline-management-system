/** What Feature 13 hands Feature 5b to pay: one compensation decision, whose id is the idempotency key. */
export interface CompensationPayout {
  caseCompensationId: string
  type: 'voucher' | 'refund'
  amount: number
  reason: string
  /** The complainant's customer account. A voucher needs one. */
  customerId: string | null
  /** The booking of the case, whose payment a refund goes back to. */
  bookingReference: string | null
  /** The supervisor who decided, for Feature 5b's audit entry. */
  decidedByUserId: string
}

/** How Feature 5b ended a payout: paid with its reference (the voucher code or the refund), or failed with the reason. */
export type CompensationOutcome = { status: 'paid'; payoutRef: string } | { status: 'failed'; failureReason: string }

/** Feature 5b's answer to a payout. `pending`: a card refund is still with the provider, and 5b reports it when it ends. */
export type CompensationPayoutResult = CompensationOutcome | { status: 'pending' }

/** Feature 5b's side of a decision, registered by its module (`PaymentsRefundsModule`). */
export type CompensationPayer = (payout: CompensationPayout) => Promise<CompensationPayoutResult>
