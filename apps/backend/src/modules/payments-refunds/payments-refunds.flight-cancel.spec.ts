import { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { PaymentsRefundsService } from './payments-refunds.service'
import { InMemoryRefundRepository } from './refund.repository'
import type { CardRefundPort } from './card-refund.port'
import type { BookingInfo, FlightCancellation, PaidOnFlight } from './refund.types'

// The service imports the audit writer, which imports DbService; the tests need neither a database nor Clerk.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const FLIGHT = 'flight-1'

function booking(paymentId: string, reference: string): BookingInfo {
  return {
    reference,
    customer_id: 'customer-1',
    payment_id: paymentId,
    currency: 'USD',
    total: 300,
    card_brand: 'Visa',
    card_last4: '4242',
  }
}

function paid(paymentId: string, reference: string, lines: [string, number][]): PaidOnFlight {
  return {
    booking: booking(paymentId, reference),
    lines: lines.map(([id, remaining]) => ({ payment_line_id: id, description: `Fare ${id}`, remaining })),
  }
}

function event(id: string, seq: number, flightId = FLIGHT): FlightCancellation {
  return { event_id: id, flight_id: flightId, seq }
}

function setup(port?: Partial<CardRefundPort>) {
  const repo = new InMemoryRefundRepository()
  const audit = { resolveActor: jest.fn(), tryWrite: jest.fn().mockResolvedValue(true) }
  const cardPort: CardRefundPort | undefined = port
    ? {
        refundToCard: jest.fn().mockResolvedValue({ status: 'pending', provider_refund_id: 're_1', failure_code: null }),
        recordRefundSucceeded: jest.fn().mockResolvedValue({ credit_note_number: 'CN-1' }),
        recordRefundFailed: jest.fn().mockResolvedValue(undefined),
        ...port,
      }
    : undefined
  const svc = new PaymentsRefundsService(repo, new SimulationClock(), audit as unknown as AuditService, cardPort)
  return { repo, svc, cardPort }
}

describe('PaymentsRefundsService — the airline cancels a flight (flight.cancelled, resolution refund)', () => {
  it('makes one refund per payment, split across its lines, for 100% of what is left, with no fee', async () => {
    const { repo, svc } = setup()
    repo.paidOnFlight.set(FLIGHT, [
      paid('pay-a', 'AAA111', [
        ['l1', 120.5],
        ['l2', 30.25],
      ]),
      paid('pay-b', 'BBB222', [['l3', 99]]),
    ])

    const result = await svc.handleFlightCancelled(event('ev-1', 1))

    expect(result.refunds).toBe(2)
    const refunds = await repo.listRefunds()
    const a = refunds.find((refund) => refund.payment_id === 'pay-a')!
    expect(a).toMatchObject({
      reason: 'flight_cancelled',
      method: 'original',
      amount: 150.75,
      fee_withheld: 0,
      source_key: 'flight_cancelled:ev-1:pay-a',
    })
    expect(a.lines).toEqual([
      { payment_line_id: 'l1', amount: 120.5 },
      { payment_line_id: 'l2', amount: 30.25 },
    ])
    expect(refunds.find((refund) => refund.payment_id === 'pay-b')?.amount).toBe(99)
  })

  it('does nothing the second time the same event arrives', async () => {
    const { repo, svc } = setup()
    repo.paidOnFlight.set(FLIGHT, [paid('pay-a', 'AAA111', [['l1', 100]])])

    expect((await svc.handleFlightCancelled(event('ev-1', 1))).refunds).toBe(1)
    expect((await svc.handleFlightCancelled(event('ev-1', 1))).refunds).toBe(0)
    expect(await repo.listRefunds()).toHaveLength(1)
  })

  it('asks the card once per refund, and a replay does not ask again', async () => {
    const { repo, svc, cardPort } = setup({})
    repo.paidOnFlight.set(FLIGHT, [paid('pay-a', 'AAA111', [['l1', 100]]), paid('pay-b', 'BBB222', [['l2', 40]])])

    await svc.handleFlightCancelled(event('ev-1', 1))
    await svc.handleFlightCancelled(event('ev-1', 1))

    expect(cardPort!.refundToCard).toHaveBeenCalledTimes(2)
    expect(cardPort!.refundToCard).toHaveBeenCalledWith(expect.objectContaining({ payment_id: 'pay-a', amount: 100 }))
  })

  it('keeps the other payments going when one card refund throws, and leaves that refund processing', async () => {
    const refundToCard = jest
      .fn()
      .mockRejectedValueOnce(new Error('stripe down'))
      .mockResolvedValue({ status: 'pending', provider_refund_id: 're_2', failure_code: null })
    const { repo, svc } = setup({ refundToCard })
    repo.paidOnFlight.set(FLIGHT, [paid('pay-a', 'AAA111', [['l1', 100]]), paid('pay-b', 'BBB222', [['l2', 40]])])

    const result = await svc.handleFlightCancelled(event('ev-1', 1))

    expect(result.refunds).toBe(2)
    expect(refundToCard).toHaveBeenCalledTimes(2)
    const statuses = (await repo.listRefunds()).map((refund) => refund.status)
    expect(statuses).toEqual(['processing', 'processing'])
  })

  it('only refunds a payment that still has money on the flight, so a paid-out one is skipped by the repository', async () => {
    const { repo, svc } = setup()
    repo.paidOnFlight.set(FLIGHT, [])

    expect((await svc.handleFlightCancelled(event('ev-1', 1))).refunds).toBe(0)
    expect(await repo.listRefunds()).toHaveLength(0)
    /* The event still counts as handled: it had nothing to refund. */
    expect(repo.handledEvents.has('ev-1')).toBe(true)
  })

  it('catches up on every unhandled cancellation in seq order, and then finds nothing left', async () => {
    const { repo, svc } = setup()
    repo.cancellations.push(event('ev-late', 9, 'flight-2'), event('ev-early', 2, 'flight-1'))
    repo.paidOnFlight.set('flight-1', [paid('pay-a', 'AAA111', [['l1', 10]])])
    repo.paidOnFlight.set('flight-2', [paid('pay-b', 'BBB222', [['l2', 20]])])
    const order: string[] = []
    const handle = svc.handleFlightCancelled.bind(svc)
    jest.spyOn(svc, 'handleFlightCancelled').mockImplementation((e) => {
      order.push(e.event_id)
      return handle(e)
    })

    expect(await svc.catchUpFlightCancellations()).toBe(2)
    expect(order).toEqual(['ev-early', 'ev-late'])
    expect(await svc.catchUpFlightCancellations()).toBe(0)
  })

  it('leaves an event without a receipt when it fails, so the next pass tries it again', async () => {
    const { repo, svc } = setup()
    repo.cancellations.push(event('ev-1', 1))
    jest.spyOn(repo, 'listPaidLinesOnFlight').mockRejectedValueOnce(new Error('db down'))

    expect(await svc.catchUpFlightCancellations()).toBe(0)
    expect(repo.handledEvents.has('ev-1')).toBe(false)

    repo.paidOnFlight.set(FLIGHT, [paid('pay-a', 'AAA111', [['l1', 10]])])
    expect(await svc.catchUpFlightCancellations()).toBe(1)
  })

  describe('a payment a voucher helped pay', () => {
    function withVoucher(payment: PaidOnFlight, amountTotal: number, voucherAmount: number): PaidOnFlight {
      return { ...payment, amount_total: amountTotal, voucher_amount: voucherAmount }
    }

    it('sends only the card share back to the card and returns the voucher share as a new voucher', async () => {
      const { repo, svc, cardPort } = setup({})
      // A 300 payment of which a voucher paid 75: the whole 300 is refunded, 225 to the card and 75 as a voucher.
      repo.paidOnFlight.set(FLIGHT, [withVoucher(paid('pay-a', 'AAA111', [['l1', 300]]), 300, 75)])

      await svc.handleFlightCancelled(event('ev-1', 1))

      const [refund] = await repo.listRefunds()
      expect(refund).toMatchObject({ amount: 300, voucher_amount: 75, status: 'processing' })
      expect(cardPort!.refundToCard).toHaveBeenCalledWith(expect.objectContaining({ payment_id: 'pay-a', amount: 225 }))
      const vouchers = await repo.listVouchers()
      expect(vouchers).toHaveLength(1)
      expect(vouchers[0]).toMatchObject({ amount: 75, currency: 'USD', customer_id: 'customer-1', refund_id: refund.id, status: 'active' })
      expect(refund.context.voucher_code).toBe(vouchers[0].code)
    })

    it('settles a payment the voucher paid in full without asking the card, and reverses the payment', async () => {
      const { repo, svc, cardPort } = setup({})
      // The payment took 120 in all, so a refund of 120 leaves nothing on it.
      jest.spyOn(repo, 'findBooking').mockResolvedValue({ ...booking('pay-a', 'AAA111'), total: 120 })
      repo.paidOnFlight.set(FLIGHT, [withVoucher(paid('pay-a', 'AAA111', [['l1', 120]]), 120, 120)])

      await svc.handleFlightCancelled(event('ev-1', 1))

      expect(cardPort!.refundToCard).not.toHaveBeenCalled()
      const [refund] = await repo.listRefunds()
      expect(refund).toMatchObject({ amount: 120, voucher_amount: 120, status: 'succeeded' })
      expect(refund.completed_at).not.toBeNull()
      expect(refund.context.credit_note_number).toBe('CN-1')
      expect(cardPort!.recordRefundSucceeded).toHaveBeenCalledWith(
        expect.objectContaining({ payment_id: 'pay-a', refund_id: refund.id, amount: 120, fully_refunded: true }),
      )
      expect(await repo.listVouchers()).toEqual([expect.objectContaining({ amount: 120, refund_id: refund.id })])
    })

    it('issues no voucher for a payment no voucher helped pay, and a replay issues none again', async () => {
      const { repo, svc } = setup({})
      repo.paidOnFlight.set(FLIGHT, [
        withVoucher(paid('pay-a', 'AAA111', [['l1', 100]]), 100, 0),
        withVoucher(paid('pay-b', 'BBB222', [['l2', 100]]), 100, 40),
      ])

      await svc.handleFlightCancelled(event('ev-1', 1))
      await svc.handleFlightCancelled(event('ev-1', 1))

      const vouchers = await repo.listVouchers()
      expect(vouchers).toHaveLength(1)
      expect(vouchers[0].amount).toBe(40)
    })
  })
})
