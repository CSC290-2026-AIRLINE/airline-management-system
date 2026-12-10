import { Injectable, Logger } from '@nestjs/common'
import { ScreeningCheckService } from '@backend/modules/screening/screening-check.service'
import type { ScreeningPort, ScreeningRequest, ScreeningResult } from '../contracts'

/** The caller source feature 7 records on the screening run and its audit rows. */
const SOURCE = 'booking_pnr'

/**
 * Feature 7's watchlist screening at booking: one `booking` run per passenger and flight, linked to the booking so the
 * review screen can show it. A match is flagged for security staff in feature 7's queue; feature 7 always answers
 * `clear` at booking, so the purchase is never blocked and the booking is not changed. Feature 7 fails open when it
 * cannot run (and records the skip); a run refused for one passenger or flight is logged and does not stop the others.
 */
@Injectable()
export class F7ScreeningAdapter implements ScreeningPort {
  private readonly logger = new Logger(F7ScreeningAdapter.name)

  constructor(private readonly screening: ScreeningCheckService) {}

  async screen(request: ScreeningRequest): Promise<ScreeningResult> {
    const reasons: string[] = []
    let review = false
    for (const flightId of request.flightIds) {
      for (const passengerId of request.passengerIds) {
        try {
          const result = await this.screening.checkSystem(SOURCE, {
            passengerId,
            flightId,
            pnrId: request.bookingId,
            triggerPoint: 'booking',
          })
          if (result.outcome !== 'clear') review = true
        } catch (error) {
          this.logger.warn(`Screening at booking was refused for booking ${request.bookingId}: ${(error as Error).message}`)
          reasons.push('screening_not_run')
        }
      }
    }
    return { result: review ? 'review' : 'clear', reasons }
  }
}
