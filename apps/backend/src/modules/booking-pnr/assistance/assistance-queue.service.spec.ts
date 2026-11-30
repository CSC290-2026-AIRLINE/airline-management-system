import type { DbService } from '@backend/db/db.service'
import { AssistanceQueueService } from './assistance-queue.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

describe('AssistanceQueueService', () => {
  const now = new Date('2026-11-03T00:00:00Z')
  const findMany = jest.fn()
  const service = new AssistanceQueueService({ booking_service_request: { findMany } } as unknown as DbService, { now: () => now })
  const segment = (id: string, departure: string) => ({
    id: `segment-${id}`,
    flight_id: `flight-${id}`,
    seat_inventory: {
      flight: {
        flight_number: `FT-${id}`,
        dep_at: new Date(departure),
        route: { airport_route_originToairport: { timezone: 'Asia/Bangkok' } },
      },
    },
  })
  const request = (id: string, segmentId: string | null, segments = [segment('a', '2026-11-08T00:00:00Z')]) => ({
    id,
    booking_passenger_id: `passenger-${id}`,
    booking_segment_id: segmentId,
    service_code: 'WCHR',
    status: 'requested',
    note: null,
    decision_note: null,
    requested_at: new Date('2026-11-01T00:00:00Z'),
    booking_passenger: {
      passenger_type: 'adult',
      passenger: { first_name: 'Alex', last_name: 'Example' },
      booking: { booking_reference: `REF-${id}`, booking_segment: segments },
    },
  })

  beforeEach(() => findMany.mockReset())

  it('orders requests by departure, including requests covering all flights', async () => {
    findMany.mockResolvedValue([request('later', 'segment-a'), request('earlier', null, [segment('b', '2026-11-04T00:00:00Z')])])
    const result = await service.list()
    expect(result.map((item) => item.serviceRequestId)).toEqual(['earlier', 'later'])
    expect(result[0]).toMatchObject({
      bookingReference: 'REF-earlier',
      passengerName: 'Alex Example',
      flightNumber: null,
      depAt: '2026-11-04T00:00:00.000Z',
      depTimeZone: 'Asia/Bangkok',
    })
    expect(result[1]).toMatchObject({ flightNumber: 'FT-a' })
  })

  it('reads only live bookings on flights that have not long departed, in one query', async () => {
    findMany.mockResolvedValue([])
    await service.list({ status: 'requested' })
    expect(findMany).toHaveBeenCalledTimes(1)
    const upcoming = { seat_inventory: { flight: { dep_at: { gte: new Date('2026-11-02T00:00:00Z') } } } }
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'requested',
          booking_passenger: { booking: { status: { in: ['held', 'confirmed'] } } },
          OR: [
            { booking_segment: upcoming },
            { booking_segment_id: null, booking_passenger: { booking: { booking_segment: { some: upcoming } } } },
          ],
        },
      }),
    )
  })

  it('filters by flight in the query and keeps booking-wide requests on that flight', async () => {
    findMany.mockResolvedValue([request('b', null, [segment('a', '2026-11-08T00:00:00Z'), segment('b', '2026-11-10T00:00:00Z')])])
    const result = await service.list({ flightId: 'flight-b' })
    expect(findMany.mock.calls[0][0].where.OR[0].booking_segment).toMatchObject({ flight_id: 'flight-b' })
    expect(result).toHaveLength(1)
    expect(result[0].depAt).toBe('2026-11-10T00:00:00.000Z')
  })
})
