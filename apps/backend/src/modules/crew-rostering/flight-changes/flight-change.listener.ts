import { Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { AssignCrewService } from '@backend/modules/crew-rostering/assign-crew/assign-crew.service'
import { BuildPairingService } from '@backend/modules/crew-rostering/build-pairing/build-pairing.service'
import { CrewNotifier } from '@backend/modules/crew-rostering/crew-notify/crew-notifier'
import { FlightEventBus, type FlightStatusEvent } from '@backend/modules/flight-scheduling/operations/flight-event-bus'

/**
 * The Feature 2 changes that can break a crewed roster: a new time (delay, reschedule), another aircraft (WRONG_FLEET), another
 * destination, or the flight gone. The rule check reads the flight's current times and aircraft, so re-checking is all that is needed,
 * except for a cancellation: the flight comes off its pairing first (`BuildPairingService.releaseCancelledFlights`).
 */
export const RECHECK_EVENTS: ReadonlySet<string> = new Set([
  'flight.delayed',
  'flight.rescheduled',
  'flight.aircraft_changed',
  'flight.diverted',
  'flight.cancelled',
])

/**
 * Feature 8's subscriber to Feature 2's event bus (docs/f8-g01.md: "Flight delayed or cancelled: affected legs re-checked; new breaks show on
 * Fix & publish"). A flight in no pairing is ignored. A draft or a published run is re-checked the same way Fix & publish does on open, so
 * the new breaks are waiting when staff arrive. Events are delivered at least once and a re-check is idempotent, so a repeat is harmless; a
 * failure is thrown back so Feature 2 keeps the event in its outbox for a replay. On a published run, the crew on the flight are also
 * emailed about a delay, reschedule or diversion (`notifyCrew`); Feature 13 ignores a replayed event, so they hear once.
 */
@Injectable()
export class FlightChangeListener implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(FlightChangeListener.name)
  private unsubscribe: (() => void) | undefined
  /** One re-check of a run at a time, so two events for the same roster do not write the same breaks together. */
  private readonly running = new Map<string, Promise<unknown>>()

  constructor(
    private readonly bus: FlightEventBus,
    private readonly db: DbService,
    private readonly assignCrew: AssignCrewService,
    private readonly buildPairing: BuildPairingService,
    /** Emails the crew of a published roster about a delay, reschedule or diversion (Feature 13); absent in unit tests. */
    @Optional() private readonly crewNotifier?: CrewNotifier,
  ) {}

  onModuleInit(): void {
    this.unsubscribe = this.bus.subscribe((event) => this.handle(event))
  }

  onModuleDestroy(): void {
    this.unsubscribe?.()
  }

  async handle(event: FlightStatusEvent): Promise<void> {
    if (!RECHECK_EVENTS.has(event.type)) return

    const leg = await this.db.pairing_leg.findUnique({
      where: { flight_id: event.flight_id },
      select: { pairing: { select: { code: true, roster_run_pairing: { select: { roster_run_id: true } } } } },
    })
    if (!leg) return
    await this.notifyCrew(event)
    // A cancelled flight is no longer work: it comes off its pairing (or takes the pairing out) before the run is judged again.
    const release = async (): Promise<void> => {
      if (event.type === 'flight.cancelled') await this.buildPairing.releaseCancelledFlights({ flightId: event.flight_id })
    }
    const runId = leg.pairing.roster_run_pairing?.roster_run_id
    if (!runId) return release()

    const previous = this.running.get(runId) ?? Promise.resolve()
    const next = previous
      .catch(() => undefined)
      .then(release)
      .then(() => this.assignCrew.check(runId))
    this.running.set(runId, next)
    try {
      await next
      this.logger.log(`${event.type} on ${event.flight_number} (${leg.pairing.code}): roster run ${runId} re-checked`)
    } finally {
      if (this.running.get(runId) === next) this.running.delete(runId)
    }
  }

  /**
   * Tells the crew of a published roster that their flight was delayed, rescheduled or diverted. A cancellation is told by
   * `releaseCancelledFlights`, with the pairing it takes them off. Never throws: the email must not hold up the re-check, and a
   * replay of the same event is ignored by Feature 13, so nothing is sent twice.
   */
  private async notifyCrew(event: FlightStatusEvent): Promise<void> {
    if (!this.crewNotifier) return
    try {
      this.crewNotifier.send(await this.crewNotifier.collectFlightChange(this.db, event))
    } catch (error) {
      this.logger.warn(
        `Crew emails for ${event.type} on ${event.flight_number} failed: ${error instanceof Error ? error.message : String(error)}`,
      )
    }
  }
}
