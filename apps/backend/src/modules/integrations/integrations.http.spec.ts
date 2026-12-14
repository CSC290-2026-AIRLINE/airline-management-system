import { Controller, Get, type INestApplication } from '@nestjs/common'
import { APP_GUARD } from '@nestjs/core'
import { ConfigService } from '@nestjs/config'
import { JwtService } from '@nestjs/jwt'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { JwtAuthGuard } from '@backend/auth/guards/jwt-auth.guard'
import { ApiKeyGuard } from './guards/api-key.guard'
import { RATE_LIMIT_MAX, RateLimitGuard } from './guards/rate-limit.guard'
import { IntegrationsController } from './integrations.controller'
import { IntegrationsService } from './integrations.service'

// The generated Prisma client, @nestjs/config and @nestjs/jwt are ESM only; none is needed for real here.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@nestjs/config', () => ({ ConfigService: class ConfigService {} }))
jest.mock('@nestjs/jwt', () => ({ JwtService: class JwtService {} }))

const KEY = 'a-long-random-test-key'

/** An ordinary route behind the global JWT guard, to show the integration key opens nothing else. */
@Controller('ordinary')
class OrdinaryController {
  @Get()
  get() {
    return { ok: true }
  }
}

const flight = {
  flight_number: 'FY101',
  dep_at: new Date('2026-12-13T03:00:00Z'),
  scheduled_dep_at: new Date('2026-12-13T03:00:00Z'),
  status: 'scheduled',
  actual_destination: null,
  route: { origin: 'BKK', destination: 'CNX' },
  flight_boarding: { gate: { code: 'A3' } },
}

async function startApp(key: string | undefined) {
  const db = {
    flight: { findMany: jest.fn().mockResolvedValue([flight]) },
    boarding_pass: {
      findUnique: jest.fn(({ where }: { where: { reference: string } }) =>
        Promise.resolve(
          where.reference === 'K7M2QX9P'
            ? {
                reference: 'K7M2QX9P',
                seat_code: '14C',
                boarding_group: 4,
                check_in: { status: 'checked_in', passenger: { first_name: 'Anna' }, booking_coupon: { status: 'ticketed' }, flight },
              }
            : null,
        ),
      ),
    },
    check_in_setting: { findMany: jest.fn().mockResolvedValue([]) },
  }
  const moduleRef = await Test.createTestingModule({
    controllers: [IntegrationsController, OrdinaryController],
    providers: [
      IntegrationsService,
      ApiKeyGuard,
      RateLimitGuard,
      JwtAuthGuard,
      { provide: APP_GUARD, useExisting: JwtAuthGuard },
      { provide: JwtService, useValue: { verifyAsync: jest.fn().mockRejectedValue(new Error('no token')) } },
      { provide: ConfigService, useValue: { get: () => key } },
    ],
  })
    .useMocker((token) => {
      if (typeof token === 'function' && token.name === 'DbService') return db
      if (typeof token === 'function' && token.name === 'SimulationClock') return { now: () => new Date('2026-12-12T18:30:00Z') }
      return undefined
    })
    .compile()
  const app = moduleRef.createNestApplication()
  await app.init()
  return { app, db }
}

let app: INestApplication
let db: Awaited<ReturnType<typeof startApp>>['db']

beforeEach(async () => {
  ;({ app, db } = await startApp(KEY))
})
afterEach(() => app.close())

describe('GET /integrations/flights', () => {
  it('answers 401 without a key, and with a wrong key, even with no Bearer token', async () => {
    await request(app.getHttpServer()).get('/integrations/flights?flight_number=FY101').expect(401)
    await request(app.getHttpServer()).get('/integrations/flights?flight_number=FY101').set('X-API-Key', 'wrong').expect(401)
    expect(db.flight.findMany).not.toHaveBeenCalled()
  })

  it('answers the flights with the right key and no Bearer token', async () => {
    const res = await request(app.getHttpServer()).get('/integrations/flights?flight_number=fy%20101').set('X-API-Key', KEY).expect(200)

    expect(res.body).toEqual({
      service_date: '2026-12-13',
      flights: [expect.objectContaining({ flight_number: 'FY101', origin: 'BKK', destination: 'CNX', gate: 'A3', delay_minutes: 0 })],
    })
    expect(db.flight.findMany.mock.calls[0][0].where.flight_number).toBe('FY101')
  })

  it('answers 400 for a missing filter, a bad code, a bad date and an unknown parameter', async () => {
    const get = (query: string) => request(app.getHttpServer()).get(`/integrations/flights${query}`).set('X-API-Key', KEY)

    await get('').expect(400)
    await get('?origin=BKK').expect(400)
    await get('?origin=BANGKOK&destination=CNX').expect(400)
    await get('?flight_number=FY101&service_date=2026-02-30').expect(400)
    await get('?flight_number=FY101&limit=500').expect(400)
  })

  it('refuses everything while the key is unset', async () => {
    await app.close()
    ;({ app } = await startApp(undefined))

    await request(app.getHttpServer()).get('/integrations/flights?flight_number=FY101').set('X-API-Key', KEY).expect(401)
    await request(app.getHttpServer()).get('/integrations/flights?flight_number=FY101').expect(401)
  })
})

