import { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import type { CompensationPayout } from '@backend/modules/customer-service/compensation-payer'
import { PaymentsRefundsService } from './payments-refunds.service'
import { InMemoryRefundRepository } from './refund.repository'
import type { CardRefundPort } from './card-refund.port'
import type { BookingInfo } from './refund.types'

// The service imports the audit writer, which imports DbService; the tests need neither a database nor Clerk.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const PAYMENT = '11111111-1111-4111-8111-111111111111'
const CUSTOMER = 'customer-1'
const DECISION = '22222222-2222-4222-8222-222222222222'

function booking(total: number): BookingInfo {
  return { reference: 'K7QF2M', customer_id: CUSTOMER, payment_id: PAYMENT, currency: 'USD', total, card_brand: 'Visa', card_last4: '4242' }
}

function payout(over: Partial<CompensationPayout> = {}): CompensationPayout {
  return {
    caseCompensationId: DECISION,
    type: 'voucher',
    amount: 40,
    reason: 'Delay over 3 hours',
    customerId: CUSTOMER,
    bookingReference: 'K7QF2M',
    decidedByUserId: 'user-supervisor',
    ...over,
  }
}

function setup(options: { total?: number; port?: boolean } = {}) {
  const repo = new InMemoryRefundRepository()
  jest.spyOn(repo, 'findBooking').mockResolvedValue(booking(options.total ?? 100))
  const port: jest.Mocked<CardRefundPort> = {
    refundToCard: jest.fn().mockResolvedValue({ status: 'succeeded', provider_refund_id: 're_1', failure_code: null }),
    recordRefundSucceeded: jest.fn().mockResolvedValue({ credit_note_number: 'CN-TEST0001' }),
    recordRefundFailed: jest.fn().mockResolvedValue(undefined),
  }
  const audit = {
    resolveActor: jest.fn().mockResolvedValue({ type: 'staff', id: 'staff-1', role: 'admin' }),
    tryWrite: jest.fn().mockResolvedValue(true),
  }
  const svc = new PaymentsRefundsService(
    repo,
    new SimulationClock(),
    audit as unknown as AuditService,
    options.port === false ? undefined : port,
  )
  const settled = jest.fn().mockResolvedValue(true)
  svc.onCaseCompensationSettled(settled)
  return { repo, svc, port, settled }
}

describe('PaymentsRefundsService — paying a Feature 13 compensation decision', () => {
  it('pays a voucher decision with a voucher tied to the decision, not to a refund', async () => {
    const { svc, repo } = setup()
    const result = await svc.payCaseCompensation(payout())

    const vouchers = await repo.listVouchers()
    expect(vouchers).toHaveLength(1)
    expect(vouchers[0]).toMatchObject({ customer_id: CUSTOMER, amount: 40, case_compensation_id: DECISION, refund_id: null })
    expect(result).toEqual({ status: 'paid', payoutRef: vouchers[0].code })
    expect(await repo.listRefunds()).toHaveLength(0)
  })

  it('answers with the first payout when the same decision is asked again', async () => {
    const { svc, repo } = setup()
    const first = await svc.payCaseCompensation(payout())
    await expect(svc.payCaseCompensation(payout())).resolves.toEqual(first)
    expect(await repo.listVouchers()).toHaveLength(1)
  })

  it('a retry of a refund decision finds its refund on the decision link and never pays it to the card twice', async () => {
    const { svc, repo, port } = setup()
    port.refundToCard.mockResolvedValue({ status: 'pending', provider_refund_id: 're_1', failure_code: null })
    await svc.payCaseCompensation(payout({ type: 'refund' }))
    const list = jest.spyOn(repo, 'listRefunds')
    const byLink = jest.spyOn(repo, 'findRefundByCaseCompensation')

    await expect(svc.payCaseCompensation(payout({ type: 'refund' }))).resolves.toEqual({ status: 'pending' })
    expect(byLink).toHaveBeenCalledWith(DECISION)
    // The look-up is the unique link, not the capped refund list, so a busy table cannot hide the first payout.
    expect(list).not.toHaveBeenCalled()
    expect(port.refundToCard).toHaveBeenCalledTimes(1)
    expect((await repo.listRefunds()).filter((refund) => refund.case_compensation_id === DECISION)).toHaveLength(1)
  })

  it('a decision raced by a second call answers what the first one paid', async () => {
    const { svc, repo } = setup()
    const first = await svc.payCaseCompensation(payout())
    // The second call misses the voucher on its first look, then hits the unique index on insert.
    jest.spyOn(repo, 'findVoucherByCaseCompensation').mockResolvedValueOnce(undefined)
    jest.spyOn(repo, 'insertVoucher').mockRejectedValueOnce(Object.assign(new Error('Unique constraint failed'), { code: 'P2002' }))
    await expect(svc.payCaseCompensation(payout())).resolves.toEqual(first)
    expect(await repo.listVouchers()).toHaveLength(1)
  })

  it('cannot give a voucher to a case with no customer account', async () => {
    const { svc, repo } = setup()
    await expect(svc.payCaseCompensation(payout({ customerId: null }))).resolves.toEqual({
      status: 'failed',
      failureReason: 'NO_CUSTOMER_ACCOUNT',
    })
    expect(await repo.listVouchers()).toHaveLength(0)
  })

  it('pays a refund decision back to the card as a compensation refund on the booking, and reports it', async () => {
    const { svc, repo, port, settled } = setup()
    const result = await svc.payCaseCompensation(payout({ type: 'refund' }))

    const [refund] = await repo.listRefunds()
    expect(refund).toMatchObject({
      reason: 'compensation',
      method: 'original',
      payment_id: PAYMENT,
      case_compensation_id: DECISION,
      source_key: `compensation:${DECISION}`,
      status: 'succeeded',
    })
    expect(port.refundToCard).toHaveBeenCalledWith({ payment_id: PAYMENT, refund_id: refund.id, amount: 40 })
    expect(result).toEqual({ status: 'paid', payoutRef: refund.reference })
    expect(settled).toHaveBeenCalledWith(DECISION, { status: 'paid', payoutRef: refund.reference })
  })

  it('answers pending while the provider works, and reports the end when its webhook arrives', async () => {
    const { svc, repo, port, settled } = setup()
    port.refundToCard.mockResolvedValue({ status: 'pending', provider_refund_id: 're_1', failure_code: null })

    await expect(svc.payCaseCompensation(payout({ type: 'refund' }))).resolves.toEqual({ status: 'pending' })
    expect(settled).not.toHaveBeenCalled()

    const [refund] = await repo.listRefunds()
    await svc.settleFromProvider({ refund_id: refund.id, provider_refund_id: 're_1', outcome: 'failed', failure_code: 'expired_card' })
    expect(settled).toHaveBeenCalledWith(DECISION, { status: 'failed', failureReason: 'expired_card' })
  })

  it('refuses a refund above what the payment still holds, so the supervisor decides on a voucher', async () => {
    const { svc, repo, port } = setup({ total: 30 })
    await expect(svc.payCaseCompensation(payout({ type: 'refund' }))).resolves.toEqual({
      status: 'failed',
      failureReason: 'REFUND_EXCEEDS_PAID',
    })
    expect(await repo.listRefunds()).toHaveLength(0)
    expect(port.refundToCard).not.toHaveBeenCalled()
  })

  it('cannot refund a case with no paid booking', async () => {
    const { svc, repo } = setup()
    jest.spyOn(repo, 'findBooking').mockResolvedValue(undefined)
    await expect(svc.payCaseCompensation(payout({ type: 'refund', bookingReference: null }))).resolves.toEqual({
      status: 'failed',
      failureReason: 'NO_PAYMENT_TO_REFUND',
    })
  })
})
