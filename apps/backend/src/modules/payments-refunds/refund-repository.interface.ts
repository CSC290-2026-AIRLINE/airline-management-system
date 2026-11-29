import type { RefundStatus } from './refund-status'
import type {
  BookingInfo,
  FlightCancellation,
  PaidOnFlight,
  PaidPayment,
  RefundablePayment,
  RefundRecord,
  VoucherRecord,
} from './refund.types'

/**
 * The DI token for the repository. The module provides the Prisma-backed implementation under this token; the tests
 * use the in-memory one.
 */
export const REFUND_REPOSITORY = 'REFUND_REPOSITORY'

/**
 * The seam between Feature 5b and the database.
 *
 * Everything above this interface is feature code; everything below it is storage. `PrismaRefundRepository` reads and
 * writes `refund`, `refund_line`, `compensation_voucher` and the `payment` rows they hang off; `InMemoryRefundRepository`
 * keeps the same rows in maps for the unit tests.
 *
 * Every method is asynchronous, because Prisma's are.
 */
export interface RefundRepository {
  /** The newest refunds, for the lists people page through. Capped, so never search it for one refund: use the finders below. */
  listRefunds(): Promise<RefundRecord[]>
  /** The refund made for this `source_key` (unique), which keeps an automatic refund from being made twice. */
  findRefundBySourceKey(sourceKey: string): Promise<RefundRecord | undefined>
  /** Every refund in one status, oldest change first (the provider check walks the `processing` ones). */
  listRefundsInStatus(status: RefundStatus): Promise<RefundRecord[]>
  /** Every refund on one payment. */
  listRefundsOnPayment(paymentId: string): Promise<RefundRecord[]>
  /** Every refund on the payments a reference names: a booking's reference, or the purchase_ref of anything else. */
  listRefundsForReference(reference: string): Promise<RefundRecord[]>
  findRefundById(id: string): Promise<RefundRecord | undefined>
  /** `REF-0121` (mock) or `REF-3FA9C21B` (stored): the reference staff read out loud. */
  findRefundByReference(reference: string): Promise<RefundRecord | undefined>
  /** Saves a new refund and returns it with its `reference` set. A refund with a `payment_line_id` also writes its `refund_line`. */
  insertRefund(refund: RefundRecord): Promise<RefundRecord>
  /** Saves the changes to a refund. A refund that stops counting (rejected or failed) gives its lines back. */
  updateRefund(refund: RefundRecord): Promise<RefundRecord>
  /**
   * Saves a refund and the voucher it returns together, so a refund never says "voucher issued" without the voucher, or
   * the other way round. `mode` says whether the refund is new or an existing one that changed.
   */
  saveRefundWithVoucher(
    refund: RefundRecord,
    voucher: VoucherRecord,
    mode: 'insert' | 'update',
  ): Promise<{ refund: RefundRecord; voucher: VoucherRecord }>

  /** `flight.cancelled` events with resolution `refund` that have no `refund_event_receipt` yet, in `seq` order. */
  listUnprocessedFlightCancellations(): Promise<FlightCancellation[]>
  /**
   * The captured payments with fare, award-fee or seat-fee lines on this flight that still have money on them. It works
   * from 5b's own payment lines (which point at coupons that carry the flight), so it never asks Feature 3 for a status.
   */
  listPaidLinesOnFlight(flightId: string): Promise<PaidOnFlight[]>
  /** A captured payment's refundable lines (fare, award fee and seat fee unless `lineTypes` says otherwise), or undefined when it is not captured. */
  findPaidPayment(paymentId: string, lineTypes?: string[]): Promise<PaidPayment | undefined>
  /**
   * Saves the refunds of one cancelled flight and the event's receipt in one transaction, skipping any refund whose
   * `source_key` already exists. Returns the refunds that were new, so a replay pays nobody twice.
   */
  insertFlightRefunds(eventId: string, refunds: RefundRecord[], at: Date): Promise<RefundRecord[]>

  /** Marks every active voucher that ran out by `now` as expired, and posts each to the journal. Returns how many. */
  expireDueVouchers(now: Date): Promise<number>

  /** The refund that pays a Feature 13 decision (`refund.case_compensation_id` is unique), read directly, not from a list. */
  findRefundByCaseCompensation(caseCompensationId: string): Promise<RefundRecord | undefined>
  /** The voucher that pays a Feature 13 decision (`compensation_voucher.case_compensation_id` is unique). */
  findVoucherByCaseCompensation(caseCompensationId: string): Promise<VoucherRecord | undefined>
  /** Saves a voucher issued on its own, for a Feature 13 compensation decision (no refund behind it), with its journal row and message. */
  insertVoucher(voucher: VoucherRecord): Promise<VoucherRecord>
  listVouchers(): Promise<VoucherRecord[]>
  findVoucherById(id: string): Promise<VoucherRecord | undefined>
  findVoucherByCode(code: string): Promise<VoucherRecord | undefined>
  updateVoucher(voucher: VoucherRecord): Promise<VoucherRecord>

  /** The purchase a reference names, with the customer who paid. Undefined when no captured payment has that reference. */
  findBooking(reference: string): Promise<BookingInfo | undefined>
  /** The customer a signed-in user is. Undefined for a user with no customer account. */
  resolveCustomerId(userId: string): Promise<string | undefined>
  /** The customer's captured payments, with what is left to ask money back for on each line. */
  listRefundable(customerId: string): Promise<RefundablePayment[]>
  /** How long a voucher lasts, in months (`payment_setting.voucher_valid_months`). */
  voucherValidMonths(): Promise<number>
}
