import { Injectable } from '@nestjs/common'
import { Prisma } from '@backend/db/generated/prisma/client'
import { DbService } from '@backend/db/db.service'
import type { BiFilterDto } from './dto/bi-filter.dto'
import type { BiBookingDay, BiDailyMetric, BiDelayCause, BiRouteMetric, BiRunSummary } from './dto/bi-dashboards.types'

/**
 * Read side of the BI dashboards. Every method is a SQL aggregate over the `bi_*` copy, so the page never reads features
 * 2, 3 or 5 directly. Only the latest successful run's copy is shown, and that is the copy every read sees.
 */
@Injectable()
export class BiQueryService {
  constructor(private readonly db: DbService) {}

  /**
   * The latest successful run, the most recent run of any outcome (so a failed refresh can be shown), and whether a
   * run is in progress right now.
   */
  async status(): Promise<{ latest_success: BiRunSummary | null; last_run: BiRunSummary | null; refreshing: boolean }> {
    const [latest, last, running] = await Promise.all([
      this.db.$queryRaw<BiRunSummary[]>`
        SELECT ${RUN_COLUMNS}
        FROM bi_etl_run
        WHERE status = 'success'
        ORDER BY started_at DESC
        LIMIT 1`,
      this.db.$queryRaw<BiRunSummary[]>`
        SELECT ${RUN_COLUMNS}
        FROM bi_etl_run
        ORDER BY started_at DESC
        LIMIT 1`,
      this.db.$queryRaw<{ count: number }[]>`SELECT COUNT(*)::int AS count FROM bi_etl_run WHERE status = 'running'`,
    ])
    return { latest_success: latest[0] ?? null, last_run: last[0] ?? null, refreshing: running[0].count > 0 }
  }

  /** Metric sums per flight date, across the selected routes. */
  dailyMetrics(filter: BiFilterDto): Promise<BiDailyMetric[]> {
    return this.db.$queryRaw<BiDailyMetric[]>`
      SELECT
        flight_date::text AS flight_date,
        SUM(flight_count)::int AS flight_count,
        SUM(cancelled_count)::int AS cancelled_count,
        SUM(departed_count)::int AS departed_count,
        SUM(on_time_count)::int AS on_time_count,
        SUM(delay_minutes)::int AS delay_minutes,
        SUM(seat_available)::int AS seat_available,
        SUM(seat_sold)::int AS seat_sold,
        SUM(revenue_amount)::float8 AS revenue_amount,
        SUM(refund_amount)::float8 AS refund_amount
      FROM bi_metric_day
      ${metricWhere(filter)}
      GROUP BY flight_date
      ORDER BY flight_date`
  }

  /** Metric sums per route, across the selected dates. */
  routeMetrics(filter: BiFilterDto): Promise<BiRouteMetric[]> {
    return this.db.$queryRaw<BiRouteMetric[]>`
      SELECT
        m.route_id::text AS route_id,
        r.origin,
        r.destination,
        SUM(m.flight_count)::int AS flight_count,
        SUM(m.cancelled_count)::int AS cancelled_count,
        SUM(m.departed_count)::int AS departed_count,
        SUM(m.on_time_count)::int AS on_time_count,
        SUM(m.delay_minutes)::int AS delay_minutes,
        SUM(m.seat_available)::int AS seat_available,
        SUM(m.seat_sold)::int AS seat_sold,
        SUM(m.revenue_amount)::float8 AS revenue_amount,
        SUM(m.refund_amount)::float8 AS refund_amount
      FROM bi_metric_day m
      JOIN bi_route r ON r.route_id = m.route_id
      ${metricWhere(filter, 'm')}
      GROUP BY m.route_id, r.origin, r.destination
      ORDER BY r.origin, r.destination`
  }

  /** Delayed events grouped by reason category, for the delay-cause chart. */
  delayCauses(filter: BiFilterDto): Promise<BiDelayCause[]> {
    return this.db.$queryRaw<BiDelayCause[]>`
      SELECT
        d.category,
        COUNT(*)::int AS events,
        SUM(d.delay_minutes)::int AS delay_minutes
      FROM bi_flight_delay d
      JOIN bi_flight f ON f.flight_id = d.flight_id
      ${flightWhere(filter, 'f')}
      GROUP BY d.category
      ORDER BY delay_minutes DESC`
  }

