import { BadRequestException, NotFoundException } from '@nestjs/common'
import { encodeCursor } from './report-cursor'
import { RobotReportsService } from './robot-reports.service'

// The generated Prisma client is ESM only. The service only builds SQL fragments with it, so a stand-in that keeps the
// text and the values is enough to see which filters ended up in a query.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/db/generated/prisma/client', () => {
  const sql = (strings: TemplateStringsArray, ...values: unknown[]) => ({ strings: [...strings], values })
  return {
    Prisma: {
      sql,
      empty: sql``,
      join: (items: unknown[], sep = ',') => ({ strings: ['', ...items.slice(1).map(() => sep), ''], values: items }),
    },
  }
})

interface Fragment {
  strings: string[]
  values: unknown[]
}

/** A query as text, with `?` where a value goes, and the values in order. */
function flatten(input: unknown): { text: string; values: unknown[] } {
  if (Array.isArray(input) && 'raw' in input) return { text: (input as string[]).join('?'), values: [] }
  const fragment = input as Fragment
  let text = ''
  const values: unknown[] = []
  fragment.strings.forEach((part, index) => {
    text += part
    if (index < fragment.values.length) {
      const value = fragment.values[index]
      if (value && typeof value === 'object' && 'strings' in value) {
        const inner = flatten(value)
        text += inner.text
        values.push(...inner.values)
      } else {
        text += '?'
        values.push(value)
      }
    }
  })
  return { text, values }
}

const NOW = new Date('2026-12-12T18:30:00Z') // 13 December in Bangkok

function setup() {
  const queryRaw = jest.fn()
  const db = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => queryRaw(flatten({ strings: [...strings], values })),
    interaction_session: { findUnique: jest.fn(), count: jest.fn() },
  }
  const service = new RobotReportsService(db as never, { now: () => NOW } as never)
  return { service, queryRaw, db }
}

const sessionRow = (over: Record<string, unknown> = {}) => ({
  id: '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e',
  session_no: 2n,
  started_at: new Date('2026-11-29T05:10:00Z'),
  ended_at: new Date('2026-11-29T05:14:00Z'),
  questions: 2n,
  unanswered: 0n,
  ...over,
})

describe('RobotReportsService.overview', () => {
  it('works the stat cards out of the counts', async () => {
    const { service, queryRaw } = setup()
    queryRaw
      .mockResolvedValueOnce([{ sessions: 30n, avg_seconds: 192.4 }])
      .mockResolvedValueOnce([{ questions: 108n, unanswered: 4n }])
      .mockResolvedValueOnce([{ day: '2026-12-13', sessions: 5n }])
      .mockResolvedValueOnce([{ sessions: 24n }])

    const result = await service.overview({ period: '7days' })

    expect(result.stats).toEqual({
      total_sessions: 30,
      total_sessions_delta_pct: 25,
      avg_duration_seconds: 192,
      questions_asked: 108,
      questions_per_session: 3.6,
      unanswered: 4,
      unanswered_pct: 3.7,
    })
    expect(result.range).toEqual({ from: '2026-12-07', to: '2026-12-13' })
    expect(result.updated_at).toBe(NOW.toISOString())
  })

  it('lists every day of the window, with zero for a quiet one', async () => {
    const { service, queryRaw } = setup()
    queryRaw
      .mockResolvedValueOnce([{ sessions: 5n, avg_seconds: null }])
      .mockResolvedValueOnce([{ questions: 0n, unanswered: 0n }])
      .mockResolvedValueOnce([{ day: '2026-12-13', sessions: 5n }])
      .mockResolvedValueOnce([{ sessions: 0n }])

    const { daily_sessions } = await service.overview({ period: '7days' })

    expect(daily_sessions).toHaveLength(7)
    expect(daily_sessions.at(-1)).toEqual({ date: '2026-12-13', sessions: 5 })
    expect(daily_sessions.slice(0, 6).every((point) => point.sessions === 0)).toBe(true)
  })

  it('reports nothing to compare, nothing to average and no rates when the window is empty', async () => {
    const { service, queryRaw } = setup()
    queryRaw
      .mockResolvedValueOnce([{ sessions: 0n, avg_seconds: null }])
      .mockResolvedValueOnce([{ questions: 0n, unanswered: 0n }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ sessions: 0n }])

    expect((await service.overview({ period: 'today' })).stats).toEqual({
      total_sessions: 0,
      total_sessions_delta_pct: null,
      avg_duration_seconds: null,
      questions_asked: 0,
      questions_per_session: null,
      unanswered: 0,
      unanswered_pct: null,
    })
  })

  it('counts a drop against the previous window as a negative change', async () => {
    const { service, queryRaw } = setup()
    queryRaw
      .mockResolvedValueOnce([{ sessions: 3n, avg_seconds: 10 }])
      .mockResolvedValueOnce([{ questions: 3n, unanswered: 0n }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ sessions: 4n }])

    expect((await service.overview({ period: '30days' })).stats.total_sessions_delta_pct).toBe(-25)
  })

  it('reads the window in Bangkok days', async () => {
    const { service, queryRaw } = setup()
    queryRaw.mockResolvedValue([])

    await service.overview({ period: 'today' })

    const first = queryRaw.mock.calls[0][0] as { values: Date[] }
    expect(first.values[0].toISOString()).toBe('2026-12-12T17:00:00.000Z')
    expect(first.values[1].toISOString()).toBe('2026-12-13T17:00:00.000Z')
  })

  it('compares with the previous window up to the same time of day, not with all of it', async () => {
    const { service, queryRaw } = setup()
    queryRaw.mockResolvedValue([])

    await service.overview({ period: 'today' })

    const previous = queryRaw.mock.calls[3][0] as { values: Date[] }
    expect(previous.values[0].toISOString()).toBe('2026-12-11T17:00:00.000Z')
    expect(previous.values[1].toISOString()).toBe('2026-12-11T18:30:00.000Z')
  })
})

