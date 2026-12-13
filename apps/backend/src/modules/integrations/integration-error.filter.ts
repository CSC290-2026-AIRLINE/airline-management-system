import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common'
import type { Response } from 'express'

/** A stable word for each status the robot can meet, so the device can branch on `code` and never on the wording. */
const CODE_BY_STATUS: Partial<Record<number, string>> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHORIZED',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
}

export interface IntegrationErrorBody {
  error: { code: string; message: string; details?: { problems: string[] } }
}

export function toIntegrationErrorBody(error: HttpException): { status: number; body: IntegrationErrorBody } {
  const status = error.getStatus()
  const response = error.getResponse()
  const code = CODE_BY_STATUS[status] ?? (status >= 500 ? 'SERVER_ERROR' : 'ERROR')
  const raw = typeof response === 'string' ? response : (response as { message?: unknown }).message

  // A validation pipe reports a list of problems: join them for `message` and keep the list as `details.problems`.
  if (Array.isArray(raw)) {
    const problems = raw.map(String)
    return { status, body: { error: { code, message: problems.join('. '), details: { problems } } } }
  }
  return { status, body: { error: { code, message: typeof raw === 'string' && raw ? raw : error.message } } }
}

/**
 * The project-wide error shape `{ error: { code, message, details? } }` (as F2, F7 and F10 send it), applied to the robot's
 * routes. Headers set before the error, such as `Retry-After` on a 429, are kept. Errors that are not HTTP errors are left to
 * Nest's default 500 handling.
 */
@Catch(HttpException)
export class IntegrationErrorFilter implements ExceptionFilter<HttpException> {
  catch(error: HttpException, host: ArgumentsHost): void {
    const { status, body } = toIntegrationErrorBody(error)
    host.switchToHttp().getResponse<Response>().status(status).json(body)
  }
}
