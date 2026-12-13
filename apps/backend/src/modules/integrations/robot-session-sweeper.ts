import { Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'

/**
 * The longest a robot session may stay open. The table keeps no "last question" time, so this is a cap on the whole
 * session, not on silence: a conversation still going after this long is cut, and the robot starts a new one.
 */
export const MAX_SESSION_MINUTES = 20
const SWEEP_INTERVAL_MS = 60_000

/**
 * Closes the robot sessions that were never ended (a power cut, a dropped connection), so they do not read "In progress"
 * for ever in the reports. A closed session ends `MAX_SESSION_MINUTES` after it started.
 */
@Injectable()
export class RobotSessionSweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RobotSessionSweeper.name)
  private timer?: NodeJS.Timeout

  constructor(
    private readonly db: DbService,
    private readonly clock: SimulationClock,
  ) {}

  onModuleInit(): void {
    const run = () =>
      this.closeAbandoned().catch((error: unknown) => {
        this.logger.error('Closing abandoned robot sessions failed', error instanceof Error ? error : undefined)
      })
    void run()
    this.timer = setInterval(() => void run(), SWEEP_INTERVAL_MS)
    // Never keep the process (or a Jest context) alive just for the interval.
    this.timer.unref()
  }

  onModuleDestroy(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  /** Ends every open session that started more than `MAX_SESSION_MINUTES` ago, and returns how many it ended. */
  async closeAbandoned(): Promise<number> {
    const cutoff = new Date(this.clock.now().getTime() - MAX_SESSION_MINUTES * 60_000)
    const closed = await this.db.$executeRaw`
      UPDATE interaction_session
      SET ended_at = started_at + make_interval(mins => ${MAX_SESSION_MINUTES}::int)
      WHERE ended_at IS NULL AND started_at <= ${cutoff}`
    if (closed > 0) this.logger.log(`Closed ${closed} robot session(s) the robot never ended`)
    return closed
  }
}
