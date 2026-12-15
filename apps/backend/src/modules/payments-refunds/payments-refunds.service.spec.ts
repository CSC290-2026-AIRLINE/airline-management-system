import { ConflictException, NotFoundException } from '@nestjs/common'
import { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { PaymentsRefundsService } from './payments-refunds.service'
import { buildSeedRefunds, buildSeedVouchers, InMemoryRefundRepository, seedRepository } from './refund.repository'
import { CreateRefundRequestDto, IssueCompensationDto, RefundDecisionDto } from './dto/refund-action.dto'
import { DEMO_CUSTOMER_ID } from './mock-refund-state'

// The service imports the audit writer, which imports DbService. The service only uses Prisma as types, so mocking
// DbService is enough — no database and no Clerk.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const USER = 'user_customer'
const STAFF = 'staff-1'

async function makeService() {
  const repo = new InMemoryRefundRepository()
  const clock = new SimulationClock()
  const now = clock.now()
  await seedRepository(repo, buildSeedRefunds(now), buildSeedVouchers(now))
  const audit = {
    resolveActor: jest.fn().mockResolvedValue({ type: 'staff', id: STAFF, role: 'admin' }),
    tryWrite: jest.fn().mockResolvedValue(true),
  }
  const svc = new PaymentsRefundsService(repo, clock, audit as unknown as AuditService)
  return { repo, clock, svc, audit }
}

function decision(decision: RefundDecisionDto['decision'], reason = 'Approved.'): RefundDecisionDto {
  return Object.assign(new RefundDecisionDto(), { decision, reason })
}

function compensation(overrides: Partial<IssueCompensationDto> = {}): IssueCompensationDto {
  return Object.assign(new IssueCompensationDto(), {
    booking_reference: 'M3XP9D',
    kind: 'voucher',
    amount: 40,
    reason: 'Delay over 3 hours on FY102',
    ...overrides,
  })
}

describe('PaymentsRefundsService — a card refund never passes the payment', () => {
  it('refuses a card refund above what the payment still holds, but a voucher is not capped', async () => {
    const { svc } = await makeService()

    await expect(svc.issueCompensation(STAFF, compensation({ kind: 'card_refund', amount: 5000 }))).rejects.toThrow(/at most/)
    const voucher = await svc.issueCompensation(STAFF, compensation({ kind: 'voucher', amount: 5000 }))
    expect(voucher.value).toBe(5000)
    const card = await svc.issueCompensation(STAFF, compensation({ kind: 'card_refund', amount: 100 }))
    expect(card.status_label).toBe('Paying to card')
  })
})

describe('PaymentsRefundsService — the staff queue', () => {
  it('counts the tabs the way the frames do: three to review, two done', async () => {
    const { svc } = await makeService()
    const queue = await svc.listQueue({})

    expect(queue.counts).toEqual({ all: 5, needs_review: 3, done: 2 })
    expect(queue.items.map((row) => row.reference)).toEqual(expect.arrayContaining(['REF-0121', 'REF-0122', 'REF-0123']))
  })

  it('keeps compensation and old refunds out of the queue', async () => {
    const { svc } = await makeService()
    const references = (await svc.listQueue({})).items.map((row) => row.reference)

    expect(references).not.toContain('REF-0090')
    expect(references).not.toContain('REF-0127')
    expect(references).not.toContain('REF-0131')
  })

  it('filters by tab and by search', async () => {
    const { svc } = await makeService()

    const review = await svc.listQueue({ tab: 'needs_review' })
    expect(review.items.every((row) => row.status_label === 'Needs review')).toBe(true)

    const done = await svc.listQueue({ tab: 'done' })
    expect(done.items.map((row) => row.status_label).sort()).toEqual(['Refunded', 'Voucher issued'])

    const found = await svc.listQueue({ search: 'k7qf2m' })
    expect(found.items.map((row) => row.reference).sort()).toEqual(['REF-0113', 'REF-0121'])
  })

  it('calls a refund the fare rules do not allow "Outside fare rules"', async () => {
    const { svc } = await makeService()
    const row = (await svc.listQueue({})).items.find((item) => item.reference === 'REF-0122')

    expect(row?.source_label).toBe('Outside fare rules')
  })

  it('finds a refund by its reference as well as its id', async () => {
    const { svc } = await makeService()
    const byReference = await svc.getStaffRefund('REF-0122')
    const byId = await svc.getStaffRefund(byReference.id)

    expect(byId.reference).toBe('REF-0122')
    expect(byReference.needs_override).toBe(true)
    expect(byReference.item).toBe('Fare · 1 adult · FY214')
    await expect(svc.getStaffRefund('REF-9999')).rejects.toBeInstanceOf(NotFoundException)
  })
})

describe('PaymentsRefundsService.decide', () => {
  it('approves to the card: the refund is paying out and the audit trail has the reason', async () => {
    const { svc, audit } = await makeService()
    const detail = await svc.decide('REF-0121', STAFF, decision('approve_card', 'Approved.'))

    expect(detail.status).toBe('processing')
    expect(detail.status_label).toBe('Paying to card')
    expect(detail.provider_refund_id).toBe('RF-0121')
    expect(detail.decision).toMatchObject({ decided_by: STAFF, note: 'Approved.', override: false })
    expect(audit.tryWrite).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'status_change', entityType: 'refund', reason: 'Approved.', sourceFeature: '5' }),
    )
  })

  it('approves as a voucher: the refund is done and a voucher exists', async () => {
    const { svc } = await makeService()
    /* REF-0121 is the demo customer's, so the new voucher shows on that customer's page. REF-0122 is another customer's. */
    const detail = await svc.decide('REF-0121', STAFF, decision('approve_voucher', 'Returned as a voucher.'))

    expect(detail.status).toBe('succeeded')
    expect(detail.status_label).toBe('Voucher issued')
    expect(detail.voucher_amount).toBe(45)
    expect(detail.provider_refund_id).toBeNull()
    expect(detail.voucher_code).toMatch(/^VCH-[A-HJ-NP-Z2-9]{5}-[A-HJ-NP-Z2-9]{5}$/)

    const vouchers = await svc.listMyVouchers(USER)
    expect(vouchers.items.some((voucher) => voucher.code === detail.voucher_code && voucher.amount === 45)).toBe(true)
  })

  it('records an override when a refund outside the fare rules is approved, and not when it is rejected', async () => {
    const { svc, audit } = await makeService()
    const approved = await svc.decide('REF-0122', STAFF, decision('approve_card'))
    expect(approved.decision?.override).toBe(true)
    expect(audit.tryWrite).toHaveBeenCalledWith(expect.objectContaining({ after: expect.objectContaining({ override: true }) }))

    const { svc: other } = await makeService()
    const rejected = await other.decide('REF-0122', STAFF, decision('reject', 'Non-refundable fare.'))
    expect(rejected.decision?.override).toBe(false)
  })

  it('rejects with the reason the customer is sent', async () => {
    const { svc } = await makeService()
    const detail = await svc.decide('REF-0121', STAFF, decision('reject', 'Baggage was already used.'))
    const mine = await svc.getMyRefund(USER, 'REF-0121')

    expect(detail.status).toBe('rejected')
    expect(mine.tab).toBe('rejected')
    expect(mine.outcome_note).toBe('Baggage was already used.')
  })

  it('refuses to decide a refund twice, and refuses a compensation', async () => {
    const { svc } = await makeService()
    await svc.decide('REF-0121', STAFF, decision('approve_card'))

    await expect(svc.decide('REF-0121', STAFF, decision('reject', 'No.'))).rejects.toBeInstanceOf(ConflictException)
    await expect(svc.decide('REF-0113', STAFF, decision('reject', 'No.'))).rejects.toBeInstanceOf(ConflictException)
    await expect(svc.decide('REF-0131', STAFF, decision('reject', 'No.'))).rejects.toBeInstanceOf(ConflictException)
  })
})

