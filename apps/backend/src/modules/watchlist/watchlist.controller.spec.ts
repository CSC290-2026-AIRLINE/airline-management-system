import 'reflect-metadata'
import { INestApplication, UnauthorizedException } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { Reflector } from '@nestjs/core'
import type { JwtService } from '@nestjs/jwt'
import request from 'supertest'
import { DbModule } from '@backend/db/db.module'
import { DbService } from '@backend/db/db.service'
import { JwtAuthGuard } from '@backend/auth/guards/jwt-auth.guard'
import { AuditService } from '@backend/modules/admin-console/audit/audit.service'
import { screenAccessAudit } from '@backend/modules/admin-console/testing/screen-access-providers'
import { WatchlistModule } from './watchlist.module'
import { WatchlistClock } from './watchlist.clock'
import type { Prisma, watchlist_entry } from '@backend/db/generated/prisma/client'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@nestjs/jwt', () => ({ JwtService: class {} }))

const userId = '10000000-0000-4000-8000-000000000001'
const staffId = '20000000-0000-4000-8000-000000000001'
const entryId = '30000000-0000-4000-8000-000000000001'
const now = new Date('2026-10-22T10:00:00Z')
const row: watchlist_entry = {
  id: entryId,
  first_name: 'SOMSAK',
  last_name: 'JAIDEE',
  gender: null,
  date_of_birth: null,
  nationality: 'th',
  passport_number: 'AB1239037',
  list_type: 'wanted',
  status: 'active',
  issuing_authority: 'Demo authority',
  reason: null,
  listed_at: now,
  cleared_at: null,
  cleared_by_staff_id: null,
  clear_reason: null,
  created_by_staff_id: staffId,
  created_at: now,
  updated_at: now,
}

