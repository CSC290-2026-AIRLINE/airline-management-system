import { StaffLostReportService } from './staff-lost-report.service'
import type { DbService } from '@backend/db/db.service'
import type { AuditActor, AuditService } from '@backend/modules/admin-console/audit/audit.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/modules/admin-console/audit/audit.service', () => ({ AuditService: class {} }))

const ACTOR: AuditActor = { type: 'staff', id: '99999999-9999-4999-8999-999999999999', role: 'baggage' }

const STAFF_ID = '11111111-1111-4111-8111-111111111111'
const FLIGHT_ID = '22222222-2222-4222-8222-222222222222'
const PASSENGER_ID = '33333333-3333-4333-8333-333333333333'
const BOOKING_PASSENGER_ID = '55555555-5555-4555-8555-555555555555'
const FOUND_BAG_ID = '66666666-6666-4666-8666-666666666666'
const REPORT_ID = '77777777-7777-4777-8777-777777777777'
const SIM_NOW = new Date('2026-10-30T08:00:00Z')
const FLIGHT_DATE = new Date('2026-10-29T00:00:00Z')

function prismaError(code: string) {
  return Object.assign(new Error(code), { code })
}

/** What Prisma returns for a created or read report with REPORT_INCLUDE. */
function reportRow(data: Record<string, unknown>) {
  return {
    id: REPORT_ID,
    reported_by_customer_id: null,
    photo_url: null,
    lost_at: null,
    closed_at: null,
    created_at: SIM_NOW,
    updated_at: SIM_NOW,
    ...data,
    passenger: { first_name: 'Somchai', last_name: 'Jaidee' },
    flight: data.flight ?? {
      flight_number: 'FT101',
      service_date: FLIGHT_DATE,
      actual_destination: null,
      route: { origin: 'BKK', destination: 'HKT' },
    },
    booking_coupon: { booking_passenger: { booking: { booking_reference: 'ABC234' } } },
  }
}

const booking = { contact_email: 'somchai@example.com', contact_phone: '+66 81 234 5678' }

function makeSvc() {
  const db = {
    // The reason staff gave when they cancelled (read back for the case detail).
    audit_log: { findMany: jest.fn().mockResolvedValue([{ entity_id: REPORT_ID, reason: 'Filed for a traveller who has no account' }]) },
    booking: { findUnique: jest.fn().mockResolvedValue(null) },
    booking_coupon: {
      findFirst: jest.fn().mockResolvedValue({
        booking_passenger_id: BOOKING_PASSENGER_ID,
        status: 'confirmed',
        booking_passenger: { booking },
      }),
    },
    flight: {
      findMany: jest.fn().mockResolvedValue([{ id: FLIGHT_ID, flight_number: 'FT101', service_date: FLIGHT_DATE, status: 'arrived' }]),
      findUnique: jest.fn().mockResolvedValue({ status: 'arrived' }),
    },
    checked_bag: { findFirst: jest.fn().mockResolvedValue(null) },
    found_bag: { findUnique: jest.fn().mockResolvedValue(null) },
    lost_bag_report: {
      create: jest.fn((args: { data: Record<string, unknown> }) => Promise.resolve(reportRow(args.data))),
      findFirst: jest.fn().mockResolvedValue(null),
      findUnique: jest.fn().mockResolvedValue(null),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn().mockResolvedValue({}),
    },
    $queryRaw: jest.fn().mockResolvedValue([{ nextval: 42n }]),
    $transaction: jest.fn(),
  }
  db.$transaction.mockImplementation((cb: (tx: typeof db) => unknown) => cb(db))

  const audit = {
    recordSensitiveView: jest.fn().mockResolvedValue({ id: 'a-1', seq: '1' }),
    write: jest.fn().mockResolvedValue({ id: 'a-2', seq: '2' }),
  }

  return {
    svc: new StaffLostReportService(db as unknown as DbService, audit as unknown as AuditService, { now: () => SIM_NOW }),
    db,
    audit,
  }
}

