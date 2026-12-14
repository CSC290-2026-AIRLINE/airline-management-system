import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { formatLocal } from '@backend/modules/flight-scheduling/local-time'
import { computeWindow, DEFAULT_WINDOW_SETTINGS, type WindowSettings } from '@backend/modules/checkin-boarding/domain/window'
import type { FlightsQueryDto } from './dto/flights-query.dto'

export const DEFAULT_TIME_ZONE = 'Asia/Bangkok'
export const MAX_FLIGHTS = 50
const REFERENCE = /^[A-Z0-9]{8}$/

export interface IntegrationFlight {
  flight_number: string
  origin: string
  destination: string
  /** Set only when the flight was diverted to somewhere other than `destination`. */
  diverted_to: string | null
  /** The current expected departure, UTC ISO 8601. */
  departure_time: string
  scheduled_departure_time: string
  gate: string | null
  status: string
  /** Current expected departure against the published timetable; 0 when on time. */
  delay_minutes: number
}

export interface IntegrationBoardingPass {
  reference: string
  flight_number: string
  origin: string
  destination: string
  departure_time: string
  boarding_time: string
  gate: string | null
  seat: string
  boarding_group: number
  /** `checked_in`, `boarded`, `no_show`, `cancelled` or `see_agent`. */
  pass_status: PassStatus
  flight_status: string
  delay_minutes: number
  passenger_first_name: string
}

export type PassStatus = 'checked_in' | 'boarded' | 'no_show' | 'cancelled' | 'see_agent'

const FLIGHT_SELECT = {
  flight_number: true,
  dep_at: true,
  scheduled_dep_at: true,
  status: true,
  actual_destination: true,
  route: { select: { origin: true, destination: true } },
  flight_boarding: { select: { gate: { select: { code: true } } } },
} as const

interface FlightRow {
  flight_number: string
  dep_at: Date
  scheduled_dep_at: Date
  status: string
  actual_destination: string | null
  route: { origin: string; destination: string }
  flight_boarding: { gate: { code: string } } | null
}

const delayOf = (row: FlightRow) => Math.round((row.dep_at.getTime() - row.scheduled_dep_at.getTime()) / 60000)

/**
 * What the pass is worth to the robot. A cancelled flight, booking or check-in all read as `cancelled`; a pass that is on hold
 * or denied reads as `see_agent`, so a screening or watchlist outcome never leaves the building.
 */
export function passStatusOf(input: { checkIn: string; flight: string; coupon: string }): PassStatus {
  if (input.flight === 'cancelled' || input.checkIn === 'cancelled' || input.coupon === 'cancelled') return 'cancelled'
  if (input.checkIn === 'boarded') return 'boarded'
  if (input.checkIn === 'no_show') return 'no_show'
  if (input.checkIn === 'checked_in') return 'checked_in'
  return 'see_agent'
}

/** Read-only: nothing here writes, and it does not go through the check-in service, whose reads can cancel a check-in. */
@Injectable()
export class IntegrationsService {
  constructor(
    private readonly db: DbService,
    private readonly clock: SimulationClock,
  ) {}

  async flights(query: FlightsQueryDto): Promise<{ service_date: string; flights: IntegrationFlight[] }> {
    const { flight_number, origin, destination } = query
    if (!flight_number && !(origin && destination)) {
      throw new BadRequestException('Give flight_number, or both origin and destination')
    }
    const serviceDate = query.service_date ?? formatLocal(this.clock.now(), DEFAULT_TIME_ZONE).slice(0, 10)

    const rows = await this.db.flight.findMany({
      where: {
        service_date: new Date(`${serviceDate}T00:00:00Z`),
        flight_number,
        route: origin || destination ? { origin, destination } : undefined,
      },
      select: FLIGHT_SELECT,
      orderBy: [{ dep_at: 'asc' }, { id: 'asc' }],
      take: MAX_FLIGHTS,
    })
    return { service_date: serviceDate, flights: rows.map((row) => this.toFlight(row)) }
  }

  async boardingPass(rawReference: string): Promise<IntegrationBoardingPass> {
    const reference = rawReference.replace(/\s+/g, '').toUpperCase()
    if (!REFERENCE.test(reference)) throw new BadRequestException('reference must be 8 letters or digits')

    const pass = await this.db.boarding_pass.findUnique({
      where: { reference },
      select: {
        reference: true,
        seat_code: true,
        boarding_group: true,
        check_in: {
          select: {
            status: true,
            passenger: { select: { first_name: true } },
            booking_coupon: { select: { status: true } },
            flight: { select: FLIGHT_SELECT },
          },
        },
      },
    })
    if (!pass) throw new NotFoundException('boarding pass not found')

    const { check_in: checkIn } = pass
    const flight = this.toFlight(checkIn.flight)
    const { boardingAt } = computeWindow(checkIn.flight.dep_at, await this.windowSettings())
    return {
      reference: pass.reference,
      flight_number: flight.flight_number,
      origin: flight.origin,
      destination: flight.destination,
      departure_time: flight.departure_time,
      boarding_time: boardingAt.toISOString(),
      gate: flight.gate,
      seat: pass.seat_code,
      boarding_group: pass.boarding_group,
      pass_status: passStatusOf({ checkIn: checkIn.status, flight: checkIn.flight.status, coupon: checkIn.booking_coupon.status }),
      flight_status: flight.status,
      delay_minutes: flight.delay_minutes,
      passenger_first_name: checkIn.passenger.first_name,
    }
  }

  private toFlight(row: FlightRow): IntegrationFlight {
    return {
      flight_number: row.flight_number,
      origin: row.route.origin,
      destination: row.route.destination,
      diverted_to: row.actual_destination && row.actual_destination !== row.route.destination ? row.actual_destination : null,
      departure_time: row.dep_at.toISOString(),
      scheduled_departure_time: row.scheduled_dep_at.toISOString(),
      gate: row.flight_boarding?.gate.code ?? null,
      status: row.status,
      delay_minutes: delayOf(row),
    }
  }

  /** The same boarding lead the boarding pass screen shows, from the check-in settings the staff can change. */
  private async windowSettings(): Promise<WindowSettings> {
    const rows = await this.db.check_in_setting.findMany({
      where: { key: { in: ['check_in_opens_hours', 'check_in_closes_minutes', 'boarding_starts_minutes'] } },
    })
    const values = new Map(rows.map((row) => [row.key, row.value]))
    const number = (key: string, fallback: number) => {
      const parsed = values.has(key) ? Number(values.get(key)) : Number.NaN
      return Number.isFinite(parsed) ? parsed : fallback
    }
    return {
      checkInOpensHours: number('check_in_opens_hours', DEFAULT_WINDOW_SETTINGS.checkInOpensHours),
      checkInClosesMinutes: number('check_in_closes_minutes', DEFAULT_WINDOW_SETTINGS.checkInClosesMinutes),
      boardingStartsMinutes: number('boarding_starts_minutes', DEFAULT_WINDOW_SETTINGS.boardingStartsMinutes),
    }
  }
}
