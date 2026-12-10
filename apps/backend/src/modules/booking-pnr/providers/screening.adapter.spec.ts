import { BadRequestException } from '@nestjs/common'
import { F7ScreeningAdapter } from './screening.adapter'

// Feature 7's service imports DbService, which loads ESM config modules Jest cannot require; the tests pass a stub.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

function setup() {
  const screening = { checkSystem: jest.fn().mockResolvedValue({ runId: 'run-1', outcome: 'clear' }) }
  return { adapter: new F7ScreeningAdapter(screening as never), screening }
}

describe('F7ScreeningAdapter', () => {
  it('screens every passenger on every flight at the booking trigger point, linked to the booking', async () => {
    const h = setup()

    await expect(h.adapter.screen({ bookingId: 'b-1', passengerIds: ['p1', 'p2'], flightIds: ['f1', 'f2'] })).resolves.toEqual({
      result: 'clear',
      reasons: [],
    })

    expect(h.screening.checkSystem).toHaveBeenCalledTimes(4)
    expect(h.screening.checkSystem).toHaveBeenCalledWith('booking_pnr', {
      passengerId: 'p1',
      flightId: 'f1',
      pnrId: 'b-1',
      triggerPoint: 'booking',
    })
    expect(h.screening.checkSystem).toHaveBeenCalledWith('booking_pnr', {
      passengerId: 'p2',
      flightId: 'f2',
      pnrId: 'b-1',
      triggerPoint: 'booking',
    })
  })

  it('keeps screening the other passengers when feature 7 refuses one run', async () => {
    const h = setup()
    h.screening.checkSystem.mockRejectedValueOnce(new BadRequestException('Screening requires an upcoming, non-cancelled flight'))

    await expect(h.adapter.screen({ bookingId: 'b-1', passengerIds: ['p1', 'p2'], flightIds: ['f1'] })).resolves.toEqual({
      result: 'clear',
      reasons: ['screening_not_run'],
    })
    expect(h.screening.checkSystem).toHaveBeenCalledTimes(2)
  })

  it('reports review when feature 7 answers anything other than clear', async () => {
    const h = setup()
    h.screening.checkSystem.mockResolvedValueOnce({ runId: 'run-1', outcome: 'held' })

    await expect(h.adapter.screen({ bookingId: 'b-1', passengerIds: ['p1'], flightIds: ['f1'] })).resolves.toMatchObject({
      result: 'review',
    })
  })
})