  /** Bookings and cancellations per booking date, for the sales chart. */
  bookingDays(filter: BiFilterDto): Promise<BiBookingDay[]> {
    return this.db.$queryRaw<BiBookingDay[]>`
      SELECT
        booking_date::text AS booking_date,
        SUM(booking_count)::int AS booking_count,
        SUM(cancellation_count)::int AS cancellation_count
      FROM bi_booking_day
      ${bookingWhere(filter)}
      GROUP BY booking_date
      ORDER BY booking_date`
  }

  /** Seats sold and available per cabin, over departed flights. Feeds the load-factor-by-cabin chart. */
  cabins(filter: BiFilterDto): Promise<{ cabin: string; seat_sold: number; seat_available: number }[]> {
    return this.db.$queryRaw<{ cabin: string; seat_sold: number; seat_available: number }[]>`
      SELECT c.cabin, SUM(c.seat_sold)::int AS seat_sold, SUM(c.seat_available)::int AS seat_available
      FROM bi_flight_cabin c
      JOIN bi_flight f ON f.flight_id = c.flight_id
      ${flightWhere(filter, 'f')}
        AND f.actual_departure_at IS NOT NULL
        ${filter.cabin ? Prisma.sql`AND c.cabin = ${filter.cabin}` : Prisma.empty}
      GROUP BY c.cabin
      ORDER BY c.cabin`
  }

  /**
   * One row per flight, for the drill-down lists and the flights CSV. The `cause` column is the reason category of the
   * flight's largest delay. The `cause` filter matches any delay in that category and ignores departed-only, so the
   * list is exactly the flights the delay-cause bar counts. Seats and revenue are for the chosen cabin when one is given.
   *
   * Without `page` every flight comes back, by date (the CSV). With one, the longest delays come first and only that page
   * is read, so a long date range never loads the whole list into the browser.
   */
  flights(filter: BiFilterDto, page?: BiPage): Promise<BiFlightRow[]> {
    return this.db.$queryRaw<BiFlightRow[]>`
      SELECT
        f.flight_id::text AS flight_id,
        f.flight_number,
        f.flight_date::text AS flight_date,
        r.origin,
        r.destination,
        f.status,
        f.delay_minutes,
        cause.category AS cause,
        COALESCE(seats.seat_sold, 0)::int AS seat_sold,
        COALESCE(seats.seat_available, 0)::int AS seat_available,
        f.revenue_amount::float8 AS revenue_amount,
        f.refund_amount::float8 AS refund_amount
      ${flightsFrom(filter)}
      ${
        page
          ? Prisma.sql`ORDER BY f.delay_minutes DESC NULLS LAST, f.flight_date, f.flight_number LIMIT ${page.limit}::int OFFSET ${page.offset}::int`
          : Prisma.sql`ORDER BY f.flight_date, f.flight_number`
      }`
  }

