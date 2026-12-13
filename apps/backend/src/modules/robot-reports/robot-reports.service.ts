import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { Prisma } from '@backend/db/generated/prisma/client'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { decodeCursor, encodeCursor } from './report-cursor'
import { REPORT_TIME_ZONE, reportWindow, type ReportPeriod, type ReportWindow } from './report-period'
import type { OverviewQueryDto, QaLogsQueryDto, SessionsQueryDto } from './dto/reports-query.dto'

const DEFAULT_LIMIT = 50
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type SessionStatus = 'completed' | 'in_progress'

export interface ReportOverview {
  period: ReportPeriod
  range: { from: string; to: string }
  updated_at: string
  stats: {
    total_sessions: number
    total_sessions_delta_pct: number | null
    avg_duration_seconds: number | null
    questions_asked: number
    questions_per_session: number | null
    unanswered: number
    unanswered_pct: number | null
  }
  daily_sessions: { date: string; sessions: number }[]
}

export interface ReportSession {
  id: string
  session_no: number
  started_at: string
  ended_at: string | null
  duration_seconds: number | null
  questions: number
  unanswered: number
  status: SessionStatus
}

export interface ReportSessionPage {
  total: number
  items: ReportSession[]
  next_cursor: string | null
}

export interface ReportTranscript extends ReportSession {
  turns: { order: number; role: 'passenger' | 'robot'; text: string | null }[]
}

export interface ReportQaLogPage {
  total: number
  unanswered: number
  items: { session_no: number; order: string; question: string; answer: string | null; answered: boolean }[]
  next_cursor: string | null
}

/* Raw rows: Postgres counts and row numbers arrive as bigint. */
interface SessionRow {
  id: string
  session_no: bigint
  started_at: Date
  ended_at: Date | null
  questions: bigint
  unanswered: bigint
}

interface QaRow {
  session_id: string
  session_no: bigint
  started_at: Date
  seq: number
  question: string
  answer: string | null
}

/** A blank answer is no answer: the robot may save an empty string when it had nothing to say. */
const UNANSWERED = Prisma.sql`(d.answer IS NULL OR BTRIM(d.answer) = '')`

/**
 * Every session with its display number: the position by start time, oldest first. The number is worked out when read
 * (the tables have no such column), so it only moves if a session is ever deleted.
 */
const NUMBERED = Prisma.sql`
  numbered AS (
    SELECT s.id, s.started_at, s.ended_at, ROW_NUMBER() OVER (ORDER BY s.started_at ASC, s.id ASC) AS session_no
    FROM interaction_session s
  )`