describe('RobotReportsService.sessions', () => {
  it('shapes the rows, newest first, with status and duration', async () => {
    const { service, queryRaw } = setup()
    queryRaw
      .mockResolvedValueOnce([sessionRow({ id: 'open', session_no: 3n, ended_at: null, unanswered: 1n }), sessionRow()])
      .mockResolvedValueOnce([{ total: 2n }])

    const page = await service.sessions({})

    expect(page.total).toBe(2)
    expect(page.next_cursor).toBeNull()
    expect(page.items[0]).toMatchObject({ session_no: 3, ended_at: null, duration_seconds: null, status: 'in_progress', unanswered: 1 })
    expect(page.items[1]).toMatchObject({ session_no: 2, duration_seconds: 240, status: 'completed', questions: 2 })
  })

  it('asks for one row more than the limit, and hands back a cursor to the last row it shows', async () => {
    const { service, queryRaw } = setup()
    queryRaw
      .mockResolvedValueOnce([sessionRow({ id: 'a', session_no: 3n }), sessionRow({ id: 'b', session_no: 2n })])
      .mockResolvedValueOnce([{ total: 5n }])

    const page = await service.sessions({ limit: 1 })

    expect(page.items).toHaveLength(1)
    expect(page.total).toBe(5)
    expect(JSON.parse(Buffer.from(page.next_cursor!, 'base64url').toString())).toEqual({ s: '2026-11-29T05:10:00.000Z', i: 'a' })
    expect((queryRaw.mock.calls[0][0] as { values: unknown[] }).values.at(-1)).toBe(2)
  })

  it('keeps the filters out of the cursor and out of nothing else: the total ignores the cursor, the page does not', async () => {
    const { service, queryRaw } = setup()
    queryRaw.mockResolvedValue([])
    const cursor = encodeCursor({ s: '2026-11-29T05:10:00.000Z', i: '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e' })

    await service.sessions({ status: 'completed', period: '7days', cursor })

    const [page, total] = queryRaw.mock.calls.map(([call]) => (call as { text: string }).text)
    expect(page).toContain('n.ended_at IS NOT NULL')
    expect(page).toContain('(n.started_at, n.id) <')
    expect(total).toContain('n.ended_at IS NOT NULL')
    expect(total).not.toContain('(n.started_at, n.id) <')
  })

  it('searches digits as a session number and anything else as part of an id, with wildcards typed by the user kept literal', async () => {
    const { service, queryRaw } = setup()
    queryRaw.mockResolvedValue([])

    await service.sessions({ search: '1331' })
    await service.sessions({ search: '8ca_%' })

    const first = queryRaw.mock.calls[0][0] as { text: string; values: unknown[] }
    const third = queryRaw.mock.calls[2][0] as { text: string; values: unknown[] }
    expect(first.text).toContain('n.session_no::text LIKE')
    expect(first.values).toContain('%1331%')
    expect(third.text).toContain('n.id::text ILIKE')
    expect(third.values).toContain('%8ca\\_\\%%')
  })

  it.each([
    'not-a-cursor',
    encodeCursor({ s: 'not a date', i: '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e' }),
    encodeCursor({ s: '2026-11-29T05:10:00.000Z', i: 'x' }),
  ])('refuses the cursor %s with 400, before it reaches the database', async (cursor) => {
    const { service, queryRaw } = setup()

    await expect(service.sessions({ cursor })).rejects.toBeInstanceOf(BadRequestException)
    expect(queryRaw).not.toHaveBeenCalled()
  })
})