  /** How many flights `flights` matches, for the pager. */
  async flightCount(filter: BiFilterDto): Promise<number> {
    const [row] = await this.db.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total ${flightsFrom(filter)}`
    return row?.total ?? 0
  }

  /** Bookings and cancellations per route and booking date, for the bookings drill-down. All rows without `page` (the CSV). */
  bookingsByRoute(filter: BiFilterDto, page?: BiPage): Promise<BiBookingRouteRow[]> {
    return this.db.$queryRaw<BiBookingRouteRow[]>`
      SELECT
        b.booking_date::text AS booking_date,
        r.origin,
        r.destination,
        b.booking_count,
        b.cancellation_count
      ${bookingsFrom(filter)}
      ORDER BY b.booking_date, r.origin, r.destination
      ${page ? Prisma.sql`LIMIT ${page.limit}::int OFFSET ${page.offset}::int` : Prisma.empty}`
  }

  /** How many rows `bookingsByRoute` matches, for the pager. */
  async bookingsByRouteCount(filter: BiFilterDto): Promise<number> {
    const [row] = await this.db.$queryRaw<{ total: number }[]>`SELECT COUNT(*)::int AS total ${bookingsFrom(filter)}`
    return row?.total ?? 0
  }
}

export interface BiFlightRow {
  flight_id: string
  flight_number: string
  flight_date: string
  origin: string
  destination: string
  status: string
  delay_minutes: number | null
  cause: string | null
  seat_sold: number
  seat_available: number
  revenue_amount: number
  refund_amount: number
}

export interface BiBookingRouteRow {
  booking_date: string
  origin: string
  destination: string
  booking_count: number
  cancellation_count: number
}

/** Run columns with timestamps as explicit UTC text, so the driver's timezone cannot shift them. */
const RUN_COLUMNS = Prisma.sql`id, trigger, status,
  to_char(data_as_of AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS data_as_of,
  to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS started_at,
  to_char(finished_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS finished_at,
  row_count, error_message`

/** WHERE clause for a table with `flight_date` and `route_id`. The alias is optional for joined queries. */
function metricWhere(filter: BiFilterDto, alias?: string): Prisma.Sql {
  const column = (name: string) => Prisma.raw(alias ? `${alias}.${name}` : name)
  return Prisma.sql`WHERE TRUE
    ${filter.from ? Prisma.sql`AND ${column('flight_date')} >= ${filter.from}::date` : Prisma.empty}
    ${filter.to ? Prisma.sql`AND ${column('flight_date')} <= ${filter.to}::date` : Prisma.empty}
    ${filter.route_id ? Prisma.sql`AND ${column('route_id')} = ${filter.route_id}::uuid` : Prisma.empty}`
}

function flightWhere(filter: BiFilterDto, alias: string): Prisma.Sql {
  return Prisma.sql`WHERE TRUE
    ${filter.from ? Prisma.sql`AND ${Prisma.raw(alias)}.flight_date >= ${filter.from}::date` : Prisma.empty}
    ${filter.to ? Prisma.sql`AND ${Prisma.raw(alias)}.flight_date <= ${filter.to}::date` : Prisma.empty}
    ${filter.route_id ? Prisma.sql`AND ${Prisma.raw(alias)}.route_id = ${filter.route_id}::uuid` : Prisma.empty}`
}

function bookingWhere(filter: BiFilterDto): Prisma.Sql {
  return Prisma.sql`WHERE TRUE
    ${filter.from ? Prisma.sql`AND booking_date >= ${filter.from}::date` : Prisma.empty}
    ${filter.to ? Prisma.sql`AND booking_date <= ${filter.to}::date` : Prisma.empty}
    ${filter.route_id ? Prisma.sql`AND route_id = ${filter.route_id}::uuid` : Prisma.empty}`
}

/** One page of a list: how many rows and how many to skip. */
export interface BiPage {
  limit: number
  offset: number
}

/** The FROM and WHERE shared by the flight rows and their count, so the pager's total always matches the list. */
function flightsFrom(filter: BiFilterDto): Prisma.Sql {
  const departedOnly = !filter.cause && filter.departed_only !== 'false'
  return Prisma.sql`
      FROM bi_flight f
      JOIN bi_route r ON r.route_id = f.route_id
      LEFT JOIN LATERAL (
        SELECT d.category FROM bi_flight_delay d
        WHERE d.flight_id = f.flight_id
        ORDER BY d.delay_minutes DESC
        LIMIT 1
      ) cause ON true
      LEFT JOIN (
        SELECT c.flight_id, SUM(c.seat_sold) AS seat_sold, SUM(c.seat_available) AS seat_available
        FROM bi_flight_cabin c
        ${filter.cabin ? Prisma.sql`WHERE c.cabin = ${filter.cabin}` : Prisma.empty}
        GROUP BY c.flight_id
      ) seats ON seats.flight_id = f.flight_id
      ${flightWhere(filter, 'f')}
        ${departedOnly ? Prisma.sql`AND f.actual_departure_at IS NOT NULL` : Prisma.empty}
        ${
          filter.cause
            ? Prisma.sql`AND EXISTS (SELECT 1 FROM bi_flight_delay d WHERE d.flight_id = f.flight_id AND d.category = ${filter.cause})`
            : Prisma.empty
        }
        ${filter.cabin ? Prisma.sql`AND seats.seat_sold IS NOT NULL` : Prisma.empty}`
}

/** The FROM and WHERE shared by the booking rows and their count. */
function bookingsFrom(filter: BiFilterDto): Prisma.Sql {
  return Prisma.sql`
      FROM bi_booking_day b
      JOIN bi_route r ON r.route_id = b.route_id
      WHERE TRUE
        ${filter.from ? Prisma.sql`AND b.booking_date >= ${filter.from}::date` : Prisma.empty}
        ${filter.to ? Prisma.sql`AND b.booking_date <= ${filter.to}::date` : Prisma.empty}
        ${filter.route_id ? Prisma.sql`AND b.route_id = ${filter.route_id}::uuid` : Prisma.empty}`
}
