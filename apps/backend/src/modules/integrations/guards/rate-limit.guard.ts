import { CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable } from '@nestjs/common'
import type { Request, Response } from 'express'

export const RATE_LIMIT_MAX = 60
export const RATE_LIMIT_WINDOW_MS = 60_000

interface Bucket {
  count: number
  resetAt: number
}

/**
 * A fixed window per client address, held in process memory (one backend instance, so nothing is shared or stored).
 * It runs after `ApiKeyGuard`, so only callers with the key use up a window: a caller without it is refused before it
 * is counted and cannot rate-limit the robot out. Behind a proxy, set `TRUST_PROXY` so the address is the client's and
 * not the proxy's; otherwise every caller shares one window.
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly buckets = new Map<string, Bucket>()

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp()
    const now = Date.now()
    this.prune(now)

    const key = http.getRequest<Request>().ip ?? 'unknown'
    let bucket = this.buckets.get(key)
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + RATE_LIMIT_WINDOW_MS }
      this.buckets.set(key, bucket)
    }
    bucket.count += 1

    if (bucket.count > RATE_LIMIT_MAX) {
      http.getResponse<Response>().setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))))
      throw new HttpException('Too many requests, slow down', HttpStatus.TOO_MANY_REQUESTS)
    }
    return true
  }

  /** Drops the windows that ended, so the map cannot grow without bound. */
  private prune(now: number): void {
    if (this.buckets.size < 1000) return
    for (const [key, bucket] of this.buckets) {
      if (bucket.resetAt <= now) this.buckets.delete(key)
    }
  }
}
