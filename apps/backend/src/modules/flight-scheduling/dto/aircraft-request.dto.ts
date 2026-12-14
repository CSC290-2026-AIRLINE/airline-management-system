import { BadRequestException } from '@nestjs/common'
import { asBody, Fields } from './operations.dto'

export interface CreateAircraftRequestInput {
  /** Set for a replacement on a saved flight; the flight data is then read from the flight, not from the body. */
  flight_id?: string
  new_flight?: { route_id: string; flight_number: string; service_date: Date; dep_at: Date; arr_at: Date; pattern_id?: string }
  reason: string[]
  note?: string
}

export interface RespondAircraftRequestInput {
  answer: 'offer' | 'reject'
  aircraft_id?: string
  note?: string
}

const reasons = (raw: unknown): string[] => {
  if (raw === undefined) return []
  if (!Array.isArray(raw) || raw.length > 20 || raw.some((r) => typeof r !== 'string')) {
    throw new BadRequestException('reason must be a list of at most 20 texts')
  }
  return raw as string[]
}

export function parseAircraftRequestBody(body: unknown): CreateAircraftRequestInput {
  const raw = asBody(body)
  const f = new Fields(raw)
  const reason = reasons(raw.reason)
  const note = f.optionalText('note')
  if (raw.flight_id !== undefined && raw.flight_id !== null) {
    return f.done({ flight_id: f.uuid('flight_id'), reason, note })
  }
  const serviceDate = f.text('service_date')
  const new_flight = {
    ...(raw.pattern_id !== undefined && raw.pattern_id !== null && { pattern_id: f.uuid('pattern_id') }),
    route_id: f.uuid('route_id'),
    flight_number: f.code('flight_number'),
    service_date: new Date(`${serviceDate}T00:00:00Z`),
    dep_at: f.instant('dep_at'),
    arr_at: f.instant('arr_at'),
  }
  // The round trip rejects a day that does not exist, such as 30 February, which Date would roll into March.
  const day = new_flight.service_date
  if (!f.errors.length && (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== serviceDate))
    f.errors.push('service_date must be YYYY-MM-DD')
  if (!f.errors.length && !(new_flight.arr_at > new_flight.dep_at)) f.errors.push('arr_at must be after dep_at')
  return f.done({ new_flight, reason, note })
}

export function parseAircraftResponseBody(body: unknown): RespondAircraftRequestInput {
  const f = new Fields(asBody(body))
  const answer = f.text('answer')
  if (answer && answer !== 'offer' && answer !== 'reject') f.errors.push('answer must be offer or reject')
  const note = f.optionalText('note')
  const aircraft_id = answer === 'offer' ? f.uuid('aircraft_id') : undefined
  if (answer === 'reject' && !note) f.errors.push('note is required to reject a request')
  return f.done({ answer: answer as 'offer' | 'reject', aircraft_id, note })
}