const deskInput = {
  staffId: STAFF_ID,
  actor: ACTOR,
  bookingReference: 'abc234',
  passengerId: PASSENGER_ID,
  flightId: FLIGHT_ID,
  bagType: 'suitcase' as const,
  colour: 'black' as const,
}

describe('StaffLostReportService.createAtDesk', () => {
  it('files an open staff report with the next case number and the booking contact', async () => {
    const { svc, db } = makeSvc()

    const report = await svc.createAtDesk(deskInput)

    expect(db.booking_coupon.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { passenger_id: PASSENGER_ID, flight_id: FLIGHT_ID, booking_passenger: { booking: { booking_reference: 'ABC234' } } },
      }),
    )
    expect(db.lost_bag_report.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          case_number: 'LB-2026-000042',
          booking_passenger_id: BOOKING_PASSENGER_ID,
          passenger_id: PASSENGER_ID,
          flight_id: FLIGHT_ID,
          reported_by_staff_id: STAFF_ID,
          tag_number: null,
          contact_email: 'somchai@example.com',
          contact_phone: '+66 81 234 5678',
          status: 'open',
          reported_at: SIM_NOW,
        }),
      }),
    )
    expect(report).toMatchObject({
      caseNumber: 'LB-2026-000042',
      bookingReference: 'ABC234',
      passengerLastName: 'Jaidee',
      flightNumber: 'FT101',
      flightOrigin: 'BKK',
      flightDestination: 'HKT',
      reportedByStaffId: STAFF_ID,
    })
  })

  it('keeps contact details the staff member typed, and trims the rest', async () => {
    const { svc, db } = makeSvc()

    await svc.createAtDesk({ ...deskInput, contactEmail: ' hotel@example.com ', contactPhone: ' ', brand: ' Rimowa ', description: '' })

    expect(db.lost_bag_report.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          contact_email: 'hotel@example.com',
          contact_phone: '+66 81 234 5678',
          brand: 'Rimowa',
          description: null,
        }),
      }),
    )
  })

  it('stores a typed Thai phone grouped and refuses one without + and the country code', async () => {
    const { svc, db } = makeSvc()

    await svc.createAtDesk({ ...deskInput, contactPhone: '+66899990000' })
    expect(db.lost_bag_report.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ contact_phone: '+66 89 999 0000' }) }),
    )

    db.lost_bag_report.create.mockClear()
    await expect(svc.createAtDesk({ ...deskInput, contactPhone: '089 999 0000' })).rejects.toMatchObject({
      code: 'INVALID_REPORT',
      status: 400,
    })
    expect(db.lost_bag_report.create).not.toHaveBeenCalled()
  })

  it('reports an unknown booking, passenger or flight as BOOKING_NOT_FOUND', async () => {
    const { svc, db } = makeSvc()
    db.booking_coupon.findFirst.mockResolvedValue(null)

    await expect(svc.createAtDesk(deskInput)).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND', status: 404 })
    expect(db.lost_bag_report.create).not.toHaveBeenCalled()
  })

  it('rejects a coupon that was never ticketed', async () => {
    const { svc, db } = makeSvc()
    db.booking_coupon.findFirst.mockResolvedValue({
      booking_passenger_id: BOOKING_PASSENGER_ID,
      status: 'cancelled',
      booking_passenger: { booking },
    })

    await expect(svc.createAtDesk(deskInput)).rejects.toMatchObject({ code: 'INVALID_REPORT', status: 400 })
  })

  it.each(['scheduled', 'delayed', 'holding', 'cancelled'])('rejects a flight that is still %s', async (status) => {
    const { svc, db } = makeSvc()
    db.flight.findUnique.mockResolvedValue({ status })

    await expect(svc.createAtDesk(deskInput)).rejects.toMatchObject({ code: 'INVALID_REPORT', status: 400 })
    expect(db.lost_bag_report.create).not.toHaveBeenCalled()
  })

  it.each(['departed', 'arrived', 'diverted'])('accepts a flight that has %s', async (status) => {
    const { svc, db } = makeSvc()
    db.flight.findUnique.mockResolvedValue({ status })

    await expect(svc.createAtDesk(deskInput)).resolves.toMatchObject({ status: 'open' })
  })

  it('rejects bad input before touching the database', async () => {
    const { svc, db } = makeSvc()

    await expect(svc.createAtDesk({ ...deskInput, bookingReference: 'ABC10' })).rejects.toMatchObject({ code: 'INVALID_REPORT' })
    await expect(svc.createAtDesk({ ...deskInput, flightId: 'nope' })).rejects.toMatchObject({ code: 'INVALID_REPORT' })
    await expect(svc.createAtDesk({ ...deskInput, colour: 'navy' as never })).rejects.toMatchObject({ code: 'INVALID_REPORT' })
    await expect(svc.createAtDesk({ ...deskInput, tagNumber: '1234567890' })).rejects.toMatchObject({ code: 'INVALID_TAG' })
    await expect(svc.createAtDesk({ ...deskInput, staffId: '' })).rejects.toMatchObject({ code: 'INVALID_REPORT' })
    expect(db.booking_coupon.findFirst).not.toHaveBeenCalled()
  })

  it('accepts a tag only when it is on this booking passenger', async () => {
    const { svc, db } = makeSvc()
    db.checked_bag.findFirst.mockResolvedValue({ check_in: { booking_passenger_id: BOOKING_PASSENGER_ID, flight_id: FLIGHT_ID } })

    await svc.createAtDesk({ ...deskInput, tagNumber: '0123456789' })
    expect(db.lost_bag_report.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ tag_number: '0123456789' }) }),
    )

    db.checked_bag.findFirst.mockResolvedValue({
      check_in: { booking_passenger_id: '99999999-9999-4999-8999-999999999999', flight_id: FLIGHT_ID },
    })
    await expect(svc.createAtDesk({ ...deskInput, tagNumber: '0123456789' })).rejects.toMatchObject({ code: 'TAG_NOT_ON_BOOKING' })

    db.checked_bag.findFirst.mockResolvedValue(null)
    await expect(svc.createAtDesk({ ...deskInput, tagNumber: '0123456789' })).rejects.toMatchObject({ code: 'TAG_NOT_ON_BOOKING' })
  })

  it("refuses a tag checked in for another of the passenger's flights", async () => {
    const { svc, db } = makeSvc()
    db.checked_bag.findFirst.mockResolvedValue({
      check_in: { booking_passenger_id: BOOKING_PASSENGER_ID, flight_id: '88888888-8888-4888-8888-888888888888' },
    })

    await expect(svc.createAtDesk({ ...deskInput, tagNumber: '0123456789' })).rejects.toMatchObject({
      code: 'TAG_NOT_ON_BOOKING',
      message: 'Baggage tag was checked in for another flight',
    })
    expect(db.lost_bag_report.create).not.toHaveBeenCalled()
  })

  it('writes the new case to audit_log in the same transaction', async () => {
    const { svc, audit } = makeSvc()

    await svc.createAtDesk(deskInput)

    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: ACTOR,
        sourceFeature: '10',
        action: 'create',
        entityType: 'lost_bag_report',
        entityId: REPORT_ID,
        occurredAt: SIM_NOW,
      }),
      expect.anything(),
    )
  })

  it('refuses a second live case for the same tag, early and on the unique index', async () => {
    const { svc, db } = makeSvc()
    db.checked_bag.findFirst.mockResolvedValue({ check_in: { booking_passenger_id: BOOKING_PASSENGER_ID, flight_id: FLIGHT_ID } })
    db.lost_bag_report.findFirst.mockResolvedValueOnce({ id: REPORT_ID })

    await expect(svc.createAtDesk({ ...deskInput, tagNumber: '0123456789' })).rejects.toMatchObject({ code: 'REPORT_EXISTS', status: 409 })
    expect(db.lost_bag_report.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tag_number: '0123456789', status: { in: ['open', 'matched', 'delivering', 'lost'] } } }),
    )

    db.lost_bag_report.create.mockRejectedValueOnce(prismaError('P2002'))
    await expect(svc.createAtDesk({ ...deskInput, tagNumber: '0123456789' })).rejects.toMatchObject({ code: 'REPORT_EXISTS' })
  })
})

