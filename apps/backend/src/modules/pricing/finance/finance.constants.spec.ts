import { simulatedToday } from './finance.constants'

describe('simulatedToday', () => {
  afterEach(() => jest.useRealTimers())

  it('is the Bangkok date, not the server date, between 00:00 and 07:00 Bangkok', () => {
    jest.useFakeTimers({ now: new Date('2026-11-30T20:00:00.000Z') }) // 2026-12-01 03:00 in Bangkok
    expect(simulatedToday().toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })

  it('stays on the same date until midnight in Bangkok', () => {
    jest.useFakeTimers({ now: new Date('2026-12-01T16:59:00.000Z') }) // 2026-12-01 23:59 in Bangkok
    expect(simulatedToday().toISOString()).toBe('2026-12-01T00:00:00.000Z')
  })
})
