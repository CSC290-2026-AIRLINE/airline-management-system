import { addDays, bangkokDay, reportWindow, startOfBangkokDay } from './report-period'

describe('report periods', () => {
  // 18:30 UTC on 12 December is 01:30 on 13 December in Bangkok.
  const now = new Date('2026-12-12T18:30:00Z')

  it('cuts days in Bangkok time, not UTC', () => {
    expect(bangkokDay(now)).toBe('2026-12-13')
    expect(bangkokDay(new Date('2026-12-12T16:59:59Z'))).toBe('2026-12-12')
    expect(bangkokDay(new Date('2026-12-12T17:00:00Z'))).toBe('2026-12-13')
    expect(startOfBangkokDay('2026-12-13').toISOString()).toBe('2026-12-12T17:00:00.000Z')
  })

  it('adds days across month and year ends', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('makes today a window of one day', () => {
    const window = reportWindow('today', now)

    expect(window.days).toEqual(['2026-12-13'])
    expect(window.from.toISOString()).toBe('2026-12-12T17:00:00.000Z')
    expect(window.to.toISOString()).toBe('2026-12-13T17:00:00.000Z')
  })

  it.each([
    ['7days', 7],
    ['30days', 30],
    ['3months', 90],
    ['12months', 365],
  ] as const)('%s covers %i days, ending today, with every day listed once', (period, length) => {
    const window = reportWindow(period, now)

    expect(window.days).toHaveLength(length)
    expect(window.days[length - 1]).toBe('2026-12-13')
    expect(window.firstDay).toBe(window.days[0])
    expect(new Set(window.days).size).toBe(length)
    expect(window.to.getTime() - window.from.getTime()).toBe(length * 86_400_000)
  })

  it('puts the previous window of the same length straight before this one', () => {
    const window = reportWindow('7days', now)

    expect(window.from.getTime() - window.previousFrom.getTime()).toBe(7 * 86_400_000)
  })

  it('ends the previous window at the same time of day as now, so a part day is compared with a part day', () => {
    const window = reportWindow('today', now)

    expect(now.getTime() - window.previousTo.getTime()).toBe(86_400_000)
    expect(window.previousTo.getTime()).toBeLessThan(window.from.getTime())
    expect(window.previousTo.getTime()).toBeGreaterThan(window.previousFrom.getTime())
  })
})
