import { ConflictException } from '@nestjs/common'
import { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { PaymentsRefundsService } from './payments-refunds.service'
import { buildSeedRefunds, buildSeedVouchers, InMemoryRefundRepository, seedRepository } from './refund.repository'
import { RefundDecisionDto } from './dto/refund-action.dto'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

/** REF-0121 is a customer's request waiting in the queue. Here it is tied to a fare line, as a real fare request is. */
async function setup(couponId: string | null = 'coupon-1') {
  const repo = new InMemoryRefundRepository()
  const clock = new SimulationClock()
  await seedRepository(repo, buildSeedRefunds(clock.now()), buildSeedVouchers(clock.now()))
  const audit = {
    resolveActor: jest.fn().mockResolvedValue({ type: 'staff', id: 'staff-1', role: 'admin' }),
    tryWrite: jest.fn().mockResolvedValue(true),
  }
  const svc = new PaymentsRefundsService(repo, clock, audit as unknown as AuditService)
  const request = (await repo.findRefundByReference('REF-0121'))!
  request.payment_line_id = 'line-1'
  const findTicketCoupon = jest.spyOn(repo, 'findTicketCoupon').mockResolvedValue(couponId)
  const canceller = jest.fn().mockResolvedValue(undefined)
  svc.registerBookingCanceller(canceller)
  return { repo, svc, request, canceller, findTicketCoupon }
}

const decision = (value: RefundDecisionDto['decision'], reason = 'Customer cannot travel') =>
  Object.assign(new RefundDecisionDto(), { decision: value, reason })

describe('approving a refund of a fare cancels the booking', () => {
  it.each(['approve_voucher', 'approve_card'] as const)('asks Feature 3 to cancel it on %s, naming the refunded coupon', async (value) => {
    const { svc, request, canceller, findTicketCoupon } = await setup()

    await svc.decide('REF-0121', 'staff-1', decision(value))

    expect(findTicketCoupon).toHaveBeenCalledWith('line-1')
    expect(canceller).toHaveBeenCalledWith({
      reference: request.context.booking_reference,
      couponId: 'coupon-1',
      actorId: 'staff-1',
      reason: 'Customer cannot travel',
    })
  })

  it('cancels before the approval is saved, and leaves the refund waiting when the booking cannot be cancelled', async () => {
    const { svc, repo, canceller } = await setup()
    canceller.mockRejectedValueOnce(new ConflictException('A passenger has checked in'))

    await expect(svc.decide('REF-0121', 'staff-1', decision('approve_voucher'))).rejects.toBeInstanceOf(ConflictException)

    const after = (await repo.findRefundByReference('REF-0121'))!
    expect(after.status).toBe('requested')
    expect(after.context.voucher_code).toBeNull()
  })

  it('leaves the booking alone on a rejection', async () => {
    const { svc, canceller } = await setup()

    await svc.decide('REF-0121', 'staff-1', decision('reject', 'Not eligible'))

    expect(canceller).not.toHaveBeenCalled()
  })

  it('leaves the booking alone for a line that is not a fare (baggage, seat, insurance)', async () => {
    const { svc, canceller } = await setup(null)

    const detail = await svc.decide('REF-0121', 'staff-1', decision('approve_voucher'))

    expect(canceller).not.toHaveBeenCalled()
    expect(detail.status).toBeDefined()
  })
})