describe('PaymentsRefundsService — the customer', () => {
  it('counts My refunds the way the frames do', async () => {
    const { svc } = await makeService()
    const mine = await svc.listMyRefunds(USER, {})

    expect(mine.counts).toEqual({ all: 4, in_progress: 1, refunded: 2, rejected: 1 })
    expect(mine.items.map((row) => row.status_label).sort()).toEqual([
      'Awaiting review',
      'Refunded to card',
      'Reissued as voucher',
      'Rejected',
    ])
  })

  it('words each outcome the way the frames do', async () => {
    const { svc } = await makeService()
    const byReference = async (reference: string) => svc.getMyRefund(USER, reference)

    expect((await byReference('REF-0121')).outcome_note).toBe('Staff are reviewing this request. You will get an email when it is decided.')
    expect((await byReference('REF-0113')).outcome_note).toBe(
      'Credited to Visa ending 4242. Reference RF-0113. It can take 5–10 working days to appear on your statement.',
    )
    expect((await byReference('REF-0113')).credit_note_number).toBe('CRN-0007')
    expect((await byReference('REF-0098')).outcome_note).toBe('Issued as a single-use voucher you can use at checkout.')
    expect((await byReference('REF-0090')).outcome_note).toContain('upgrade was already used')
  })

  it('queues a new request and refuses the same request twice', async () => {
    const { svc } = await makeService()
    const request = { booking_reference: 'K7QF2M', item: 'Seat 12A', amount: 18, reason: 'Wrong seat.' }
    const created = await svc.requestRefund(USER, Object.assign(new CreateRefundRequestDto(), request))

    expect(created.status_label).toBe('Awaiting review')
    expect(created.reference).toBe('REF-0132')
    expect((await svc.listQueue({})).counts.needs_review).toBe(4)

    await expect(svc.requestRefund(USER, Object.assign(new CreateRefundRequestDto(), request))).rejects.toBeInstanceOf(ConflictException)
  })

  it('refuses a request for a booking the mock does not know, or one that is not the customer’s', async () => {
    const { svc } = await makeService()

    await expect(
      svc.requestRefund(
        USER,
        Object.assign(new CreateRefundRequestDto(), { booking_reference: 'R5NH7C', item: 'Seat', amount: 5, reason: 'x' }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException)
    await expect(
      svc.requestRefund(
        USER,
        Object.assign(new CreateRefundRequestDto(), { booking_reference: 'ZZZZZZ', item: 'Seat', amount: 5, reason: 'x' }),
      ),
    ).rejects.toBeInstanceOf(NotFoundException)
  })

  it('refuses an amount above what is left on the line, and a line that is not on the payment', async () => {
    const { svc } = await makeService()
    const ask = (item: string, amount: number) =>
      svc.requestRefund(USER, Object.assign(new CreateRefundRequestDto(), { booking_reference: 'K7QF2M', item, amount, reason: 'x' }))

    await expect(ask('Seat 12A', 19)).rejects.toThrow(/at most 18.00 THB/)
    await expect(ask('Business lounge', 10)).rejects.toBeInstanceOf(NotFoundException)
  })

  it('lists what the customer can ask money back on', async () => {
    const { svc } = await makeService()
    const refundable = await svc.listMyRefundable(USER)

    expect(refundable.items.map((payment) => payment.booking_reference)).toContain('K7QF2M')
    expect(refundable.items.find((payment) => payment.booking_reference === 'K7QF2M')?.lines).toEqual(
      expect.arrayContaining([
        {
          description: 'Seat 12A',
          amount: 18,
          remaining: 18,
          fare_rule: 'inside',
          fare_rule_note: expect.any(String),
          fee: 0,
          estimated_return: 18,
        },
      ]),
    )
  })

  it('reads a voucher past its end as expired: not usable, not counted, not voidable', async () => {
    const { svc, repo, clock } = await makeService()
    const soon = (await repo.findVoucherByCode('VCH-3D8A-55TR'))!
    soon.expires_at = new Date(clock.now().getTime() - 1000)

    const vouchers = await svc.listMyVouchers(USER)
    expect(vouchers.usable).toBe(1)
    expect(vouchers.items.find((item) => item.code === 'VCH-3D8A-55TR')).toMatchObject({
      status: 'expired',
      status_label: 'Expired',
      expires_in_days: null,
    })
    const history = await svc.listCompensation({ filter: 'vouchers' })
    expect(history.items.find((entry) => entry.reference === 'VCH-3D8A-55TR')).toMatchObject({ status_label: 'Expired', can_void: false })
    await expect(svc.voidVoucher('VCH-3D8A-55TR', STAFF, {})).rejects.toBeInstanceOf(ConflictException)
  })

  it('lists the vouchers, usable ones first, and marks the one that ends soon', async () => {
    const { svc } = await makeService()
    const vouchers = await svc.listMyVouchers(USER)

    expect(vouchers.total).toBe(3)
    expect(vouchers.usable).toBe(2)
    expect(vouchers.items[vouchers.items.length - 1]).toMatchObject({
      code: 'VCH-1B6E-20WK',
      status_label: 'Redeemed',
      used_on: 'Used on booking M3XP9D',
    })
    const ending = vouchers.items.find((voucher) => voucher.code === 'VCH-3D8A-55TR')
    expect(ending).toMatchObject({ status_label: 'Expiring', expires_in_days: 9 })
  })
})

describe('PaymentsRefundsService — compensation and vouchers', () => {
  it('counts the history the way the frames do: five, three vouchers and two card refunds', async () => {
    const { svc } = await makeService()
    const history = await svc.listCompensation({})

    expect(history.counts).toEqual({ all: 5, vouchers: 3, card_refunds: 2 })
    const paying = history.items.find((entry) => entry.reference === 'RF-0131')
    expect(paying).toMatchObject({ kind: 'card_refund', status_label: 'Paying to card', can_void: false, value: 25 })
    expect(history.items.find((entry) => entry.reference === 'RF-0127')?.status_label).toBe('Refunded')
  })

  it('filters the chips', async () => {
    const { svc } = await makeService()

    expect((await svc.listCompensation({ filter: 'vouchers' })).items.every((entry) => entry.kind === 'voucher')).toBe(true)
    expect((await svc.listCompensation({ filter: 'card_refunds' })).total).toBe(2)
  })

  it('issues a voucher to a booking and writes the audit row', async () => {
    const { svc, audit } = await makeService()
    const entry = await svc.issueCompensation(STAFF, compensation())

    expect(entry).toMatchObject({ kind: 'voucher', value: 40, booking_reference: 'M3XP9D', status_label: 'Active', can_void: true })
    expect(entry.reference).toMatch(/^VCH-/)
    expect((await svc.listCompensation({})).counts).toEqual({ all: 6, vouchers: 4, card_refunds: 2 })
    expect(audit.tryWrite).toHaveBeenCalledWith(expect.objectContaining({ action: 'create', reason: 'Delay over 3 hours on FY102' }))
  })

  it('issues a card refund that cannot be voided', async () => {
    const { svc } = await makeService()
    const entry = await svc.issueCompensation(STAFF, compensation({ kind: 'card_refund', amount: 25, booking_reference: 'F6RW9K' }))

    expect(entry).toMatchObject({ kind: 'card_refund', status_label: 'Paying to card', can_void: false })
    await expect(svc.voidVoucher(entry.id, STAFF, {})).rejects.toBeInstanceOf(NotFoundException)
  })

  it('voids an unused voucher once, and never a used one', async () => {
    const { svc, audit } = await makeService()
    const voided = await svc.voidVoucher('VCH-7K2M-91QD', STAFF, {})

    expect(voided.status_label).toBe('Voided')
    expect(voided.can_void).toBe(false)
    expect(audit.tryWrite).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'status_change', reason: 'Voided by staff', after: { status: 'cancelled' } }),
    )
    await expect(svc.voidVoucher('VCH-7K2M-91QD', STAFF, {})).rejects.toBeInstanceOf(ConflictException)
    await expect(svc.voidVoucher('VCH-1B6E-20WK', STAFF, {})).rejects.toBeInstanceOf(ConflictException)
  })

  it('keeps a voided voucher in the history but not in the customer’s vouchers', async () => {
    const { svc } = await makeService()
    await svc.voidVoucher('VCH-7K2M-91QD', STAFF, { reason: 'Issued by mistake' })

    expect((await svc.listCompensation({})).items.find((entry) => entry.reference === 'VCH-7K2M-91QD')?.status_label).toBe('Voided')
    expect((await svc.listMyVouchers(USER)).items.some((voucher) => voucher.code === 'VCH-7K2M-91QD')).toBe(false)
  })

  it('refuses to issue to a booking it does not know', async () => {
    const { svc } = await makeService()

    await expect(svc.issueCompensation(STAFF, compensation({ booking_reference: 'ZZZZZZ' }))).rejects.toBeInstanceOf(NotFoundException)
  })
})

