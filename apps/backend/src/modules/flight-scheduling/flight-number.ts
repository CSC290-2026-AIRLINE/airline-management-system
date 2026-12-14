import { UnprocessableEntityException } from '@nestjs/common'
import type { DbService } from '@backend/db/db.service'

/**
 * A flight number is the airline code from flight_setting plus 1 to 4 digits. Every route that creates a flight or a pattern
 * (pattern, one-off preview, approval request, confirm) goes through this, so the rule is the same everywhere.
 * A flight from a saved pattern keeps that pattern's number, even if it predates the current airline code.
 */
export async function assertFlightNumber(
  db: Pick<DbService, 'flight_setting' | 'flight_pattern'>,
  flightNumber: string,
  patternId?: string,
) {
  if (patternId) {
    const pattern = await db.flight_pattern.findUnique({ where: { id: patternId }, select: { flight_number: true } })
    if (pattern?.flight_number === flightNumber) return
  }
  const setting = await db.flight_setting.findUnique({ where: { key: 'airline_code' } })
  // ponytail: airline_code is not seeded yet, so fall back to any 2-character designator; tighten once the Database Team seeds it.
  const ok = setting
    ? flightNumber.startsWith(setting.value) && /^\d{1,4}$/.test(flightNumber.slice(setting.value.length))
    : /^[A-Z0-9]{2}\d{1,4}$/.test(flightNumber)
  if (!ok) {
    throw new UnprocessableEntityException(
      setting
        ? `flight_number must be ${setting.value} followed by 1 to 4 digits`
        : 'flight_number must be a 2-character airline code followed by 1 to 4 digits',
    )
  }
}
