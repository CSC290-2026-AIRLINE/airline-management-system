import { CASE_NUMBER_PATTERN, formatCaseNumber } from './case-number.util'

describe('formatCaseNumber', () => {
  it('pads the sequence to six digits', () => {
    const caseNumber = formatCaseNumber(new Date('2026-11-30T05:00:00Z'), 42)

    expect(caseNumber).toBe('LB-2026-000042')
    expect(caseNumber).toMatch(CASE_NUMBER_PATTERN)
  })

  it('takes the year from the Bangkok date, so early 1 January in Bangkok is already the new year', () => {
    // 2026-12-31T19:00Z is 2027-01-01 02:00 in Bangkok.
    expect(formatCaseNumber(new Date('2026-12-31T19:00:00Z'), 7)).toBe('LB-2027-000007')
    // 16:59Z on 31 December is still 23:59 on the 31st in Bangkok.
    expect(formatCaseNumber(new Date('2026-12-31T16:59:00Z'), 7)).toBe('LB-2026-000007')
  })

  it('rejects a sequence outside 1..999999', () => {
    for (const sequence of [0, 1_000_000, 1.5]) {
      expect(() => formatCaseNumber(new Date('2026-11-30T05:00:00Z'), sequence)).toThrow(RangeError)
    }
  })
})
