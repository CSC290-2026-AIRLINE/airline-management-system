import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { createHash, timingSafeEqual } from 'node:crypto'
import type { Request } from 'express'

export const API_KEY_HEADER = 'x-api-key'

const digest = (value: string) => createHash('sha256').update(value).digest()

/**
 * Lets a machine client (the IoT group's robot) in with a shared key instead of a user login. Used only on the routes of
 * `IntegrationsController`, together with `@Public()` to step past the global `JwtAuthGuard`.
 *
 * Both sides are hashed first, so `timingSafeEqual` always compares two 32-byte buffers and the key's length never leaks.
 * With `INTEGRATION_API_KEY` unset or empty every request is refused: there is no "open" mode.
 */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const expected = this.config.get<string>('INTEGRATION_API_KEY')
    const sent = context.switchToHttp().getRequest<Request>().headers[API_KEY_HEADER]

    // A repeated header arrives as an array; that is never a valid key.
    if (!expected || typeof sent !== 'string' || sent === '') {
      throw new UnauthorizedException('A valid X-API-Key header is required')
    }
    if (!timingSafeEqual(digest(sent), digest(expected))) {
      throw new UnauthorizedException('A valid X-API-Key header is required')
    }
    return true
  }
}