/** Matches the text anywhere; `%`, `_` and `\` in what the user typed are literal. */
const likeOf = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`
const where = (conditions: Prisma.Sql[]) => (conditions.length ? Prisma.sql`WHERE ${Prisma.join(conditions, ' AND ')}` : Prisma.empty)
const percent = (part: number, whole: number) => (whole === 0 ? null : Math.round((part / whole) * 1000) / 10)

/** Read only: nothing here writes. The robot's own recording of sessions is a separate piece. */
@Injectable()
export class RobotReportsService {
  constructor(
    private readonly db: DbService,
    private readonly clock: SimulationClock,
  ) {}

  async overview({ period }: OverviewQueryDto): Promise<ReportOverview> {
    const now = this.clock.now()
    const window = reportWindow(period, now)
    const [sessionStats, questionStats, daily, previous] = await Promise.all([
      this.db.$queryRaw<{ sessions: bigint; avg_seconds: number | null }[]>`
        SELECT COUNT(*) AS sessions,
               AVG(EXTRACT(EPOCH FROM (s.ended_at - s.started_at))) FILTER (WHERE s.ended_at IS NOT NULL) AS avg_seconds
        FROM interaction_session s
        WHERE s.started_at >= ${window.from} AND s.started_at < ${window.to}`,
      this.db.$queryRaw<{ questions: bigint; unanswered: bigint }[]>`
        SELECT COUNT(*) AS questions, COUNT(*) FILTER (WHERE ${UNANSWERED}) AS unanswered
        FROM session_detail d
        JOIN interaction_session s ON s.id = d.session_id
        WHERE s.started_at >= ${window.from} AND s.started_at < ${window.to}`,
      this.db.$queryRaw<{ day: string; sessions: bigint }[]>`
        SELECT TO_CHAR((s.started_at AT TIME ZONE ${REPORT_TIME_ZONE})::date, 'YYYY-MM-DD') AS day, COUNT(*) AS sessions
        FROM interaction_session s
        WHERE s.started_at >= ${window.from} AND s.started_at < ${window.to}
        GROUP BY 1`,
      this.db.$queryRaw<{ sessions: bigint }[]>`
        SELECT COUNT(*) AS sessions FROM interaction_session s
        WHERE s.started_at >= ${window.previousFrom} AND s.started_at < ${window.previousTo}`,
    ])

    const total = Number(sessionStats[0]?.sessions ?? 0)
    const questions = Number(questionStats[0]?.questions ?? 0)
    const unanswered = Number(questionStats[0]?.unanswered ?? 0)
    const before = Number(previous[0]?.sessions ?? 0)
    const avg = sessionStats[0]?.avg_seconds
    const perDay = new Map(daily.map((row) => [row.day, Number(row.sessions)]))

    return {
      period,
      range: { from: window.firstDay, to: window.lastDay },
      updated_at: now.toISOString(),
      stats: {
        total_sessions: total,
        // Nothing before this window to compare against: no change to report.
        total_sessions_delta_pct: before === 0 ? null : Math.round(((total - before) / before) * 1000) / 10,
        avg_duration_seconds: avg === null || avg === undefined ? null : Math.round(Number(avg)),
        questions_asked: questions,
        questions_per_session: total === 0 ? null : Math.round((questions / total) * 10) / 10,
        unanswered,
        unanswered_pct: percent(unanswered, questions),
      },
      // Every day of the window, so a quiet day is a zero bar and not a gap.
      daily_sessions: window.days.map((date) => ({ date, sessions: perDay.get(date) ?? 0 })),
    }
  }

  async sessions(query: SessionsQueryDto): Promise<ReportSessionPage> {
    const limit = query.limit ?? DEFAULT_LIMIT
    const window = query.period ? reportWindow(query.period, this.clock.now()) : null
    const conditions = this.sessionFilters(query, window)
    const page = [...conditions]
    if (query.cursor) {
      const cursor = decodeCursor<{ s: string; i: string }>(query.cursor, { s: 'string', i: 'string' })
      if (Number.isNaN(Date.parse(cursor.s)) || !UUID.test(cursor.i)) throw new BadRequestException('cursor is not valid')
      page.push(Prisma.sql`(n.started_at, n.id) < (${new Date(cursor.s)}, ${cursor.i}::uuid)`)
    }

    const [rows, totals] = await Promise.all([
      this.db.$queryRaw<SessionRow[]>`
        WITH ${NUMBERED},
        counts AS (
          SELECT d.session_id, COUNT(*) AS questions, COUNT(*) FILTER (WHERE ${UNANSWERED}) AS unanswered
          FROM session_detail d GROUP BY d.session_id
        )
        SELECT n.id, n.session_no, n.started_at, n.ended_at, COALESCE(c.questions, 0) AS questions, COALESCE(c.unanswered, 0) AS unanswered
        FROM numbered n
        LEFT JOIN counts c ON c.session_id = n.id
        ${where(page)}
        ORDER BY n.started_at DESC, n.id DESC
        LIMIT ${limit + 1}`,
      this.db.$queryRaw<{ total: bigint }[]>`
        WITH ${NUMBERED}
        SELECT COUNT(*) AS total FROM numbered n ${where(conditions)}`,
    ])

    const items = rows.slice(0, limit).map(toSession)
    const last = rows[limit - 1]
    return {
      total: Number(totals[0]?.total ?? 0),
      items,
      next_cursor: rows.length > limit ? encodeCursor({ s: last.started_at.toISOString(), i: last.id }) : null,
    }
  }

  async transcript(id: string): Promise<ReportTranscript> {
    // An id that cannot be a session id is simply not a session.
    if (!UUID.test(id)) throw new NotFoundException('session not found')
    const session = await this.db.interaction_session.findUnique({
      where: { id },
      include: { session_detail: { orderBy: { seq: 'asc' } } },
    })
    if (!session) throw new NotFoundException('session not found')

    // Sessions that started before this one, with the id as tie-break, give its display number.
    const earlier = await this.db.interaction_session.count({
      where: { OR: [{ started_at: { lt: session.started_at } }, { started_at: session.started_at, id: { lt: session.id } }] },
    })
    const answerOf = (answer: string | null) => (answer === null || answer.trim() === '' ? null : answer)
    const details = session.session_detail
    const unanswered = details.filter((detail) => answerOf(detail.answer) === null).length

    return {
      ...toSession({
        id: session.id,
        session_no: BigInt(earlier + 1),
        started_at: session.started_at,
        ended_at: session.ended_at,
        questions: BigInt(details.length),
        unanswered: BigInt(unanswered),
      }),
      // A question is the passenger's turn and its answer the robot's, so an unanswered question still has both.
      turns: details.flatMap((detail) => [
        { order: detail.seq * 2 - 1, role: 'passenger' as const, text: detail.question },
        { order: detail.seq * 2, role: 'robot' as const, text: answerOf(detail.answer) },
      ]),
    }
  }

  async qaLogs(query: QaLogsQueryDto): Promise<ReportQaLogPage> {
    const limit = query.limit ?? DEFAULT_LIMIT
    const conditions: Prisma.Sql[] = []
    if (query.session_no !== undefined) conditions.push(Prisma.sql`n.session_no = ${query.session_no}`)
    if (query.answer === 'answered') conditions.push(Prisma.sql`NOT ${UNANSWERED}`)
    if (query.answer === 'unanswered') conditions.push(UNANSWERED)
    if (query.search) {
      const like = likeOf(query.search)
      conditions.push(Prisma.sql`(d.question ILIKE ${like} OR d.answer ILIKE ${like})`)
    }
    const page = [...conditions]
    if (query.cursor) {
      const cursor = decodeCursor<{ s: string; i: string; q: number }>(query.cursor, { s: 'string', i: 'string', q: 'number' })
      if (Number.isNaN(Date.parse(cursor.s)) || !UUID.test(cursor.i) || !Number.isInteger(cursor.q)) {
        throw new BadRequestException('cursor is not valid')
      }
      page.push(
        Prisma.sql`((n.started_at, n.id) < (${new Date(cursor.s)}, ${cursor.i}::uuid) OR (n.id = ${cursor.i}::uuid AND d.seq > ${cursor.q}))`,
      )
    }

    const [rows, totals] = await Promise.all([
      this.db.$queryRaw<QaRow[]>`
        WITH ${NUMBERED}
        SELECT n.id AS session_id, n.session_no, n.started_at, d.seq, d.question, d.answer
        FROM session_detail d
        JOIN numbered n ON n.id = d.session_id
        ${where(page)}
        ORDER BY n.started_at DESC, n.id DESC, d.seq ASC
        LIMIT ${limit + 1}`,
      this.db.$queryRaw<{ total: bigint; unanswered: bigint }[]>`
        WITH ${NUMBERED}
        SELECT COUNT(*) AS total, COUNT(*) FILTER (WHERE ${UNANSWERED}) AS unanswered
        FROM session_detail d
        JOIN numbered n ON n.id = d.session_id
        ${where(conditions)}`,
    ])

    const last = rows[limit - 1]
    return {
      total: Number(totals[0]?.total ?? 0),
      unanswered: Number(totals[0]?.unanswered ?? 0),
      items: rows.slice(0, limit).map((row) => {
        const answered = row.answer !== null && row.answer.trim() !== ''
        return {
          session_no: Number(row.session_no),
          order: `Q${row.seq}`,
          question: row.question,
          answer: answered ? row.answer : null,
          answered,
        }
      }),
      next_cursor: rows.length > limit ? encodeCursor({ s: last.started_at.toISOString(), i: last.session_id, q: last.seq }) : null,
    }
  }

  private sessionFilters(query: SessionsQueryDto, window: ReportWindow | null): Prisma.Sql[] {
    const conditions: Prisma.Sql[] = []
    if (window) conditions.push(Prisma.sql`n.started_at >= ${window.from} AND n.started_at < ${window.to}`)
    if (query.status === 'completed') conditions.push(Prisma.sql`n.ended_at IS NOT NULL`)
    if (query.status === 'in_progress') conditions.push(Prisma.sql`n.ended_at IS NULL`)
    if (query.search) {
      const like = likeOf(query.search)
      // Digits are a session number ("1331"); anything else is part of a session id. Digits would match half the ids.
      conditions.push(/^\d+$/.test(query.search) ? Prisma.sql`n.session_no::text LIKE ${like}` : Prisma.sql`n.id::text ILIKE ${like}`)
    }
    return conditions
  }
}

function toSession(row: SessionRow): ReportSession {
  const open = row.ended_at === null
  return {
    id: row.id,
    session_no: Number(row.session_no),
    started_at: row.started_at.toISOString(),
    ended_at: row.ended_at?.toISOString() ?? null,
    duration_seconds: row.ended_at ? Math.round((row.ended_at.getTime() - row.started_at.getTime()) / 1000) : null,
    questions: Number(row.questions),
    unanswered: Number(row.unanswered),
    status: open ? 'in_progress' : 'completed',
  }
}