describe('GET /integrations/boarding-passes/:reference', () => {
  it('answers 401 without the right key', async () => {
    await request(app.getHttpServer()).get('/integrations/boarding-passes/K7M2QX9P').expect(401)
    await request(app.getHttpServer()).get('/integrations/boarding-passes/K7M2QX9P').set('X-API-Key', 'wrong').expect(401)
  })

  it('answers the pass, with the first name and nothing else about the passenger', async () => {
    const res = await request(app.getHttpServer()).get('/integrations/boarding-passes/K7M2QX9P').set('X-API-Key', KEY).expect(200)

    expect(res.body).toMatchObject({ reference: 'K7M2QX9P', seat: '14C', pass_status: 'checked_in', passenger_first_name: 'Anna' })
    expect(Object.keys(res.body).sort()).toEqual([
      'boarding_group',
      'boarding_time',
      'delay_minutes',
      'departure_time',
      'destination',
      'flight_number',
      'flight_status',
      'gate',
      'origin',
      'pass_status',
      'passenger_first_name',
      'reference',
      'seat',
    ])
  })

  it('answers 404 for an unknown reference and 400 for a malformed one', async () => {
    await request(app.getHttpServer()).get('/integrations/boarding-passes/ZZZZZZZZ').set('X-API-Key', KEY).expect(404)
    await request(app.getHttpServer()).get('/integrations/boarding-passes/abc').set('X-API-Key', KEY).expect(400)
  })

  it('is read-only: only GET exists on it', async () => {
    await request(app.getHttpServer()).post('/integrations/boarding-passes/K7M2QX9P').set('X-API-Key', KEY).expect(404)
    await request(app.getHttpServer()).delete('/integrations/boarding-passes/K7M2QX9P').set('X-API-Key', KEY).expect(404)
  })
})

describe('the rest of the app', () => {
  it('still needs a Bearer token: the integration key does not open an ordinary route', async () => {
    await request(app.getHttpServer()).get('/ordinary').expect(401)
    await request(app.getHttpServer()).get('/ordinary').set('X-API-Key', KEY).expect(401)
  })
})

describe('rate limiting', () => {
  it('does not count callers without the key, so they cannot rate-limit the robot out', async () => {
    for (let i = 0; i < RATE_LIMIT_MAX + 5; i++) {
      await request(app.getHttpServer()).get('/integrations/boarding-passes/K7M2QX9P').set('X-API-Key', 'wrong').expect(401)
    }

    await request(app.getHttpServer()).get('/integrations/boarding-passes/K7M2QX9P').set('X-API-Key', KEY).expect(200)
  })

  it('answers 429 with Retry-After once a caller with the key passes the limit', async () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) {
      await request(app.getHttpServer()).get('/integrations/boarding-passes/K7M2QX9P').set('X-API-Key', KEY)
    }

    const res = await request(app.getHttpServer()).get('/integrations/boarding-passes/K7M2QX9P').set('X-API-Key', KEY).expect(429)
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
  })
})

describe('error bodies', () => {
  const get = (path: string, key: string | null = KEY) => {
    const req = request(app.getHttpServer()).get(path)
    return key ? req.set('X-API-Key', key) : req
  }

  it('use the project-wide shape { error: { code, message } }', async () => {
    expect((await get('/integrations/flights?flight_number=FY101', null).expect(401)).body).toEqual({
      error: { code: 'UNAUTHORIZED', message: expect.any(String) },
    })
    expect((await get('/integrations/boarding-passes/ZZZZZZZZ').expect(404)).body).toEqual({
      error: { code: 'NOT_FOUND', message: 'boarding pass not found' },
    })
  })

  it('list every validation problem in details, and join them in message', async () => {
    const res = await get('/integrations/flights?origin=BANGKOK&destination=XX').expect(400)

    expect(res.body.error.code).toBe('BAD_REQUEST')
    expect(res.body.error.details.problems).toHaveLength(2)
    expect(res.body.error.message).toBe(res.body.error.details.problems.join('. '))
  })

  it('keep Retry-After on a 429', async () => {
    for (let i = 0; i < RATE_LIMIT_MAX; i++) await get('/integrations/flights?flight_number=FY101')
    const res = await get('/integrations/flights?flight_number=FY101').expect(429)

    expect(res.body).toEqual({ error: { code: 'RATE_LIMITED', message: expect.any(String) } })
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0)
  })
})