describe('StaffLostReportService.createFromFoundBag', () => {
  const heldTaggedBag = {
    status: 'held',
    tag_number: '0123456789',
    bag_type: 'duffel',
    colour: 'red',
    brand: 'North Face',
    description: 'Luggage strap',
    checked_bag: {
      check_in: {
        booking_passenger_id: BOOKING_PASSENGER_ID,
        passenger_id: PASSENGER_ID,
        flight_id: FLIGHT_ID,
        booking_coupon: { booking_passenger: { booking } },
      },
    },
  }

  it("opens a case for the bag's owner from the check-in and the found bag", async () => {
    const { svc, db } = makeSvc()
    db.found_bag.findUnique.mockResolvedValue(heldTaggedBag)

    await svc.createFromFoundBag({ staffId: STAFF_ID, actor: ACTOR, foundBagId: FOUND_BAG_ID, contactPhone: '+66 2 000 0000' })

    expect(db.lost_bag_report.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          booking_passenger_id: BOOKING_PASSENGER_ID,
          passenger_id: PASSENGER_ID,
          flight_id: FLIGHT_ID,
          tag_number: '0123456789',
          bag_type: 'duffel',
          colour: 'red',
          brand: 'North Face',
          description: 'Luggage strap',
          contact_email: 'somchai@example.com',
          contact_phone: '+66 2 000 0000',
          reported_by_staff_id: STAFF_ID,
        }),
      }),
    )
  })

  it('needs a known, held bag with its type and colour', async () => {
    const { svc, db } = makeSvc()
    const input = { staffId: STAFF_ID, actor: ACTOR, foundBagId: FOUND_BAG_ID }

    await expect(svc.createFromFoundBag(input)).rejects.toMatchObject({ code: 'FOUND_BAG_NOT_FOUND', status: 404 })

    db.found_bag.findUnique.mockResolvedValue({ ...heldTaggedBag, checked_bag: null })
    await expect(svc.createFromFoundBag(input)).rejects.toMatchObject({ code: 'INVALID_REPORT' })

    db.found_bag.findUnique.mockResolvedValue({ ...heldTaggedBag, status: 'unclaimed' })
    await expect(svc.createFromFoundBag(input)).rejects.toMatchObject({ code: 'INVALID_STATUS', status: 409 })

    db.found_bag.findUnique.mockResolvedValue({ ...heldTaggedBag, bag_type: null })
    await expect(svc.createFromFoundBag(input)).rejects.toMatchObject({ code: 'INVALID_STATUS' })

    expect(db.lost_bag_report.create).not.toHaveBeenCalled()
  })

  it('does not open a second case when a live case is already suggested for the bag', async () => {
    const { svc, db } = makeSvc()
    db.found_bag.findUnique.mockResolvedValue(heldTaggedBag)
    db.lost_bag_report.findFirst.mockResolvedValueOnce({ case_number: 'LB-2026-000041' })

    await expect(svc.createFromFoundBag({ staffId: STAFF_ID, actor: ACTOR, foundBagId: FOUND_BAG_ID })).rejects.toMatchObject({
      code: 'REPORT_EXISTS',
      message: 'Lost bag case LB-2026-000041 is already matched with this bag; review it in Match review',
    })
    expect(db.lost_bag_report.findFirst).toHaveBeenCalledWith({
      where: {
        status: { in: ['open', 'lost'] },
        bag_match: { some: { found_bag_id: FOUND_BAG_ID, status: { in: ['suggested', 'under_review'] } } },
      },
      select: { case_number: true },
    })
    expect(db.lost_bag_report.create).not.toHaveBeenCalled()
  })
})