describe('PaymentsRefundsService — Feature 4 fare rule check on a request', () => {
  const FARE = 'Fare · BKK–CNX · Economy'

  async function makeWithFareRules(fee: jest.Mock | undefined) {
    const { repo, clock, audit } = await makeService()
    const listed = await repo.listRefundable(DEMO_CUSTOMER_ID)
    jest.spyOn(repo, 'listRefundable').mockResolvedValue(
      listed.map((payment) => ({
        ...payment,
        lines: [...payment.lines, { payment_line_id: null, description: FARE, amount: 1200, remaining: 1200, fare_quote_id: 'quote-1' }],
      })),
    )
    const svc = new PaymentsRefundsService(repo, clock, audit as unknown as AuditService, undefined, fee ? { fee } : undefined)
    const ask = (item: string, amount = 10) =>
      svc.requestRefund(USER, Object.assign(new CreateRefundRequestDto(), { booking_reference: 'K7QF2M', item, amount, reason: 'x' }))
    const recordOf = async (reference: string) => (await repo.listRefunds()).find((refund) => refund.reference === reference)!
    const contextOf = async (reference: string) => (await recordOf(reference)).context
    return { svc, audit, ask, recordOf, contextOf }
  }

  it('marks a non-refundable fare as outside the rules, so approving it is an override', async () => {
    const fee = jest.fn().mockResolvedValue({ allowed: false, fee: null, currency: 'THB' })
    const { ask, contextOf, audit } = await makeWithFareRules(fee)

    const created = await ask(FARE)

    expect(fee).toHaveBeenCalledWith('quote-1', 'cancel')
    expect(await contextOf(created.reference)).toMatchObject({
      fare_rule: 'outside',
      fare_rule_label: 'Outside rules (non-refundable fare)',
    })
    /* The check is recorded with the request, so the Prisma repository reads it back. */
    expect(audit.tryWrite).toHaveBeenCalledWith(expect.objectContaining({ after: expect.objectContaining({ fare_rule: 'outside' }) }))
  })

  it('keeps a refundable fare inside the rules and names the cancellation fee', async () => {
    const fee = jest.fn().mockResolvedValue({ allowed: true, fee: 150, currency: 'THB' })
    const { ask, contextOf, recordOf } = await makeWithFareRules(fee)

    const created = await ask(FARE, 1000)

    expect(await contextOf(created.reference)).toMatchObject({ fare_rule: 'inside', fare_rule_note: expect.stringContaining('150.00 THB') })
    expect(await recordOf(created.reference)).toMatchObject({ amount: 850, fee_withheld: 150 })
  })

  it('shows the customer the estimate the fare rules give before they ask', async () => {
    const refundable = jest.fn().mockResolvedValue({ allowed: true, fee: 150, currency: 'THB' })
    const blocked = jest.fn().mockResolvedValue({ allowed: false, fee: null, currency: 'THB' })
    const fareLine = async (fee: jest.Mock) => {
      const { svc } = await makeWithFareRules(fee)
      const list = await svc.listMyRefundable(USER)
      return list.items.find((payment) => payment.booking_reference === 'K7QF2M')!.lines.find((line) => line.description === FARE)
    }

    expect(await fareLine(refundable)).toMatchObject({ fare_rule: 'inside', fee: 150, estimated_return: 1050 })
    expect(await fareLine(blocked)).toMatchObject({ fare_rule: 'outside', fee: 0, estimated_return: 0 })
  })

  it('refuses a request the cancellation fee would swallow whole', async () => {
    const fee = jest.fn().mockResolvedValue({ allowed: true, fee: 150, currency: 'THB' })
    const { ask } = await makeWithFareRules(fee)

    await expect(ask(FARE, 100)).rejects.toThrow(/leaves nothing to refund/)
  })

  it('does not ask Feature 4 about a line with no quote, and lets staff decide when the rules cannot be read', async () => {
    const fee = jest.fn().mockRejectedValue(new Error('Fare quote quote-1 not found'))
    const { ask, contextOf } = await makeWithFareRules(fee)

    const seat = await ask('Seat 12A')
    expect(fee).not.toHaveBeenCalled()
    expect((await contextOf(seat.reference)).fare_rule).toBe('inside')

    const fare = await ask(FARE)
    expect(await contextOf(fare.reference)).toMatchObject({
      fare_rule: 'inside',
      fare_rule_note: expect.stringContaining('could not be read'),
    })
  })
})
