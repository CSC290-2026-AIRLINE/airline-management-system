import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { PricingErrorCode, pricingError } from '../../pricing.errors'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { monthStart, simulatedToday, type ExpenseCategory } from '../finance.constants'

// A Prisma Decimal or a plain number: both have toFixed.
type Numeric = number | { toFixed(decimalPlaces: number): string }

// Every amount column of finance_monthly_summary except profit, as 2-decimal strings ("250000.00") for Prisma's Decimal.
export interface SummaryAmounts {
  revenue_amount: string
  pass_through_amount: string
  refund_amount: string
  maintenance_cost: string
  staff_cost: string
  catering_cost: string
  other_cost: string
}

type CostColumn = 'maintenance_cost' | 'staff_cost' | 'catering_cost' | 'other_cost'

const COST_COLUMNS: Record<ExpenseCategory, CostColumn> = {
  maintenance: 'maintenance_cost',
  staff: 'staff_cost',
  catering: 'catering_cost',
  other: 'other_cost',
}

@Injectable()
export class FinanceSummaryService {
  constructor(
    private readonly db: DbService,
    private readonly clock: SimulationClock,
  ) {}

  // Recalculates one month and saves it over the old row, so running it again gives the same single row.
  async recompute(month: string) {
    const start = monthStart(month)
    const amounts = { ...(await this.incomeFor(month)), ...(await this.costsFor(month)) }
    const row = { ...amounts, profit_amount: profitOf(amounts), computed_at: this.clock.now() }
    return this.db.finance_monthly_summary.upsert({ where: { month: start }, create: { month: start, ...row }, update: row })
  }

  // Rebuilds every month from `from` to `to`, oldest first. Capped so one request cannot lock the table for years.
  async recomputeRange(from: string, to: string) {
    const months = monthsBetween(from, to)
    const rows: Awaited<ReturnType<FinanceSummaryService['recompute']>>[] = []
    for (const month of months) {
      rows.push(await this.recompute(month))
    }
    return rows
  }

  // The summary row plus what is behind it: the month's expenses and the payments still scheduled from today on.
  async findMonth(month: string) {
    const summary = await this.db.finance_monthly_summary.findUnique({ where: { month: monthStart(month) } })
    if (!summary) {
      throw new NotFoundException(
        pricingError(PricingErrorCode.FINANCE_SUMMARY_NOT_FOUND, `No summary for ${month} yet; recompute it first`),
      )
    }
    const [expenses, upcomingPayments] = await Promise.all([
      this.db.expense.findMany({
        where: { deleted_at: null, incurred_on: { gte: monthStart(month), lt: monthStart(month, 1) } },
        orderBy: [{ incurred_on: 'asc' }, { created_at: 'asc' }],
      }),
      this.db.payment_schedule.findMany({
        where: { deleted_at: null, status: 'scheduled', due_date: { gte: simulatedToday(this.clock.now()) } },
        orderBy: { due_date: 'asc' },
      }),
    ])
    return { ...summary, expenses, upcoming_payments: upcomingPayments }
  }

  // Only months that were recomputed have a row, so a range can have gaps.
  findRange(from: string, to: string) {
    if (from > to) {
      throw new BadRequestException(pricingError(PricingErrorCode.FINANCE_SUMMARY_QUERY_INVALID, 'from must not be after to'))
    }
    return this.db.finance_monthly_summary.findMany({
      where: { month: { gte: monthStart(from), lte: monthStart(to) } },
      orderBy: { month: 'asc' },
    })
  }

  // Cash basis: an expense counts in the month of incurred_on. Deleted expenses don't count.
  private async costsFor(month: string) {
    const groups = await this.db.expense.groupBy({
      by: ['category'],
      where: { deleted_at: null, incurred_on: { gte: monthStart(month), lt: monthStart(month, 1) } },
      _sum: { amount: true },
    })
    const costs: Pick<SummaryAmounts, CostColumn> = {
      maintenance_cost: '0.00',
      staff_cost: '0.00',
      catering_cost: '0.00',
      other_cost: '0.00',
    }
    for (const group of groups) {
      const column = COST_COLUMNS[group.category as ExpenseCategory] // the expense table only allows these 4 categories
      if (group._sum.amount) {
        costs[column] = group._sum.amount.toFixed(2)
      }
    }
    return costs
  }

