import { Injectable, Logger, Optional } from '@nestjs/common'
import type { Prisma } from '@backend/db/generated/prisma/client'
import { NotificationService } from '@backend/modules/customer-service/notification.service'
import { localTime } from '@backend/modules/crew-rostering/crew-format'
import type { FlightStatusEvent } from '@backend/modules/flight-scheduling/operations/flight-event-bus'

/**
 * The Feature 13 notification types Feature 8 sends. The first four are Feature 8's own (`notification_type.source_feature = '8'`).
 * The flight ones are Feature 2's types, whose email templates suit crew as they are, so a crew member hears about a new time or a
 * diversion in the same words a passenger does. Crew have no customer account, so every one goes by email only.
 */
export type CrewNoticeType =
  | 'roster_published'
  | 'crew_duty_added'
  | 'crew_duty_removed'
  | 'crew_pairing_cancelled'
  | 'flight_delayed'
  | 'flight_rescheduled'
  | 'flight_diverted'

/** Feature 2's flight changes a crew member is emailed about, and the type each sends. A cancellation is `crew_pairing_cancelled`. */
const FLIGHT_CHANGE_TYPES: Partial<Record<string, CrewNoticeType>> = {
  'flight.delayed': 'flight_delayed',
  'flight.rescheduled': 'flight_rescheduled',
  'flight.diverted': 'flight_diverted',
}

/** One email to one crew member about one pairing. */
export interface CrewNotice {
  type: CrewNoticeType
  /**
   * The assignment rows it is about, so it is unique per change: a row is added once and taken off once. A flight change adds
   * Feature 2's event id, since the same rows can see several delays. Feature 13 ignores an event id it has seen, so sending the
   * same notice twice sends one email.
   */
  sourceEventId: string
  name: string
  email: string
  /** The template's placeholders, plus `crew_id` and `roster_run_id` so the Delivery log entry can be traced back. */
  payload: Record<string, string>
}

/** The seat as the email names it: "you are rostered as first officer". */
const ROLE_WORDS: Record<string, string> = {
  captain: 'captain',
  first_officer: 'first officer',
  cabin_crew: 'cabin crew',
  police: 'police officer',
}

const NOTICE_SELECT = {
  id: true,
  pairing_id: true,
  role: true,
  crew: { select: { id: true, first_name: true, last_name: true, email: true, deleted_at: true } },
  roster_run_pairing: { select: { roster_run_id: true, pairing: { select: { code: true } } } },
  pairing_leg: {
    select: {
      flight: {
        select: {
          flight_number: true,
          dep_at: true,
          route: { select: { origin: true, destination: true, airport_route_originToairport: { select: { timezone: true } } } },
        },
      },
    },
  },
} satisfies Prisma.pairing_leg_assignmentSelect

type NoticeRow = Prisma.pairing_leg_assignmentGetPayload<{ select: typeof NOTICE_SELECT }>
type NoticeFlight = NoticeRow['pairing_leg']['flight']

/** `FX701 BKK-ICN 14 Dec 2026 07:30`, in the departure airport's local time. */
function flightLine(flight: NoticeFlight): string {
  const timeZone = flight.route.airport_route_originToairport.timezone
  const day = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(flight.dep_at)
  return `${flight.flight_number} ${flight.route.origin}-${flight.route.destination} ${day} ${localTime(flight.dep_at, timeZone)}`
}

/**
 * Feature 8 · Feature 13. Emails crew about their duties on a published roster, through Feature 13's notification service:
 * the roster going out, being added to or taken off a pairing, a pairing cancelled with its flight, and a flight of theirs
 * delayed, rescheduled or diverted by Feature 2. A draft roster sends nothing; crew hear about it when it is published.
 *
 * Callers `collect` inside the transaction that makes the change, so the email describes exactly what was written, and `send`
 * after it commits, so a rolled-back change sends nothing. Sending runs in the background, one email at a time, and never
 * throws: a failed email is logged and stays out of the way of the roster change that already happened.
 */
@Injectable()
export class CrewNotifier {
  private readonly logger = new Logger(CrewNotifier.name)
  private queue: Promise<void> = Promise.resolve()

  constructor(@Optional() private readonly notifications?: NotificationService) {}

