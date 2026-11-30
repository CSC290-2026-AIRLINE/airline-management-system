import { Inject, Injectable } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import type { Prisma } from '@backend/db/generated/prisma/client'
import { BOOKING_CLOCK, type BookingClock } from '../contracts'

type QueueStatus = 'requested' | 'accepted' | 'rejected' | 'completed'

// Staff can still close a request for a day after its flight leaves (arrival assistance); older flights drop out.
const DEPARTED_GRACE_MS = 24 * 60 * 60 * 1000
const LIVE_BOOKING_STATUSES = ['held', 'confirmed']

const QUEUE_SELECT = {
  id: true,
  booking_passenger_id: true,
  booking_segment_id: true,
  service_code: true,
  status: true,
  note: true,
  decision_note: true,
  requested_at: true,
  booking_passenger: {
    select: {
      passenger_type: true,
      passenger: { select: { first_name: true, last_name: true } },
      booking: {
        select: {
          booking_reference: true,
          booking_segment: {
            select: {
              id: true,
              flight_id: true,
              seat_inventory: {
                select: {
                  flight: {
                    select: {
                      flight_number: true,
                      dep_at: true,
                      route: { select: { airport_route_originToairport: { select: { timezone: true } } } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.booking_service_requestSelect

@Injectable()
export class AssistanceQueueService {
  constructor(
    private readonly db: DbService,
    @Inject(BOOKING_CLOCK) private readonly clock: BookingClock,
  ) {}

  // The caller must enforce staff authorization before returning passenger details.
  async list(filters: { status?: QueueStatus; flightId?: string } = {}) {
    // Only requests of live bookings on flights that have not long departed, with the flight filter in SQL.
    const segmentFilter: Prisma.booking_segmentWhereInput = {
      ...(filters.flightId ? { flight_id: filters.flightId } : {}),
      seat_inventory: { flight: { dep_at: { gte: new Date(this.clock.now().getTime() - DEPARTED_GRACE_MS) } } },
    }
    const requests = await this.db.booking_service_request.findMany({
      where: {
        ...(filters.status ? { status: filters.status } : {}),
        booking_passenger: { booking: { status: { in: LIVE_BOOKING_STATUSES } } },
        OR: [
          { booking_segment: segmentFilter },
          { booking_segment_id: null, booking_passenger: { booking: { booking_segment: { some: segmentFilter } } } },
        ],
      },
      select: QUEUE_SELECT,
    })

    return requests
      .flatMap((request) => {
        const passenger = request.booking_passenger
        const segments = passenger.booking.booking_segment
          .filter(
            (segment) =>
              (!request.booking_segment_id || segment.id === request.booking_segment_id) &&
              (!filters.flightId || segment.flight_id === filters.flightId),
          )
          .map((segment) => segment.seat_inventory.flight)
        if (segments.length === 0) return []
        const flight = request.booking_segment_id ? segments[0] : undefined
        const first = segments.reduce((earliest, segment) => (segment.dep_at < earliest.dep_at ? segment : earliest))
        return [
          {
            serviceRequestId: request.id,
            bookingPassengerId: request.booking_passenger_id,
            bookingSegmentId: request.booking_segment_id,
            serviceCode: request.service_code,
            status: request.status,
            note: request.note,
            decisionNote: request.decision_note,
            requestedAt: request.requested_at.toISOString(),
            bookingReference: passenger.booking.booking_reference,
            passengerName: `${passenger.passenger.first_name} ${passenger.passenger.last_name}`,
            passengerType: passenger.passenger_type,
            flightNumber: flight?.flight_number ?? null,
            depAt: first.dep_at.toISOString(),
            depTimeZone: first.route.airport_route_originToairport.timezone,
          },
        ]
      })
      .sort((a, b) => a.depAt.localeCompare(b.depAt) || a.requestedAt.localeCompare(b.requestedAt))
  }
}
