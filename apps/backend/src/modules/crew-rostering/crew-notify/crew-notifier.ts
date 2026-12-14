import { Injectable, Logger, Optional } from '@nestjs/common'
import type { Prisma } from '@backend/db/generated/prisma/client'
import { NotificationService } from '@backend/modules/customer-service/notification.service'
import { localTime } from '@backend/modules/crew-rostering/crew-format'

/** The Feature 13 notification types Feature 8 sends (`notification_type.source_feature = '8'`). All are email only. */
export type CrewNoticeType = 'roster_published' | 'crew_duty_added' | 'crew_duty_removed' | 'crew_pairing_cancelled'

/** One email to one crew member about one pairing. */
export interface CrewNotice {
  type: CrewNoticeType
  /**
   * The assignment rows it is about, so it is unique per change: a row is added once and taken off once. Feature 13 ignores
   * an event id it has seen, so sending the same notice twice sends one email.
   */
  sourceEventId: string
  name: string
  email: string
  payload: { pairing_code: string; role: string; flights: string; crew_id: string; roster_run_id: string }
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
 * the roster going out, being added to or taken off a pairing, and a pairing cancelled with its flight. A draft roster sends
 * nothing; crew hear about it when it is published.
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
        sourceEventId: `${type}:${group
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
        },
      }
    })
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
