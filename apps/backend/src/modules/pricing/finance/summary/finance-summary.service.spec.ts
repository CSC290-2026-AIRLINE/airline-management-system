import { BadRequestException, NotFoundException } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { FinanceSummaryService, profitOf } from './finance-summary.service'
import { ParseMonthPipe } from './month.pipe'

// The real DbService loads @nestjs/config (ESM only), which Jest cannot load. The tests never use it: they pass `db` below.
jest.mock('@backend/db/db.service', () => ({ DbService: class DbService {} }))

// What Prisma's groupBy returns: _sum.amount is a Decimal, which has toFixed.
const sum = (category: string, amount: number) => ({ category, _sum: { amount: { toFixed: (dp: number) => amount.toFixed(dp) } } })

describe('profitOf', () => {
  it('matches the worked example in the guide: 235,000', () => {
    expect(
      profitOf({
        revenue_amount: '1000000.00',
        pass_through_amount: '65000.00',
        refund_amount: '50000.00',
        maintenance_cost: '250000.00',
        staff_cost: '300000.00',
        catering_cost: '80000.00',
        other_cost: '20000.00',
      }),
    ).toBe('235000.00')
  })

  it('is exact to the cent where float subtraction is not (0.3 − 0.1 − 0.2)', () => {
    const zero = { pass_through_amount: '0.00', refund_amount: '0.00', staff_cost: '0.00', catering_cost: '0.00', other_cost: '0.00' }
    expect(profitOf({ ...zero, revenue_amount: '0.30', maintenance_cost: '0.10', other_cost: '0.20' })).toBe('0.00')
  })

  it('goes negative when costs are higher than revenue', () => {
    const zero = { revenue_amount: '0.00', pass_through_amount: '0.00', refund_amount: '0.00', staff_cost: '0.00', catering_cost: '0.00' }
    expect(profitOf({ ...zero, maintenance_cost: '93500.00', other_cost: '9800.50' })).toBe('-103300.50')
  })
})

describe('ParseMonthPipe', () => {
  const pipe = new ParseMonthPipe()

  it('passes a YYYY-MM month through', () => {
    expect(pipe.transform('2026-11')).toBe('2026-11')
  })

  it.each(['2026-13', '2026-00', '2026-1', '11-2026', '2026-11-01', 'nov'])('rejects %p with 400', (month) => {
    expect(() => pipe.transform(month)).toThrow(BadRequestException)
  })
})