describe('StaffLostReportService reads', () => {
  it('looks up the coupons on a booking with their flights', async () => {
    const { svc, db, audit } = makeSvc()
    db.booking.findUnique.mockResolvedValue({
      id: 'booking-1',
      booking_reference: 'ABC234',
      ...booking,
      booking_passenger: [
        {
          passenger: { id: PASSENGER_ID, first_name: 'Somchai', last_name: 'Jaidee' },
          booking_coupon: [{ booking_passenger_id: BOOKING_PASSENGER_ID, flight_id: FLIGHT_ID, status: 'confirmed' }],
        },
      ],
    })

    await expect(svc.lookupBooking('abc234', ACTOR)).resolves.toEqual({
      bookingReference: 'ABC234',
      contactEmail: 'somchai@example.com',
      contactPhone: '+66 81 234 5678',
      coupons: [
        {
          bookingPassengerId: BOOKING_PASSENGER_ID,
          passengerId: PASSENGER_ID,
          firstName: 'Somchai',
          lastName: 'Jaidee',
          flightId: FLIGHT_ID,
          flightNumber: 'FT101',
          flightDate: FLIGHT_DATE,
          status: 'confirmed',
          flown: true,
        },
      ],
    })
    expect(db.booking.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { booking_reference: 'ABC234' } }))
    // The contact details it returns make every lookup a sensitive view.
    expect(audit.recordSensitiveView).toHaveBeenCalledWith(ACTOR, expect.objectContaining({ entityType: 'booking', entityId: 'booking-1' }))
  })

  it('marks a flight that has not departed yet as not flown', async () => {
    const { svc, db } = makeSvc()
    db.booking.findUnique.mockResolvedValue({
      id: 'booking-1',
      booking_reference: 'ABC234',
      ...booking,
      booking_passenger: [
        {
          passenger: { id: PASSENGER_ID, first_name: 'Somchai', last_name: 'Jaidee' },
          booking_coupon: [{ booking_passenger_id: BOOKING_PASSENGER_ID, flight_id: FLIGHT_ID, status: 'confirmed' }],
        },
      ],
    })
    db.flight.findMany.mockResolvedValue([{ id: FLIGHT_ID, flight_number: 'FT101', service_date: FLIGHT_DATE, status: 'scheduled' }])

    const lookup = await svc.lookupBooking('ABC234', ACTOR)

    expect(lookup.coupons[0]).toMatchObject({ flightId: FLIGHT_ID, flown: false })
  })

  it('reports an unknown or malformed booking reference', async () => {
    const { svc, db, audit } = makeSvc()

    await expect(svc.lookupBooking('ABC234', ACTOR)).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND' })
    await expect(svc.lookupBooking('ABC10', ACTOR)).rejects.toMatchObject({ code: 'BOOKING_NOT_FOUND' })
    expect(db.booking.findUnique).toHaveBeenCalledTimes(1)
    expect(audit.recordSensitiveView).not.toHaveBeenCalled()
  })

  it('gets a report by id, and 404s a missing or malformed id', async () => {
    const { svc, db } = makeSvc()

    await expect(svc.getById('not-a-uuid')).rejects.toMatchObject({ code: 'REPORT_NOT_FOUND', status: 404 })
    await expect(svc.getById(REPORT_ID)).rejects.toMatchObject({ code: 'REPORT_NOT_FOUND' })
    expect(db.lost_bag_report.findUnique).toHaveBeenCalledTimes(1)
  })

  it('projects departure airports and actual destinations for staff cases', async () => {
    const { svc, db } = makeSvc()
    db.lost_bag_report.findMany.mockResolvedValue([
      reportRow({
        flight: {
          flight_number: 'FT101',
          service_date: FLIGHT_DATE,
          actual_destination: null,
          route: { origin: 'BKK', destination: 'HKT' },
        },
      }),
      reportRow({
        id: '88888888-8888-4888-8888-888888888888',
        flight: {
          flight_number: 'FT202',
          service_date: FLIGHT_DATE,
          actual_destination: 'USM',
          route: { origin: 'CNX', destination: 'BKK' },
        },
      }),
    ])

    const cases = await svc.list()

    expect(db.lost_bag_report.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        include: expect.objectContaining({
          flight: {
            select: {
              flight_number: true,
              service_date: true,
              actual_destination: true,
              route: { select: { origin: true, destination: true } },
            },
          },
        }),
      }),
    )
    expect(cases.map((item) => item.flightOrigin)).toEqual(['BKK', 'CNX'])
    expect(cases.map((item) => item.flightDestination)).toEqual(['HKT', 'USM'])
  })

  it('adds the staff reason to cancelled cases only, in one audit query', async () => {
    const { svc, db } = makeSvc()
    const CANCELLED_ID = '00000000-0000-4000-8000-0000000000c2'
    db.lost_bag_report.findMany.mockResolvedValueOnce([
      reportRow({ status: 'open' }),
      reportRow({ id: CANCELLED_ID, status: 'cancelled', closed_at: SIM_NOW }),
    ])
    db.audit_log.findMany.mockResolvedValueOnce([
      { entity_id: CANCELLED_ID, reason: 'Duplicate of LB-2026-000002' },
      { entity_id: CANCELLED_ID, reason: 'An older reason' },
    ])

    const cases = await svc.list()

    expect(cases.map((c) => c.cancelReason)).toEqual([null, 'Duplicate of LB-2026-000002'])
    expect(db.audit_log.findMany).toHaveBeenCalledTimes(1)
    expect(db.audit_log.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ entity_id: { in: [CANCELLED_ID] } }) }),
    )
  })

  it('reads no audit rows when nothing in the list is cancelled', async () => {
    const { svc, db } = makeSvc()
    db.lost_bag_report.findMany.mockResolvedValueOnce([reportRow({ status: 'open' })])

    await expect(svc.list()).resolves.toMatchObject([{ cancelReason: null }])
    expect(db.audit_log.findMany).not.toHaveBeenCalled()
  })

  it('lists with combined filters, newest first, and short-circuits malformed ones', async () => {
    const { svc, db } = makeSvc()

    await svc.list({ status: 'open', flightId: FLIGHT_ID, caseNumber: 'lb-2026-000042' })

    expect(db.lost_bag_report.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { status: 'open', flight_id: FLIGHT_ID, case_number: 'LB-2026-000042' },
        orderBy: [{ reported_at: 'desc' }, { id: 'asc' }],
        take: 500,
      }),
    )

    await expect(svc.list({ caseNumber: 'LB-26-1' })).resolves.toEqual([])
    await expect(svc.list({ flightId: 'nope' })).resolves.toEqual([])
    expect(db.lost_bag_report.findMany).toHaveBeenCalledTimes(1)
  })
})