  // Cash basis from Feature 5's finance journal (`finance_posting`), summed by occurred_at in the month, as Feature 5's doc
  // asks of its readers. Amounts are in the base currency.
  // - revenue: what `payment_captured` took in cash (its lines, less the part paid with a voucher, which is no cash).
  // - refunds: cash paid back, `refund_succeeded` and `compensation_paid` (less the cancellation fee kept, which was never
  //   paid out), minus `refund_reversed` (a refund that failed late, so the money came back).
  // - pass-through: the taxes and fees (tax_fee kinds `tax` and `fee`) inside the fare lines of those payments, from each
  //   coupon's quote lines, less the same share of the fare lines refunded. Fuel surcharges stay the airline's.
  // A posting without `lines` (written by the seed, not by Feature 5) is read from its payment or refund row instead, so
  // revenue, refunds and pass-through always come from the same payments.
  private async incomeFor(month: string): Promise<Pick<SummaryAmounts, 'revenue_amount' | 'pass_through_amount' | 'refund_amount'>> {
    const postings = await this.db.finance_posting.findMany({
      where: { occurred_at: { gte: monthStart(month), lt: monthStart(month, 1) }, posting_type: { in: INCOME_POSTING_TYPES } },
      select: { posting_type: true, source_id: true, payload: true },
    })
    let revenue = 0n
    let refunds = 0n
    const paymentIds: string[] = []
    const refundSigns = new Map<string, bigint>()
    const barePayments: string[] = []
    const bareRefunds = new Map<string, bigint>()
    for (const posting of postings) {
      const payload = (posting.payload ?? {}) as PostingPayload
      const lines = payload.lines
      const sign = posting.posting_type === 'refund_reversed' ? -1n : 1n
      if (posting.posting_type === 'payment_captured') {
        if (lines) revenue += sumCents(lines) - toCents(payload.voucher_amount ?? '0')
        else barePayments.push(posting.source_id)
        paymentIds.push(posting.source_id)
      } else {
        if (lines) refunds += sign * sumCents(sign > 0n ? lines.filter((line) => line.category !== 'cancellation_fee') : lines)
        else bareRefunds.set(posting.source_id, (bareRefunds.get(posting.source_id) ?? 0n) + sign)
        refundSigns.set(posting.source_id, (refundSigns.get(posting.source_id) ?? 0n) + sign)
      }
    }

    const [barePaymentRows, bareRefundRows] = await Promise.all([
      barePayments.length
        ? this.db.payment.findMany({ where: { id: { in: barePayments } }, select: { amount_total: true, voucher_amount: true } })
        : [],
      bareRefunds.size
        ? this.db.refund.findMany({ where: { id: { in: [...bareRefunds.keys()] } }, select: { id: true, amount: true } })
        : [],
    ])
    for (const payment of barePaymentRows) revenue += toCents(payment.amount_total) - toCents(payment.voucher_amount ?? 0)
    for (const refund of bareRefundRows) refunds += (bareRefunds.get(refund.id) ?? 0n) * toCents(refund.amount)

    const [capturedLines, refundedLines] = await Promise.all([
      paymentIds.length
        ? this.db.payment_line.findMany({
            where: { payment_id: { in: paymentIds }, line_type: { in: TAXED_LINE_TYPES } },
            select: { amount: true, booking_coupon: { select: PASS_THROUGH_SELECT } },
          })
        : [],
      refundSigns.size
        ? this.db.refund_line.findMany({
            where: { refund_id: { in: [...refundSigns.keys()] }, payment_line: { line_type: { in: TAXED_LINE_TYPES } } },
            select: { refund_id: true, amount: true, payment_line: { select: { booking_coupon: { select: PASS_THROUGH_SELECT } } } },
          })
        : [],
    ])
    let passThrough = 0n
    for (const line of capturedLines) passThrough += passThroughShare(line.amount, line.booking_coupon)
    for (const line of refundedLines) {
      passThrough -= (refundSigns.get(line.refund_id) ?? 0n) * passThroughShare(line.amount, line.payment_line.booking_coupon)
    }

    return { revenue_amount: fromCents(revenue), pass_through_amount: fromCents(passThrough), refund_amount: fromCents(refunds) }
  }
}

