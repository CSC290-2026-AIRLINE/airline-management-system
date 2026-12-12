import { BadRequestException } from '@nestjs/common'
import { decodeCursor, encodeCursor } from './report-cursor'

describe('report cursors', () => {
  it('round-trips a value, and stays URL safe', () => {
    const cursor = encodeCursor({ s: '2026-11-29T05:10:00.000Z', i: 'abc', q: 2 })

    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeCursor(cursor, { s: 'string', i: 'string', q: 'number' })).toEqual({ s: '2026-11-29T05:10:00.000Z', i: 'abc', q: 2 })
  })

  it.each([
    ['not base64 json', 'zzz'],
    ['json that is not an object', Buffer.from('7').toString('base64url')],
    ['a missing field', encodeCursor({ s: 'x' })],
    ['a field of the wrong type', encodeCursor({ s: 'x', i: 5 })],
  ])('refuses %s with 400', (_label, cursor) => {
    expect(() => decodeCursor(cursor, { s: 'string', i: 'string' })).toThrow(BadRequestException)
  })
})
