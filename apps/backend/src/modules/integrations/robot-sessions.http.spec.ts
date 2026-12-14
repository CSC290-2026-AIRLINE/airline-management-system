import { ConflictException, NotFoundException, type INestApplication } from '@nestjs/common'
import { ConfigService } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { ApiKeyGuard } from './guards/api-key.guard'
import { RateLimitGuard } from './guards/rate-limit.guard'
import { RobotSessionsController } from './robot-sessions.controller'
import { RobotSessionsService } from './robot-sessions.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }))
jest.mock('./robot-sessions.service', () => ({ RobotSessionsService: class {} }))

const KEY = 'a-long-random-test-key'
const ID = '8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e'
const service = { start: jest.fn(), addQuestion: jest.fn(), end: jest.fn() }
let app: INestApplication

beforeEach(async () => {
  jest.clearAllMocks()
  service.start.mockResolvedValue({ id: ID, started_at: 'x' })
  service.addQuestion.mockResolvedValue({ seq: 1 })
  service.end.mockResolvedValue({ id: ID, ended_at: 'x' })
  const moduleRef = await Test.createTestingModule({
    controllers: [RobotSessionsController],
    providers: [
      { provide: RobotSessionsService, useValue: service },
      { provide: ConfigService, useValue: { get: (name: string) => (name === 'INTEGRATION_API_KEY' ? KEY : undefined) } },
      ApiKeyGuard,
      RateLimitGuard,
    ],
  }).compile()
  app = moduleRef.createNestApplication()
  await app.init()
})
afterEach(() => app.close())

const post = (path: string) => request(app.getHttpServer()).post(path).set('X-API-Key', KEY)

describe('POST /integrations/sessions', () => {
  it('needs the API key on every route', async () => {
    for (const path of ['/integrations/sessions', `/integrations/sessions/${ID}/questions`, `/integrations/sessions/${ID}/end`]) {
      await request(app.getHttpServer()).post(path).send({ question: 'Hi' }).expect(401)
      await request(app.getHttpServer()).post(path).set('X-API-Key', 'wrong').send({ question: 'Hi' }).expect(401)
    }
    expect(service.start).not.toHaveBeenCalled()
    expect(service.addQuestion).not.toHaveBeenCalled()
    expect(service.end).not.toHaveBeenCalled()
  })

  it('starts a session with 201', async () => {
    const response = await post('/integrations/sessions').expect(201)

    expect(response.body).toEqual({ id: ID, started_at: 'x' })
  })

  it('saves a question with its answer, and one without an answer', async () => {
    await post(`/integrations/sessions/${ID}/questions`).send({ question: ' Where is Gate A1? ', answer: 'Follow the signs.' }).expect(201)
    await post(`/integrations/sessions/${ID}/questions`).send({ question: 'Can I upgrade?' }).expect(201)
    await post(`/integrations/sessions/${ID}/questions`).send({ question: 'Can I upgrade?', answer: null }).expect(201)

    expect(service.addQuestion).toHaveBeenNthCalledWith(1, ID, { question: 'Where is Gate A1?', answer: 'Follow the signs.' })
    expect(service.addQuestion).toHaveBeenNthCalledWith(2, ID, { question: 'Can I upgrade?' })
  })

  it.each([
    ['no question', {}],
    ['a blank question', { question: '   ' }],
    ['a question that is not text', { question: 7 }],
    ['a question over 500 characters', { question: 'a'.repeat(501) }],
    ['an answer over 2000 characters', { question: 'Hi', answer: 'a'.repeat(2001) }],
    ['a field it does not know', { question: 'Hi', session_id: 'x' }],
  ])('answers 400 for %s', async (_label, body) => {
    await post(`/integrations/sessions/${ID}/questions`).send(body).expect(400)

    expect(service.addQuestion).not.toHaveBeenCalled()
  })

  it('ends a session with 200', async () => {
    const response = await post(`/integrations/sessions/${ID}/end`).expect(200)

    expect(response.body).toEqual({ id: ID, ended_at: 'x' })
    expect(service.end).toHaveBeenCalledWith(ID)
  })

  it('answers errors in the project-wide shape', async () => {
    const bad = await post(`/integrations/sessions/${ID}/questions`).send({}).expect(400)
    expect(bad.body.error.code).toBe('BAD_REQUEST')
    expect(bad.body.error.details.problems.length).toBeGreaterThan(0)

    service.end.mockRejectedValueOnce(new NotFoundException('Session not found'))
    expect((await post(`/integrations/sessions/${ID}/end`).expect(404)).body).toEqual({
      error: { code: 'NOT_FOUND', message: 'Session not found' },
    })

    service.addQuestion.mockRejectedValueOnce(new ConflictException('This session has ended; start a new one'))
    expect((await post(`/integrations/sessions/${ID}/questions`).send({ question: 'Hi' }).expect(409)).body).toEqual({
      error: { code: 'CONFLICT', message: 'This session has ended; start a new one' },
    })
  })
})
