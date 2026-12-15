/**
 * The shapes Feature 5b's customer API returns, mirrored one for one from the backend's
 * `modules/payments-refunds/dto/payments-refunds.types.ts`, so the mock data read today can be swapped for a real
 * response without touching a component.
 */

export const REFUND_STATUSES = ['requested', 'pending_approval', 'approved', 'processing', 'succeeded', 'failed', 'rejected'] as const
export type RefundStatus = (typeof REFUND_STATUSES)[number]

/** The tabs on My refunds, in the frames' order. */
export const MY_REFUND_TABS = ['all', 'in_progress', 'refunded', 'rejected'] as const
export type MyRefundTab = (typeof MY_REFUND_TABS)[number]

export function isMyRefundTab(value: unknown): value is MyRefundTab {
  return typeof value === 'string' && (MY_REFUND_TABS as readonly string[]).includes(value)
}

export const VOUCHER_STATUSES = ['active', 'redeemed', 'expired', 'cancelled'] as const
export type VoucherStatus = (typeof VOUCHER_STATUSES)[number]

/** One refund on the customer's "My refunds" page. */
export interface MyRefundDto {
  id: string
  /** `REF-0121`. */
  reference: string
  /** What was refunded: "Extra baggage", "Seat 12B", "Flight FY088 cancelled". */
  title: string
  booking_reference: string
  amount: number
  currency: string
  status: RefundStatus
  /** "Awaiting review", "Refunded to card", "Reissued as voucher", "Rejected". */
  status_label: string
  tab: Exclude<MyRefundTab, 'all'>
  requested_at: string
  completed_at: string | null
  decided_at: string | null
  /** The sentence under the card: what happens next, or why it was rejected. */
  outcome_note: string
  credit_note_number: string | null
  voucher_code: string | null
}

export interface MyRefundListDto {
  items: MyRefundDto[]
  total: number
  counts: Record<MyRefundTab, number>
}

/** One voucher on the customer's "My vouchers" page. */
export interface MyVoucherDto {
  id: string
  code: string
  amount: number
  currency: string
  status: VoucherStatus
  /** "Active", "Expiring", "Redeemed", "Expired", "Voided". */
  status_label: string
  description: string
  issued_at: string
  expires_at: string
  /** Whole days until it ends. Null once it is used or void. */
  expires_in_days: number | null
  redeemed_at: string | null
  /** "Used on booking M3XP9D". Null while it is unused. */
  used_on: string | null
}

export interface MyVoucherListDto {
  items: MyVoucherDto[]
  total: number
  /** How many a customer could still use at checkout. */
  usable: number
}

/** A line of a payment the customer can still ask money back for. */
export interface RefundableLine {
  description: string
  /** What the line cost. */
  amount: number
  /** What is left to ask for: the cost less the refunds that are not rejected or failed. */
  remaining: number
  /** `outside` when the fare rules do not refund it: staff decide, and may override. */
  fare_rule: 'inside' | 'outside'
  /** What the fare rules say, in a sentence. */
  fare_rule_note: string
  /** The cancellation fee the fare rules keep, 0 when none. */
  fee: number
  /** What would come back: what is left less the fee, or 0 when outside the rules. */
  estimated_return: number
}

/** A captured payment of the customer's, with the lines that still have something to refund. */
export interface RefundablePaymentDto {
  /** The reference the request names: the booking reference. */
  booking_reference: string
  currency: string
  total: number
  lines: RefundableLine[]
}

export interface RefundableListDto {
  items: RefundablePaymentDto[]
  total: number
}

/** Body of the "Request a refund" dialog. */
export interface RefundRequestBody {
  booking_reference: string
  item: string
  amount: number
  reason: string
}
