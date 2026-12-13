import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { RobotSessionsService } from './robot-sessions.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const ID = '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e'
const NOW = new Date('2026-12-13T03:00:00Z')
const STARTED = new Date('2026-12-13T02:50:00Z')

function setup(session: { started_at: Date; ended_at: Date | null } | null = { started_at: STARTED, ended_at: null }, now = NOW) {
  const queryRaw = jest.fn().mockResolvedValue([{ seq: 3 }])
  const db = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => queryRaw(strings.join('?'), values),
    interaction_session: {
      create: jest.fn().mockResolvedValue({ id: ID, started_at: NOW }),
      findUnique: jest.fn().mockResolvedValue(session),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  }
  return { service: new RobotSessionsService(db as never, { now: () => now } as never), db, queryRaw }
}

describe('RobotSessionsService.start', () => {
  it('opens a session at the clock time and gives its id back', async () => {
    const { service, db } = setup()

    await expect(service.start()).resolves.toEqual({ id: ID, started_at: NOW.toISOString() })
    expect(db.interaction_session.create).toHaveBeenCalledWith({ data: { started_at: NOW }, select: { id: true, started_at: true } })
  })
})

describe('RobotSessionsService.addQuestion', () => {
  it('saves the question after the last one and returns its number', async () => {
    const { service, queryRaw } = setup()

    await expect(service.addQuestion(ID, { question: '  Where is Gate A1?  ', answer: ' Follow the signs. ' })).resolves.toEqual({ seq: 3 })
    expect(queryRaw.mock.calls[0][0]).toContain('COALESCE((SELECT MAX(d.seq)')
    expect(queryRaw.mock.calls[0][1]).toEqual(['Where is Gate A1?', 'Follow the signs.', ID])
  })

  it.each([undefined, null, '', '   '])('keeps a question with answer %p as unanswered', async (answer) => {
    const { service, queryRaw } = setup()

    await service.addQuestion(ID, { question: 'Can I upgrade?', answer })

    expect(queryRaw.mock.calls[0][1]).toEqual(['Can I upgrade?', null, ID])
  })

  it('refuses a blank question', async () => {
    const { service, queryRaw } = setup()

    await expect(service.addQuestion(ID, { question: '   ' })).rejects.toBeInstanceOf(BadRequestException)
    expect(queryRaw).not.toHaveBeenCalled()
  })

  it('answers 404 for an id that is not a session, without asking the database', async () => {
    const { service, db } = setup()

    await expect(service.addQuestion('1332', { question: 'Hi' })).rejects.toBeInstanceOf(NotFoundException)
    expect(db.interaction_session.findUnique).not.toHaveBeenCalled()
  })

  it('answers 404 for a session nobody has', async () => {
    const { service } = setup(null)

    await expect(service.addQuestion(ID, { question: 'Hi' })).rejects.toBeInstanceOf(NotFoundException)
  })

  it('answers 409 once the session has ended', async () => {
    const { service, queryRaw } = setup({ started_at: STARTED, ended_at: NOW })

    await expect(service.addQuestion(ID, { question: 'Hi' })).rejects.toBeInstanceOf(ConflictException)
    expect(queryRaw).not.toHaveBeenCalled()
  })

  it('writes only to an open session, and answers 409 when the session ended after the first check', async () => {
    const { service, queryRaw } = setup()
    queryRaw.mockResolvedValueOnce([])

    await expect(service.addQuestion(ID, { question: 'Hi' })).rejects.toBeInstanceOf(ConflictException)
    expect(queryRaw.mock.calls[0][0]).toContain('s.ended_at IS NULL')
    expect(queryRaw.mock.calls[0][0]).toContain('FOR SHARE OF s')
  })

  it('answers 409 when another question took the same number, and lets other errors through', async () => {
    const { service, queryRaw } = setup()
    queryRaw.mockRejectedValueOnce(new Error('duplicate key value violates unique constraint "session_detail_pkey"'))
    await expect(service.addQuestion(ID, { question: 'Hi' })).rejects.toBeInstanceOf(ConflictException)

    queryRaw.mockRejectedValueOnce(new Error('connection lost'))
    await expect(service.addQuestion(ID, { question: 'Hi' })).rejects.toThrow('connection lost')
  })
})

describe('RobotSessionsService.end', () => {
  it('ends an open session at the clock time', async () => {
    const { service, db } = setup()

    await expect(service.end(ID)).resolves.toEqual({ id: ID, ended_at: NOW.toISOString() })
    expect(db.interaction_session.updateMany).toHaveBeenCalledWith({ where: { id: ID, ended_at: null }, data: { ended_at: NOW } })
  })

  it('never ends a session before it started, even if the clock was set back', async () => {
    const { service } = setup({ started_at: STARTED, ended_at: null }, new Date('2026-12-13T02:00:00Z'))

    await expect(service.end(ID)).resolves.toEqual({ id: ID, ended_at: STARTED.toISOString() })
  })

  it('answers the same when it has ended already, and writes nothing', async () => {
    const endedAt = new Date('2026-12-13T02:55:00Z')
    const { service, db } = setup({ started_at: STARTED, ended_at: endedAt })

    await expect(service.end(ID)).resolves.toEqual({ id: ID, ended_at: endedAt.toISOString() })
    expect(db.interaction_session.updateMany).not.toHaveBeenCalled()
  })

  it('answers 404 for a session nobody has', async () => {
    const { service } = setup(null)

    await expect(service.end(ID)).rejects.toBeInstanceOf(NotFoundException)
  })
})