describe('StaffLostReportService.cancel', () => {
  const cancelInput = { staffId: STAFF_ID, actor: ACTOR, reportId: REPORT_ID, reason: ' Filed for a traveller who has no account ' }

  function withCase(
    db: ReturnType<typeof makeSvc>['db'],
    status: string,
    recovery = { bag_delivery: null, bag_match: [] as { id: string }[] },
  ) {
    db.$queryRaw.mockResolvedValueOnce([{ id: REPORT_ID, status, case_number: 'LB-2026-000042' }])
    db.lost_bag_report.findUnique
      .mockResolvedValueOnce(recovery)
      .mockResolvedValueOnce(reportRow({ case_number: 'LB-2026-000042', status: 'cancelled', closed_at: SIM_NOW }))
  }

  it.each(['open', 'lost'])('cancels a %s case and writes the reason to audit_log', async (status) => {
    const { svc, db, audit } = makeSvc()
    withCase(db, status)

    const report = await svc.cancel(cancelInput)

    expect(db.lost_bag_report.update).toHaveBeenCalledWith({
      where: { id: REPORT_ID },
      data: expect.objectContaining({ status: 'cancelled', closed_at: SIM_NOW }),
    })
    expect(audit.write).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'status_change',
        entityType: 'lost_bag_report',
        entityId: REPORT_ID,
        reason: 'Filed for a traveller who has no account',
        before: { status },
        after: { status: 'cancelled', staffId: STAFF_ID },
      }),
      db,
    )
    // The case detail shows the reason, read back from the audit row the cancellation wrote.
    expect(report).toMatchObject({ status: 'cancelled', cancelReason: 'Filed for a traveller who has no account' })
    expect(db.audit_log.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          entity_id: { in: [REPORT_ID] },
          action: 'status_change',
          after: { path: ['status'], equals: 'cancelled' },
        }),
      }),
    )
  })

  it.each(['matched', 'delivering', 'closed', 'cancelled'])('refuses a %s case', async (status) => {
    const { svc, db, audit } = makeSvc()
    withCase(db, status)

    await expect(svc.cancel(cancelInput)).rejects.toMatchObject({ code: 'INVALID_STATUS' })
    expect(db.lost_bag_report.update).not.toHaveBeenCalled()
    expect(audit.write).not.toHaveBeenCalled()
  })

  it('refuses a case whose bag was already confirmed, whatever its status says', async () => {
    const { svc, db } = makeSvc()
    withCase(db, 'open', { bag_delivery: null, bag_match: [{ id: 'match-1' }] })

    await expect(svc.cancel(cancelInput)).rejects.toMatchObject({ code: 'INVALID_STATUS' })
    expect(db.lost_bag_report.update).not.toHaveBeenCalled()
  })

  it('needs a reason', async () => {
    const { svc, db } = makeSvc()

    await expect(svc.cancel({ ...cancelInput, reason: '   ' })).rejects.toMatchObject({ code: 'INVALID_REPORT' })
    expect(db.$transaction).not.toHaveBeenCalled()
  })

  it('answers not found for a missing or malformed case', async () => {
    const { svc, db } = makeSvc()
    db.$queryRaw.mockResolvedValueOnce([])

    await expect(svc.cancel(cancelInput)).rejects.toMatchObject({ code: 'REPORT_NOT_FOUND' })
    await expect(svc.cancel({ ...cancelInput, reportId: 'nope' })).rejects.toMatchObject({ code: 'REPORT_NOT_FOUND' })
  })
})

