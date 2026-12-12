import type { ExecutionContext } from '@nestjs/common'
import { HttpException } from '@nestjs/common'
import { RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS, RateLimitGuard } from './rate-limit.guard'

const contextOf = (ip: string, setHeader = jest.fn()) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ ip }), getResponse: () => ({ setHeader }) }) }) as unknown as ExecutionContext

describe('RateLimitGuard', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-12T10:00:00Z'))
  })
  afterEach(() => jest.useRealTimers())

  it('allows the limit and then answers 429 with Retry-After', () => {
    const guard = new RateLimitGuard()
    const setHeader = jest.fn()
    for (let i = 0; i < RATE_LIMIT_MAX; i++) expect(guard.canActivate(contextOf('1.1.1.1', setHeader))).toBe(true)

    let caught: unknown
    try {
      guard.canActivate(contextOf('1.1.1.1', setHeader))
    } catch (error) {
      caught = error
    }
    expect(caught).toBeInstanceOf(HttpException)
    expect((caught as HttpException).getStatus()).toBe(429)
    expect(setHeader).toHaveBeenCalledWith('Retry-After', String(RATE_LIMIT_WINDOW_MS / 1000))
  })

  it('counts each address on its own', () => {
    const guard = new RateLimitGuard()
    for (let i = 0; i < RATE_LIMIT_MAX; i++) guard.canActivate(contextOf('1.1.1.1'))

    expect(guard.canActivate(contextOf('2.2.2.2'))).toBe(true)
  })

  it('starts a new window once the old one ends', () => {
    const guard = new RateLimitGuard()
    for (let i = 0; i < RATE_LIMIT_MAX + 1; i++) {
      try {
        guard.canActivate(contextOf('1.1.1.1'))
      } catch {
        // over the limit on the last call, as intended
      }
    }

    jest.advanceTimersByTime(RATE_LIMIT_WINDOW_MS)

    expect(guard.canActivate(contextOf('1.1.1.1'))).toBe(true)
  })
})