describe('Watchlist HTTP contract', () => {
  let app: INestApplication
  const tx = {
    watchlist_entry: { findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
    audit_log: { create: jest.fn() },
    // Feature 3's upcoming coupons for re-screening: none booked in these tests.
    $queryRaw: jest.fn(),
  }
  const db = {
    staff: { findFirst: jest.fn() },
    // Feature 15's screen guard reads the screen and the role's grant for it.
    screen: { findUnique: jest.fn().mockResolvedValue({ id: 'screen-1', kind: 'assignable', is_active: true }) },
    role_screen: { findUnique: jest.fn().mockResolvedValue({ screen_id: 'screen-1' }) },
    $transaction: jest.fn(),
  }
  const payload = {
    firstName: '  Somsak  ',
    lastName: 'Jaidee',
    listType: 'wanted',
    issuingAuthority: '  Demo authority  ',
    nationality: ' TH ',
    passportNumber: 'ab-123 9037',
  }

  it('rejects unsupported gender codes', async () => {
    await request(app.getHttpServer())
      .post('/api/security/watchlist')
      .set('Authorization', 'Bearer valid')
      .send({ ...payload, gender: 'invalid' })
      .expect(400)
  })

  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [DbModule, WatchlistModule] })
      .overrideProvider(DbService)
      .useValue(db)
      .overrideProvider(AuditService)
      .useValue(screenAccessAudit('security'))
      .overrideProvider(WatchlistClock)
      .useValue({ now: () => now })
      .compile()
    app = module.createNestApplication()
    app.setGlobalPrefix('api')
    const jwt = {
      verifyAsync: jest.fn((token: string) =>
        token === 'valid' ? Promise.resolve({ sub: userId, email: 'security@example.test' }) : Promise.reject(new UnauthorizedException()),
      ),
    }
    app.useGlobalGuards(new JwtAuthGuard(new Reflector(), jwt as unknown as JwtService))
    await app.init()
  })
  beforeEach(() => {
    jest.clearAllMocks()
    db.staff.findFirst.mockResolvedValue({ id: staffId, role: { code: 'security' } })
    db.$transaction.mockImplementation((work: (client: Prisma.TransactionClient) => Promise<unknown>) =>
      work(tx as unknown as Prisma.TransactionClient),
    )
    tx.watchlist_entry.findUnique.mockResolvedValue(row)
    tx.watchlist_entry.findMany.mockResolvedValue([row])
    tx.watchlist_entry.create.mockImplementation(({ data }: { data: Partial<watchlist_entry> }) => Promise.resolve({ ...row, ...data }))
    tx.watchlist_entry.update.mockImplementation(({ data }: { data: Partial<watchlist_entry> }) => Promise.resolve({ ...row, ...data }))
    tx.audit_log.create.mockResolvedValue({ id: 'audit' })
    tx.$queryRaw.mockResolvedValue([])
  })
  afterAll(async () => {
    await app?.close()
  })

  it('wraps JWT guard failures on F7 routes', async () => {
    const result = await request(app.getHttpServer()).get('/api/security/watchlist').expect(401)
    expect(result.body).toEqual({ error: { code: 'UNAUTHORIZED', message: expect.any(String) } })
  })
  it('returns structured DTO field errors', async () => {
    const result = await request(app.getHttpServer())
      .post('/api/security/watchlist')
      .set('Authorization', 'Bearer valid')
      .send({ ...payload, gender: 'invalid' })
      .expect(400)
    expect(result.body).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        details: { fields: expect.arrayContaining([expect.objectContaining({ field: 'gender', message: expect.any(String) })]) },
      },
    })
  })
  it('requires the existing Bearer authentication even for read routes', async () => {
    await request(app.getHttpServer()).get('/api/security/watchlist').expect(401)
    await request(app.getHttpServer()).get('/api/security/watchlist').set('Authorization', 'Bearer invalid').expect(401)
    expect(db.staff.findFirst).not.toHaveBeenCalled()
  })

  it('denies admin and customer accounts', async () => {
    db.staff.findFirst.mockResolvedValue({ id: staffId, role: { code: 'admin' } })
    await request(app.getHttpServer()).get('/api/security/watchlist').set('Authorization', 'Bearer valid').expect(403)
    db.staff.findFirst.mockResolvedValue(null)
    await request(app.getHttpServer()).post('/api/security/watchlist').set('Authorization', 'Bearer valid').send(payload).expect(403)
    expect(tx.watchlist_entry.create).not.toHaveBeenCalled()
  })

  it('returns masked list data and parses pagination query parameters', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/security/watchlist?limit=1&status=active&listType=wanted')
      .set('Authorization', 'Bearer valid')
      .expect(200)
    expect(response.body.items[0].passportMasked).toBe('•••• 9037')
    expect(response.body.items[0]).not.toHaveProperty('passportNumber')
    expect(tx.watchlist_entry.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 2, where: { status: 'active', list_type: 'wanted' } }),
    )
  })

  it('serves all 249 nationality codes before matching the :id route', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/security/watchlist/nationalities')
      .set('Authorization', 'Bearer valid')
      .expect(200)
    expect(response.body.codes).toHaveLength(249)
    expect(response.body.codes).toEqual(expect.arrayContaining(['th', 'hk', 'jp', 'mm']))
  })

  it('normalizes identity data on create and derives the staff id server-side', async () => {
    const response = await request(app.getHttpServer())
      .post('/api/security/watchlist')
      .set('Authorization', 'Bearer valid')
      .send(payload)
      .expect(201)
    expect(response.body).toMatchObject({
      firstName: 'SOMSAK',
      lastName: 'JAIDEE',
      nationality: 'th',
      passportNumber: 'AB1239037',
      screeningStatus: 'completed',
    })
    expect(tx.watchlist_entry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ created_by_staff_id: staffId, listed_at: now }),
    })
  })

  it.each([
    { status: 'cleared' },
    { createdByStaffId: staffId },
    { listedAt: '2020-01-01' },
    { unexpected: 'value' },
    { firstName: '' },
    { firstName: null },
    { nationality: 'zz' },
    { dateOfBirth: '2026-02-30' },
    { passportNumber: '•••• 9037' },
    { passportNumber: 'A'.repeat(21) },
    { listType: 'other' },
  ])('rejects invalid or mass-assigned fields: %j', async (invalid) => {
    await request(app.getHttpServer())
      .post('/api/security/watchlist')
      .set('Authorization', 'Bearer valid')
      .send({ ...payload, ...invalid })
      .expect(400)
    expect(tx.watchlist_entry.create).not.toHaveBeenCalled()
  })

  it('requires list type, first/last name and authority on create', async () => {
    await request(app.getHttpServer()).post('/api/security/watchlist').set('Authorization', 'Bearer valid').send({}).expect(400)
    const missingListType = { ...payload, listType: undefined }
    await request(app.getHttpServer())
      .post('/api/security/watchlist')
      .set('Authorization', 'Bearer valid')
      .send(missingListType)
      .expect(400)
  })

  it.each(['limit=0', 'limit=101', 'limit=oops', 'status=deleted', 'listType=other', 'cursor=bad', 'unknown=value'])(
    'rejects invalid queries: %s',
    async (query) => {
      await request(app.getHttpServer()).get(`/api/security/watchlist?${query}`).set('Authorization', 'Bearer valid').expect(400)
    },
  )

  it('rejects malformed identifiers and empty updates', async () => {
    await request(app.getHttpServer()).get('/api/security/watchlist/not-a-uuid').set('Authorization', 'Bearer valid').expect(400)
    await request(app.getHttpServer()).put(`/api/security/watchlist/${entryId}`).set('Authorization', 'Bearer valid').send({}).expect(400)
  })

  it('allows optional values to be cleared without accepting null required names', async () => {
    await request(app.getHttpServer())
      .put(`/api/security/watchlist/${entryId}`)
      .set('Authorization', 'Bearer valid')
      .send({ nationality: '', passportNumber: null })
      .expect(200)
    expect(tx.watchlist_entry.update).toHaveBeenCalledWith({
      where: { id: entryId },
      data: expect.objectContaining({ nationality: null, passport_number: null }),
    })
    await request(app.getHttpServer())
      .put(`/api/security/watchlist/${entryId}`)
      .set('Authorization', 'Bearer valid')
      .send({ firstName: null })
      .expect(400)
  })

  it('requires a clearing reason and keeps the record with its clearing metadata', async () => {
    await request(app.getHttpServer())
      .put(`/api/security/watchlist/${entryId}`)
      .set('Authorization', 'Bearer valid')
      .send({ status: 'cleared', clearReason: '   ' })
      .expect(400)
    const response = await request(app.getHttpServer())
      .put(`/api/security/watchlist/${entryId}`)
      .set('Authorization', 'Bearer valid')
      .send({ status: 'cleared', clearReason: ' Case withdrawn ' })
      .expect(200)
    expect(response.body).toMatchObject({ status: 'cleared', clearReason: 'Case withdrawn', clearedAt: now.toISOString() })
  })
  it('reactivates a cleared entry through PUT and removes current clearing metadata', async () => {
    tx.watchlist_entry.findUnique.mockResolvedValue({ ...row, status: 'cleared', cleared_at: now, clear_reason: 'Closed' })
    const response = await request(app.getHttpServer())
      .put(`/api/security/watchlist/${entryId}`)
      .set('Authorization', 'Bearer valid')
      .send({ status: 'active' })
      .expect(200)
    expect(response.body).toMatchObject({ status: 'active', clearedAt: null, clearReason: null })
    expect(tx.watchlist_entry.update).toHaveBeenCalledWith({
      where: { id: entryId },
      data: expect.objectContaining({ status: 'active', cleared_at: null, cleared_by_staff_id: null, clear_reason: null }),
    })
    expect(tx.audit_log.create).toHaveBeenCalledWith({ data: expect.objectContaining({ action: 'status_change' }) })
  })

  it.each([
    { status: 'cleared' },
    { status: null },
    { status: 'deleted' },
    { status: 'active', clearReason: 'Invalid combination' },
    { clearReason: 'Missing status' },
    { status: 'cleared', clearReason: null },
    { status: 'cleared', clearReason: 123 },
    { status: 'cleared', clearReason: 'x'.repeat(2001) },
    { clearedAt: now.toISOString() },
    { clearedByStaffId: staffId },
  ])('rejects invalid status updates without writing: %j', async (body) => {
    await request(app.getHttpServer()).put(`/api/security/watchlist/${entryId}`).set('Authorization', 'Bearer valid').send(body).expect(400)
    expect(tx.watchlist_entry.update).not.toHaveBeenCalled()
  })

  it('keeps edits and clearing reasons separate in the same PUT', async () => {
    const response = await request(app.getHttpServer())
      .put(`/api/security/watchlist/${entryId}`)
      .set('Authorization', 'Bearer valid')
      .send({ reason: 'Updated case notes', status: 'cleared', clearReason: 'Case withdrawn' })
      .expect(200)
    expect(response.body).toMatchObject({ reason: 'Updated case notes', clearReason: 'Case withdrawn' })
  })

  it('rejects already cleared entries without overwriting the earlier clearing decision', async () => {
    tx.watchlist_entry.findUnique.mockResolvedValue({ ...row, status: 'cleared' })
    await request(app.getHttpServer())
      .put(`/api/security/watchlist/${entryId}`)
      .set('Authorization', 'Bearer valid')
      .send({ status: 'cleared', clearReason: 'Again' })
      .expect(409)
    expect(tx.watchlist_entry.update).not.toHaveBeenCalled()
  })

  it('requires security authorization for editing, clearing and reactivating', async () => {
    db.staff.findFirst.mockResolvedValue({ id: staffId, role: { code: 'admin' } })
    for (const body of [{ reason: 'Edit' }, { status: 'cleared', clearReason: 'Clear' }, { status: 'active' }]) {
      await request(app.getHttpServer())
        .put(`/api/security/watchlist/${entryId}`)
        .set('Authorization', 'Bearer valid')
        .send(body)
        .expect(403)
    }
    expect(tx.watchlist_entry.update).not.toHaveBeenCalled()
  })

  it('does not expose the former routes or PATCH method', async () => {
    await request(app.getHttpServer()).get('/api/watchlist').set('Authorization', 'Bearer valid').expect(404)
    await request(app.getHttpServer())
      .patch(`/api/security/watchlist/${entryId}`)
      .set('Authorization', 'Bearer valid')
      .send({ reason: 'Edit' })
      .expect(404)
    await request(app.getHttpServer())
      .post(`/api/security/watchlist/${entryId}/clear`)
      .set('Authorization', 'Bearer valid')
      .send({ reason: 'Clear' })
      .expect(404)
  })
})