describe('StaffLostReportService.summary', () => {
  it('counts the KPIs in the database over every case, with the Match review rule for pending matches', async () => {
    const { svc, db } = makeSvc()
    const lostCount = jest.fn().mockResolvedValueOnce(612).mockResolvedValueOnce(7).mockResolvedValueOnce(3)
    const matchCount = jest.fn().mockResolvedValue(540)
    Object.assign(db.lost_bag_report, { count: lostCount })
    Object.assign(db, { bag_match: { count: matchCount } })

    await expect(svc.summary()).resolves.toEqual({ openNoMatch: 612, matchesToReview: 540, delivering: 7, lost: 3 })

    const reviewable = { status: { in: ['suggested', 'under_review'] }, found_bag: { status: 'held' } }
    expect(lostCount).toHaveBeenNthCalledWith(1, {
      where: { status: 'open', bag_match: { none: { OR: [{ status: 'confirmed' }, reviewable] } } },
    })
    expect(matchCount).toHaveBeenCalledWith({ where: { ...reviewable, lost_bag_report: { status: { in: ['open', 'lost'] } } } })
    expect(lostCount).toHaveBeenNthCalledWith(2, { where: { status: 'delivering' } })
    expect(lostCount).toHaveBeenNthCalledWith(3, { where: { status: 'lost' } })
  })
})
