import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import type { AddQuestionDto } from './dto/robot-session.dto'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Postgres reports a duplicate (session_id, seq) as 23505, which Prisma surfaces as P2002 or, for raw queries, in its message. */
function isUniqueViolation(error: unknown): boolean {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown }
  return code === 'P2002' || (typeof message === 'string' && /23505|duplicate key/i.test(message))
}

/**
 * The robot saves a conversation as it happens: it opens a session, adds each question with its answer, and ends it. Those
 * rows are what Feature 16's staff reports read. "Now" is the shared `SimulationClock`, like the reports.
 */
@Injectable()
export class RobotSessionsService {
  constructor(
    private readonly db: DbService,
    private readonly clock: SimulationClock,
  ) {}

  async start(): Promise<{ id: string; started_at: string }> {
    const session = await this.db.interaction_session.create({
      data: { started_at: this.clock.now() },
      select: { id: true, started_at: true },
    })
    return { id: session.id, started_at: session.started_at.toISOString() }
  }

  /** Appends a question after the session's last one. Refused once the session has ended. */
  async addQuestion(id: string, dto: AddQuestionDto): Promise<{ seq: number }> {
    const session = await this.find(id)
    if (session.ended_at) throw new ConflictException('This session has ended; start a new one')

    const question = dto.question.trim()
    if (!question) throw new BadRequestException('question must not be empty')
    const answer = dto.answer?.trim() ? dto.answer.trim() : null

    try {
      // One statement picks the next number and writes it, so two questions do not read the same last number. It also
      // writes only while the session is still open: `FOR SHARE` waits for an `end()` in flight and then reads the row
      // again, so a session that ended after the check above gets no row and no question.
      const rows = await this.db.$queryRaw<{ seq: number }[]>`
        INSERT INTO session_detail (session_id, seq, question, answer)
        SELECT s.id, COALESCE((SELECT MAX(d.seq) FROM session_detail d WHERE d.session_id = s.id), 0) + 1, ${question}, ${answer}
        FROM interaction_session s
        WHERE s.id = ${id}::uuid AND s.ended_at IS NULL
        FOR SHARE OF s
        RETURNING seq`
      if (rows.length === 0) throw new ConflictException('This session has ended; start a new one')
      return { seq: Number(rows[0].seq) }
    } catch (error) {
      if (isUniqueViolation(error)) throw new ConflictException('Another question was saved at the same moment; send this one again')
      throw error
    }
  }

  /** Ends a session. Ending one that has ended already changes nothing and answers the same. */
  async end(id: string): Promise<{ id: string; ended_at: string }> {
    const session = await this.find(id)
    if (session.ended_at) return { id, ended_at: session.ended_at.toISOString() }

    // The table requires ended_at >= started_at, which a clock set back could otherwise break.
    const endedAt = new Date(Math.max(this.clock.now().getTime(), session.started_at.getTime()))
    const { count } = await this.db.interaction_session.updateMany({ where: { id, ended_at: null }, data: { ended_at: endedAt } })
    if (count === 0) return { id, ended_at: (await this.find(id)).ended_at!.toISOString() }
    return { id, ended_at: endedAt.toISOString() }
  }

  private async find(id: string) {
    const session = UUID.test(id)
      ? await this.db.interaction_session.findUnique({ where: { id }, select: { started_at: true, ended_at: true } })
      : null
    if (!session) throw new NotFoundException('Session not found')
    return session
  }
}
