import type { ExecutionContext } from '@nestjs/common'
import { UnauthorizedException } from '@nestjs/common'
import { ApiKeyGuard } from './api-key.guard'

// @nestjs/config is ESM only; the guard only needs `get`.
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }))

const KEY = 'a-long-random-test-key'

const contextOf = (headers: Record<string, string | string[]>) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ headers }) }) }) as unknown as ExecutionContext

const guardWith = (key: string | undefined) => new ApiKeyGuard({ get: () => key } as never)

describe('ApiKeyGuard', () => {
  it('lets a request with the right key in', () => {
    expect(guardWith(KEY).canActivate(contextOf({ 'x-api-key': KEY }))).toBe(true)
  })

  it('refuses a request with no key', () => {
    expect(() => guardWith(KEY).canActivate(contextOf({}))).toThrow(UnauthorizedException)
  })

  it('refuses an empty key', () => {
    expect(() => guardWith(KEY).canActivate(contextOf({ 'x-api-key': '' }))).toThrow(UnauthorizedException)
  })

  it('refuses a wrong key, whatever its length', () => {
    for (const wrong of ['nope', `${KEY}x`, KEY.slice(0, -1), KEY.toUpperCase()]) {
      expect(() => guardWith(KEY).canActivate(contextOf({ 'x-api-key': wrong }))).toThrow(UnauthorizedException)
    }
  })

  it('refuses a repeated header', () => {
    expect(() => guardWith(KEY).canActivate(contextOf({ 'x-api-key': [KEY, KEY] }))).toThrow(UnauthorizedException)
  })

  it('refuses everything while INTEGRATION_API_KEY is unset or empty', () => {
    for (const unset of [undefined, '']) {
      expect(() => guardWith(unset).canActivate(contextOf({ 'x-api-key': KEY }))).toThrow(UnauthorizedException)
      // The classic hole: an empty header must not match an empty key.
      expect(() => guardWith(unset).canActivate(contextOf({ 'x-api-key': '' }))).toThrow(UnauthorizedException)
      expect(() => guardWith(unset).canActivate(contextOf({}))).toThrow(UnauthorizedException)
    }
  })
})