  /**
   * One notice per crew member and pairing among the live assignment rows `where` matches, read on the caller's transaction.
   * Crew with no email address, or deleted, get none.
   */
  async collect(
    client: Prisma.TransactionClient,
    type: CrewNoticeType,
    where: Prisma.pairing_leg_assignmentWhereInput,
    /** For a flight change: Feature 2's event id, and the placeholders its template needs. */
    change?: { eventId: string; payload: Record<string, string> },
  ): Promise<CrewNotice[]> {
    const rows = await client.pairing_leg_assignment.findMany({ where: { ...where, unassigned_at: null }, select: NOTICE_SELECT })
    const groups = new Map<string, NoticeRow[]>()
    for (const row of rows) {
      if (row.crew.deleted_at !== null || !row.crew.email?.trim()) continue
      const key = `${row.pairing_id}:${row.crew.id}`
      groups.set(key, [...(groups.get(key) ?? []), row])
    }
    return [...groups.values()].map((group) => {
      const [first] = group
      const flights = group.map((row) => row.pairing_leg.flight).sort((a, b) => a.dep_at.getTime() - b.dep_at.getTime())
      return {
        type,
        sourceEventId: `${type}:${change ? `${change.eventId}:` : ''}${group
          .map((row) => row.id)
          .sort()
          .join(',')}`,
        name: `${first.crew.first_name} ${first.crew.last_name}`.trim(),
        email: (first.crew.email ?? '').trim(),
        payload: {
          pairing_code: first.roster_run_pairing.pairing.code,
          role: ROLE_WORDS[first.role] ?? first.role.replace(/_/g, ' '),
          flights: flights.map(flightLine).join(', '),
          crew_id: first.crew.id,
          roster_run_id: first.roster_run_pairing.roster_run_id,
          ...change?.payload,
        },
      }
    })
  }

  /**
   * The crew of a published roster on a flight Feature 2 delayed, rescheduled or diverted, one notice each. The new time is the
   * event's own, so a replayed event still states the time it announced; the flight's row is the fallback. A flight on a draft
   * roster, or in no pairing, emails nobody.
   */
  async collectFlightChange(client: Prisma.TransactionClient, event: FlightStatusEvent): Promise<CrewNotice[]> {
    const type = FLIGHT_CHANGE_TYPES[event.type]
    if (!type) return []
    const flight = await client.flight.findUnique({
      where: { id: event.flight_id },
      select: { dep_at: true, route: { select: { origin: true, airport_route_originToairport: { select: { timezone: true } } } } },
    })
    if (!flight) return []
    const timeZone = flight.route.airport_route_originToairport.timezone
    const departs = event.new_dep_at ? new Date(event.new_dep_at) : flight.dep_at
    const day = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short', year: 'numeric' }).format(departs)
    return this.collect(
      client,
      type,
      { pairing_leg: { flight_id: event.flight_id }, roster_run_pairing: { roster_run: { status: 'published' } } },
      {
        eventId: event.event_id,
        payload: {
          flight_number: event.flight_number,
          service_date: event.service_date,
          // `14 Dec 2026 09:30 BKK time`: crew report by the departure airport's clock.
          new_departure: `${day} ${localTime(departs, timeZone)} ${flight.route.origin} time`,
          diverted_to: event.new_destination ?? '',
        },
      },
    )
  }

  /** Queues the emails behind any still going out. Returns at once; `idle` resolves when the queue is empty. */
  send(notices: CrewNotice[]): void {
    if (!this.notifications || notices.length === 0) return
    this.queue = this.queue.then(() => this.deliver(notices))
  }

  /** Resolves once every email queued so far has been handed to Feature 13. */
  idle(): Promise<void> {
    return this.queue
  }

  private async deliver(notices: CrewNotice[]): Promise<void> {
    for (const notice of notices) {
      try {
        await this.notifications?.handleEvent({
          source: '8',
          sourceEventId: notice.sourceEventId,
          eventType: notice.type,
          payload: notice.payload,
          recipients: [{ passengerName: notice.name, email: notice.email, phone: null, customerId: null }],
        })
      } catch (error) {
        this.logger.warn(`Crew email ${notice.sourceEventId} failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}