describe('FinanceSummaryService', () => {
  let service: FinanceSummaryService
  const db = {
    expense: { groupBy: jest.fn(), findMany: jest.fn() },
    payment_schedule: { findMany: jest.fn() },
    finance_monthly_summary: { upsert: jest.fn(), findUnique: jest.fn(), findMany: jest.fn() },
    finance_posting: { findMany: jest.fn() },
    payment_line: { findMany: jest.fn() },
    refund_line: { findMany: jest.fn() },
    payment: { findMany: jest.fn() },
    refund: { findMany: jest.fn() },
  }

  beforeEach(() => {
    jest.resetAllMocks()
    db.expense.groupBy.mockResolvedValue([])
    db.finance_posting.findMany.mockResolvedValue([])
    db.payment_line.findMany.mockResolvedValue([])
    db.refund_line.findMany.mockResolvedValue([])
    db.payment.findMany.mockResolvedValue([])
    db.refund.findMany.mockResolvedValue([])
    service = new FinanceSummaryService(db as unknown as DbService, new SimulationClock())
  })

  describe('recompute', () => {
    it("sums the month's live expenses per category (cash basis: incurred_on in the month)", async () => {
      await service.recompute('2026-11')

      expect(db.expense.groupBy).toHaveBeenCalledWith({
        by: ['category'],
        where: { deleted_at: null, incurred_on: { gte: new Date('2026-11-01'), lt: new Date('2026-12-01') } },
        _sum: { amount: true },
      })
    })

    it('handles December, whose month ends in the next year', async () => {
      await service.recompute('2026-12')

      expect(db.expense.groupBy).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ incurred_on: { gte: new Date('2026-12-01'), lt: new Date('2027-01-01') } }),
        }),
      )
    })

    it('saves the cost columns and profit for the first day of the month, with no income when nothing was posted', async () => {
      db.expense.groupBy.mockResolvedValue([sum('maintenance', 250000), sum('staff', 300000), sum('catering', 80000), sum('other', 20000)])

      await service.recompute('2026-11')

      const row = {
        revenue_amount: '0.00',
        pass_through_amount: '0.00',
        refund_amount: '0.00',
        maintenance_cost: '250000.00',
        staff_cost: '300000.00',
        catering_cost: '80000.00',
        other_cost: '20000.00',
        profit_amount: '-650000.00',
        computed_at: expect.any(Date),
      }
      expect(db.finance_monthly_summary.upsert).toHaveBeenCalledWith({
        where: { month: new Date('2026-11-01') },
        create: { month: new Date('2026-11-01'), ...row },
        update: row,
      })
    })

    it('leaves a category with no expenses at 0', async () => {
      db.expense.groupBy.mockResolvedValue([sum('catering', 14200)])

      await service.recompute('2026-10')

      const { create } = db.finance_monthly_summary.upsert.mock.calls[0][0] as { create: Record<string, unknown> }
      expect(create).toMatchObject({ maintenance_cost: '0.00', staff_cost: '0.00', catering_cost: '14200.00', other_cost: '0.00' })
      expect(create.profit_amount).toBe('-14200.00')
    })

    it('running it twice writes the same row to the same key, so there is still one row', async () => {
      db.expense.groupBy.mockResolvedValue([sum('other', 9800)])

      await service.recompute('2026-10')
      await service.recompute('2026-10')

      const [first, second] = db.finance_monthly_summary.upsert.mock.calls.map(([args]) => args as { where: unknown; update: object })
      expect(second.where).toEqual(first.where)
      expect({ ...second.update, computed_at: null }).toEqual({ ...first.update, computed_at: null })
    })
  })

  describe('income from the finance journal', () => {
    // A coupon priced at 107.00 by a quote with 7.00 VAT and 10.00 airport fee inside it.
    const coupon = { fare_quote: { total_amount: '107.00', fare_quote_line: [{ amount: '7.00' }, { amount: '10.00' }] } }
    const posting = (posting_type: string, source_id: string, payload: object) => ({ posting_type, source_id, payload })
    const saved = () => (db.finance_monthly_summary.upsert.mock.calls[0][0] as { create: Record<string, unknown> }).create

    it("reads the month's postings by occurred_at", async () => {
      await service.recompute('2026-11')

      expect(db.finance_posting.findMany).toHaveBeenCalledWith({
        where: {
          occurred_at: { gte: new Date('2026-11-01'), lt: new Date('2026-12-01') },
          posting_type: { in: ['payment_captured', 'refund_succeeded', 'compensation_paid', 'refund_reversed'] },
        },
        select: { posting_type: true, source_id: true, payload: true },
      })
      expect(db.payment_line.findMany).not.toHaveBeenCalled()
      expect(db.refund_line.findMany).not.toHaveBeenCalled()
    })

    it('counts captured cash as revenue, less the part paid with a voucher', async () => {
      db.finance_posting.findMany.mockResolvedValue([
        posting('payment_captured', 'pay-1', {
          lines: [
            { category: 'fare', amount: '214.00' },
            { category: 'baggage', amount: '9.00' },
          ],
          voucher_amount: '20.00',
        }),
        posting('payment_captured', 'pay-2', { lines: [{ category: 'onboard_order', amount: '5.50' }], voucher_amount: '0.00' }),
      ])

      await service.recompute('2026-11')

      expect(saved()).toMatchObject({ revenue_amount: '208.50' })
      expect(db.payment_line.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { payment_id: { in: ['pay-1', 'pay-2'] }, line_type: { in: ['fare', 'award_fee'] } } }),
      )
    })

    it("takes the taxes and fees inside the fare lines as pass-through, from each coupon's quote", async () => {
      db.finance_posting.findMany.mockResolvedValue([
        posting('payment_captured', 'pay-1', { lines: [{ category: 'fare', amount: '214.00' }], voucher_amount: '0.00' }),
      ])
      db.payment_line.findMany.mockResolvedValue([
        { amount: '107.00', booking_coupon: coupon },
        { amount: '107.00', booking_coupon: coupon },
        { amount: '0.00', booking_coupon: { fare_quote: null } },
      ])

      await service.recompute('2026-11')

      expect(saved()).toMatchObject({ revenue_amount: '214.00', pass_through_amount: '34.00', profit_amount: '180.00' })
    })

    it('counts cash paid back as refunds, without the cancellation fee kept, and takes back the refunded taxes', async () => {
      db.finance_posting.findMany.mockResolvedValue([
        posting('refund_succeeded', 'ref-1', {
          lines: [
            { category: 'fare', amount: '53.50' },
            { category: 'cancellation_fee', amount: '53.50' },
          ],
        }),
        posting('compensation_paid', 'ref-2', { lines: [{ category: 'unallocated', amount: '30.00' }] }),
      ])
      db.refund_line.findMany.mockResolvedValue([{ refund_id: 'ref-1', amount: '53.50', payment_line: { booking_coupon: coupon } }])

      await service.recompute('2026-11')

      expect(db.refund_line.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { refund_id: { in: ['ref-1', 'ref-2'] }, payment_line: { line_type: { in: ['fare', 'award_fee'] } } },
        }),
      )
      expect(saved()).toMatchObject({ refund_amount: '83.50', pass_through_amount: '-8.50', profit_amount: '-75.00' })
    })

    it('subtracts a refund that failed late from the refunds, and adds its taxes back', async () => {
      db.finance_posting.findMany.mockResolvedValue([
        posting('refund_reversed', 'ref-1', { lines: [{ category: 'refund', amount: '53.50' }] }),
      ])
      db.refund_line.findMany.mockResolvedValue([{ refund_id: 'ref-1', amount: '53.50', payment_line: { booking_coupon: coupon } }])

      await service.recompute('2026-12')

      expect(saved()).toMatchObject({ refund_amount: '-53.50', pass_through_amount: '8.50', profit_amount: '45.00' })
    })

    it('reads a posting without lines (a seeded one) from its payment or refund row, so pass-through never outgrows revenue', async () => {
      db.finance_posting.findMany.mockResolvedValue([
        posting('payment_captured', 'pay-1', { booking_ref: 'AR7K2M', voucher_used: 20 }),
        posting('refund_succeeded', 'ref-1', { booking_ref: 'AR7K2M' }),
      ])
      db.payment.findMany.mockResolvedValue([{ amount_total: '214.00', voucher_amount: '20.00' }])
      db.refund.findMany.mockResolvedValue([{ id: 'ref-1', amount: '53.50' }])
      db.payment_line.findMany.mockResolvedValue([
        { amount: '107.00', booking_coupon: coupon },
        { amount: '107.00', booking_coupon: coupon },
      ])
      db.refund_line.findMany.mockResolvedValue([{ refund_id: 'ref-1', amount: '53.50', payment_line: { booking_coupon: coupon } }])

      await service.recompute('2026-11')

      expect(db.payment.findMany).toHaveBeenCalledWith({
        where: { id: { in: ['pay-1'] } },
        select: { amount_total: true, voucher_amount: true },
      })
      expect(db.refund.findMany).toHaveBeenCalledWith({ where: { id: { in: ['ref-1'] } }, select: { id: true, amount: true } })
      expect(saved()).toMatchObject({
        revenue_amount: '194.00',
        refund_amount: '53.50',
        pass_through_amount: '25.50',
        profit_amount: '115.00',
      })
    })
  })

  describe('findRange', () => {
    it('reads a range, both ends included, oldest first', async () => {
      await service.findRange('2026-06', '2026-10')

      expect(db.finance_monthly_summary.findMany).toHaveBeenCalledWith({
        where: { month: { gte: new Date('2026-06-01'), lte: new Date('2026-10-01') } },
        orderBy: { month: 'asc' },
      })
    })

    it('refuses a range that ends before it starts', () => {
      expect(() => service.findRange('2026-10', '2026-06')).toThrow(BadRequestException)
      expect(db.finance_monthly_summary.findMany).not.toHaveBeenCalled()
    })
  })

  describe('findMonth', () => {
    it('reads one month by its first day and adds its expenses and upcoming payments', async () => {
      db.finance_monthly_summary.findUnique.mockResolvedValue({ month: new Date('2026-11-01') })
      db.expense.findMany.mockResolvedValue([{ id: 'e1' }])
      db.payment_schedule.findMany.mockResolvedValue([{ id: 'p1' }])

      const result = await service.findMonth('2026-11')

      expect(db.finance_monthly_summary.findUnique).toHaveBeenCalledWith({ where: { month: new Date('2026-11-01') } })
      expect(db.expense.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { deleted_at: null, incurred_on: { gte: new Date('2026-11-01'), lt: new Date('2026-12-01') } } }),
      )
      expect(db.payment_schedule.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: expect.objectContaining({ status: 'scheduled', deleted_at: null }) }),
      )
      expect(result).toMatchObject({ expenses: [{ id: 'e1' }], upcoming_payments: [{ id: 'p1' }] })
    })

    it('throws FINANCE_SUMMARY_NOT_FOUND for a month never recomputed', async () => {
      db.finance_monthly_summary.findUnique.mockResolvedValue(null)

      const error = await service.findMonth('2026-11').catch((e: unknown) => e)

      expect(error).toBeInstanceOf(NotFoundException)
      expect((error as NotFoundException).getResponse()).toMatchObject({ error: { code: 'FINANCE_SUMMARY_NOT_FOUND' } })
    })
  })

  describe('recomputeRange', () => {
    it('rebuilds every month from `from` to `to`, oldest first', async () => {
      db.expense.groupBy.mockResolvedValue([])
      db.finance_monthly_summary.upsert.mockImplementation(({ where }: { where: { month: Date } }) => Promise.resolve(where))

      await service.recomputeRange('2026-11', '2027-01')

      expect(db.finance_monthly_summary.upsert.mock.calls.map(([args]) => (args as { where: { month: Date } }).where.month)).toEqual([
        new Date('2026-11-01'),
        new Date('2026-12-01'),
        new Date('2027-01-01'),
      ])
    })

    it('refuses a backwards range and one longer than 36 months', async () => {
      await expect(service.recomputeRange('2026-10', '2026-06')).rejects.toBeInstanceOf(BadRequestException)
      await expect(service.recomputeRange('2020-01', '2026-12')).rejects.toBeInstanceOf(BadRequestException)
      expect(db.finance_monthly_summary.upsert).not.toHaveBeenCalled()
    })
  })
})