// The journal rows that move income: cash in, cash back out, and a refund that came back.
const INCOME_POSTING_TYPES = ['payment_captured', 'refund_succeeded', 'compensation_paid', 'refund_reversed']

// The payment lines priced by a fare quote, so their taxes and fees can be read from the quote's lines.
const TAXED_LINE_TYPES = ['fare', 'award_fee']

// tax_fee kinds collected for others (VAT, airport fees). A `surcharge` (fuel) is the airline's own revenue.
const PASS_THROUGH_KINDS = ['tax', 'fee']

const PASS_THROUGH_SELECT = {
  fare_quote: {
    select: { total_amount: true, fare_quote_line: { where: { kind: { in: PASS_THROUGH_KINDS } }, select: { amount: true } } },
  },
} as const

// Feature 5's posting payload: amounts are positive 2-decimal strings.
interface PostingPayload {
  lines?: { category: string; amount: string }[]
  voucher_amount?: string
}

interface PricedCoupon {
  fare_quote: { total_amount: Numeric; fare_quote_line: { amount: Numeric }[] } | null
}

function sumCents(lines: { amount: string }[]): bigint {
  return lines.reduce((total, line) => total + toCents(line.amount), 0n)
}

// The taxes and fees inside an amount charged for a coupon: the quote's share, scaled to the amount (a refund can be
// part of the price), rounded half up to the cent. A coupon without a quote (a lap infant) carries none.
function passThroughShare(amount: Numeric, coupon: PricedCoupon | null): bigint {
  const quote = coupon?.fare_quote
  if (!quote) return 0n
  const total = toCents(quote.total_amount)
  if (total <= 0n) return 0n
  const share = quote.fare_quote_line.reduce((sum, line) => sum + toCents(line.amount), 0n)
  return (2n * toCents(amount) * share + total) / (2n * total)
}

const MAX_RECOMPUTE_MONTHS = 36

// '2026-01', '2026-03' → ['2026-01', '2026-02', '2026-03'].
function monthsBetween(from: string, to: string): string[] {
  if (from > to) {
    throw new BadRequestException(pricingError(PricingErrorCode.FINANCE_SUMMARY_QUERY_INVALID, 'from must not be after to'))
  }
  const months: string[] = []
  for (let cursor = monthStart(from); cursor <= monthStart(to); cursor = monthStart(cursor.toISOString().slice(0, 7), 1)) {
    months.push(cursor.toISOString().slice(0, 7))
    if (months.length > MAX_RECOMPUTE_MONTHS) {
      throw new BadRequestException(
        pricingError(PricingErrorCode.FINANCE_SUMMARY_QUERY_INVALID, `Recompute at most ${MAX_RECOMPUTE_MONTHS} months at a time`),
      )
    }
  }
  return months
}

// profit = revenue − pass-through − refunds − maintenance − staff − catering − other. The table's CHECK demands this exactly,
// so it is computed in whole cents: float subtraction could be off by 0.01 and make the save fail.
export function profitOf(amounts: SummaryAmounts): string {
  const cents =
    toCents(amounts.revenue_amount) -
    toCents(amounts.pass_through_amount) -
    toCents(amounts.refund_amount) -
    toCents(amounts.maintenance_cost) -
    toCents(amounts.staff_cost) -
    toCents(amounts.catering_cost) -
    toCents(amounts.other_cost)
  return fromCents(cents)
}

// "250000.5" → 25000050n
function toCents(value: Numeric | string): bigint {
  const [whole, fraction = ''] = (typeof value === 'string' ? Number(value) : value).toFixed(2).split('.')
  const sign = whole.startsWith('-') ? -1n : 1n
  return sign * (BigInt(whole.replace('-', '')) * 100n + BigInt(fraction))
}

// 23500000n → "235000.00"
function fromCents(cents: bigint): string {
  const magnitude = cents < 0n ? -cents : cents
  return `${cents < 0n ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`
}
