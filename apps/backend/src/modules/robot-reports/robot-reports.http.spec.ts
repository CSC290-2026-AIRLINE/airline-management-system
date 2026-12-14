import type { INestApplication } from '@nestjs/common'
import { ForbiddenException } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { RobotReportsController } from './robot-reports.controller'
import { RobotReportsService } from './robot-reports.service'
import { ScreenAccessGuard } from '@backend/modules/admin-console/guards/screen-access.guard'
import { RobotStaffGuard } from './robot-staff.guard'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/modules/admin-console/audit/audit.service', () => ({ AuditService: class {} }))
jest.mock('./robot-reports.service', () => ({ RobotReportsService: class {} }))

const service = { overview: jest.fn(), sessions: jest.fn(), transcript: jest.fn(), qaLogs: jest.fn() }
let allowed = true
let app: INestApplication

beforeEach(async () => {
  jest.clearAllMocks()
  allowed = true
  for (const method of Object.values(service)) method.mockResolvedValue({ ok: true })
  const moduleRef = await Test.createTestingModule({
    controllers: [RobotReportsController],
    providers: [{ provide: RobotReportsService, useValue: service }],
  })
    // Role access is covered in robot-staff.guard.spec.ts and menu-screen-guards.spec.ts; here the screen guard just says yes or no.
    .overrideGuard(ScreenAccessGuard)
    .useValue({
      canActivate: () => {
        if (!allowed) throw new ForbiddenException('FORBIDDEN')
        return true
      },
    })
    .overrideGuard(RobotStaffGuard)
    .useValue({ canActivate: () => true })
    .compile()
  app = moduleRef.createNestApplication()
  await app.init()
})
afterEach(() => app.close())

const get = (path: string) => request(app.getHttpServer()).get(path)

describe('GET /reports/*', () => {
  it('answers 403 on every route for a role without the screen, and never reaches the service', async () => {
    allowed = false

    for (const path of ['/reports/overview?period=7days', '/reports/sessions', '/reports/sessions/abc', '/reports/qa-logs']) {
      await get(path).expect(403)
    }
    for (const method of Object.values(service)) expect(method).not.toHaveBeenCalled()
  })

  it('answers the overview for a period, and 400 for a missing or unknown one', async () => {
    await get('/reports/overview?period=30days').expect(200)
    expect(service.overview).toHaveBeenCalledWith({ period: '30days' })

    await get('/reports/overview').expect(400)
    await get('/reports/overview?period=forever').expect(400)
    await get('/reports/overview?period=7days&extra=1').expect(400)
  })

  it('reads the list filters, turns the limit into a number and ignores empty ones', async () => {
    await get('/reports/sessions?period=3months&status=completed&limit=12&search=&cursor=').expect(200)

    expect(service.sessions).toHaveBeenCalledWith({ period: '3months', status: 'completed', limit: 12 })
  })

  it('answers 400 for a filter value it does not know, or a limit out of range', async () => {
    await get('/reports/sessions?status=done').expect(400)
    await get('/reports/sessions?period=decade').expect(400)
    await get('/reports/sessions?limit=0').expect(400)
    await get('/reports/sessions?limit=201').expect(400)
    await get('/reports/sessions?limit=many').expect(400)
    expect(service.sessions).not.toHaveBeenCalled()
  })

  it('opens one session by its id', async () => {
    await get('/reports/sessions/8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e').expect(200)

    expect(service.transcript).toHaveBeenCalledWith('8ca6bfb6-d693-4c2a-85eb-d9a6df00a95e')
  })

  it('reads the Q&A filters, with the session number as a number', async () => {
    await get('/reports/qa-logs?session_no=1331&answer=unanswered&search=rail%20link&limit=9').expect(200)

    expect(service.qaLogs).toHaveBeenCalledWith({ session_no: 1331, answer: 'unanswered', search: 'rail link', limit: 9 })
  })

  it('answers 400 for a Q&A filter it does not know', async () => {
    await get('/reports/qa-logs?answer=maybe').expect(400)
    await get('/reports/qa-logs?session_no=abc').expect(400)
    await get('/reports/qa-logs?session_no=1.5').expect(400)
    expect(service.qaLogs).not.toHaveBeenCalled()
  })
})
