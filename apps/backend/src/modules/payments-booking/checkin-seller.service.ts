import { Injectable } from '@nestjs/common'
import { CheckInService } from '@backend/modules/checkin-boarding/checkin.service'
import { CounterService } from '@backend/modules/checkin-boarding/counter.service'
import { PaymentsCheckoutService } from '@backend/modules/payments-checkout/payments-checkout.service'
import type { PaymentRecord } from '@backend/modules/payments-checkout/payment.types'

const SEAT = /^seat_assignment:(.+)$/
const BAGS = /^check_in:([^:]+):bags:\d+$/

/**
 * The seller's side of a check-in fee (source feature 6). Feature 6 owns the seat hold and the bags; Feature 5 owns the
 * money. Once the card is authorised, 5a asks feature 6 through its own services whether the purchase is still for sale:
 *
 * - **A seat** (`seat_assignment:<lock id>`): the hold becomes the passenger's seat with the payment on it, while the
 *   hold is live (`CheckInService.seatFeePaid`).
 * - **Excess baggage** (`check_in:<id>:bags:<n>`): the bags on the payment's lines are marked paid, if each still owes
 *   exactly its line (`CounterService.excessFeePaid`).
 *
 * A yes captures the card, a no voids it: nothing is charged for a seat or a bag that is not sold. There is no release:
 * a seat payment ends with its hold, and an unpaid bag simply stays unpaid.
 */
@Injectable()
export class CheckinSellerService {
  constructor(
    private readonly payments: PaymentsCheckoutService,
    private readonly checkins: CheckInService,
    private readonly counter: CounterService,
  ) {
    this.payments.registerSellerConfirmation(6, (payment) => this.confirm(payment))
  }

  async confirm(payment: PaymentRecord): Promise<boolean> {
    const lockId = SEAT.exec(payment.purchase_ref)?.[1]
    if (lockId) return this.checkins.seatFeePaid(lockId, payment.id)
    const checkInId = BAGS.exec(payment.purchase_ref)?.[1]
    if (checkInId) {
      return this.counter.excessFeePaid(
        checkInId,
        payment.id,
        payment.lines.map((line) => ({ sourceRef: line.source_ref, amount: line.amount })),
      )
    }
    return false
  }
}