describe('RobotReportsService.transcript', () => {
  const session = (details: { seq: number; question: string; answer: string | null }[]) => ({
    id: '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e',
    started_at: new Date('2026-11-29T05:10:00Z'),
    ended_at: null,
    session_detail: details,
  })

  it('answers 404 for an id that cannot be a session, without asking the database', async () => {
    const { service, db } = setup()

    await expect(service.transcript('1332')).rejects.toBeInstanceOf(NotFoundException)
    expect(db.interaction_session.findUnique).not.toHaveBeenCalled()
  })

  it('answers 404 for a session nobody has', async () => {
    const { service, db } = setup()
    db.interaction_session.findUnique.mockResolvedValue(null)

    await expect(service.transcript('8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e')).rejects.toBeInstanceOf(NotFoundException)
  })

  it('turns each question into a passenger turn and its answer into a robot turn, keeping an unanswered one', async () => {
    const { service, db } = setup()
    db.interaction_session.findUnique.mockResolvedValue(
      session([
        { seq: 1, question: 'Where is Gate A1?', answer: 'Follow the signs.' },
        { seq: 2, question: 'Can I rebook?', answer: null },
        { seq: 3, question: 'Hello?', answer: '   ' },
      ]),
    )
    db.interaction_session.count.mockResolvedValue(2)

    const transcript = await service.transcript('8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e')

    expect(transcript).toMatchObject({ session_no: 3, status: 'in_progress', questions: 3, unanswered: 2, ended_at: null })
    expect(transcript.turns).toEqual([
      { order: 1, role: 'passenger', text: 'Where is Gate A1?' },
      { order: 2, role: 'robot', text: 'Follow the signs.' },
      { order: 3, role: 'passenger', text: 'Can I rebook?' },
      { order: 4, role: 'robot', text: null },
      { order: 5, role: 'passenger', text: 'Hello?' },
      { order: 6, role: 'robot', text: null },
    ])
  })
})

describe('RobotReportsService.qaLogs', () => {
  const qaRow = (over: Record<string, unknown> = {}) => ({
    session_id: '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e',
    session_no: 2n,
    started_at: new Date('2026-11-29T05:10:00Z'),
    seq: 1,
    question: 'Where is the lounge?',
    answer: 'Level 3.',
    ...over,
  })

  it('numbers each question inside its session and marks the unanswered ones', async () => {
    const { service, queryRaw } = setup()
    queryRaw
      .mockResolvedValueOnce([qaRow(), qaRow({ seq: 2, answer: null }), qaRow({ seq: 3, answer: '' })])
      .mockResolvedValueOnce([{ total: 3n, unanswered: 2n }])

    const page = await service.qaLogs({})

    expect(page).toMatchObject({ total: 3, unanswered: 2, next_cursor: null })
    expect(page.items).toEqual([
      { session_no: 2, order: 'Q1', question: 'Where is the lounge?', answer: 'Level 3.', answered: true },
      { session_no: 2, order: 'Q2', question: 'Where is the lounge?', answer: null, answered: false },
      { session_no: 2, order: 'Q3', question: 'Where is the lounge?', answer: null, answered: false },
    ])
  })

  it('pages with a cursor that names the session and the question', async () => {
    const { service, queryRaw } = setup()
    queryRaw.mockResolvedValueOnce([qaRow(), qaRow({ seq: 2 })]).mockResolvedValueOnce([{ total: 9n, unanswered: 0n }])

    const page = await service.qaLogs({ limit: 1 })

    expect(page.items).toHaveLength(1)
    expect(JSON.parse(Buffer.from(page.next_cursor!, 'base64url').toString())).toEqual({
      s: '2026-11-29T05:10:00.000Z',
      i: '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e',
      q: 1,
    })
  })

  it('filters by session, by answered or unanswered, and by text in the question or the answer', async () => {
    const { service, queryRaw } = setup()
    queryRaw.mockResolvedValue([])

    await service.qaLogs({ session_no: 5, answer: 'unanswered', search: 'rail' })

    const page = queryRaw.mock.calls[0][0] as { text: string; values: unknown[] }
    expect(page.text).toContain('n.session_no =')
    expect(page.text).toContain("d.answer IS NULL OR BTRIM(d.answer) = ''")
    expect(page.text).toContain('d.question ILIKE')
    expect(page.values).toEqual(expect.arrayContaining([5, '%rail%']))
  })

  it('refuses a bad cursor with 400', async () => {
    const { service, queryRaw } = setup()

    await expect(
      service.qaLogs({ cursor: encodeCursor({ s: '2026-11-29T05:10:00.000Z', i: '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e', q: 1.5 }) }),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(queryRaw).not.toHaveBeenCalled()
  })
})
