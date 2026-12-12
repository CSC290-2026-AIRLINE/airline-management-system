import type { Prisma } from '@backend/db/generated/prisma/client'
import { CargoEventsService } from './cargo-events.service'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const NOW = new Date('2026-11-10T12:00:00Z')
jest.mock('@backend/modules/pricing/fare-quote/sim-clock', () => ({ simNow: () => NOW }))

const BOOKING = {
  id: 'b1',
  booking_ref: 'CG-7K3M9Q',
  flight_id: 'f1',
  quoted_charge: '348.40',
  currency: 'USD',
  awb_number: '99900000420',
  flight_number: 'FY 401',
  dep_at: new Date('2026-11-12T01:00:00Z'),
  origin_timezone: 'Asia/Bangkok',
}

function makeTx() {
  return {
    $queryRaw: jest.fn().mockResolvedValue([BOOKING]),
    cargo_shipment_event: {
      findFirst: jest.fn().mockResolvedValue({ id: 'ev-held', status_after: 'held' }),
      create: jest.fn().mockResolvedValue({ id: 'ev-confirmed' }),
    },
    cargo_status_transition: { findFirst: jest.fn().mockResolvedValue({ status_after: 'booked' }) },
    cargo_notice: { findFirst: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({}) },
  }
}

describe('CargoEventsService notices', () => {
  const service = new CargoEventsService({} as never)

  it('an event appended without its notice writes none', async () => {
    const tx = makeTx()
    await service.appendEvent(tx as unknown as Prisma.TransactionClient, {
      bookingId: 'b1',
      eventType: 'confirmed',
      actorType: 'system',
      withoutNotice: true,
    })
    expect(tx.cargo_shipment_event.create).toHaveBeenCalled()
    expect(tx.cargo_notice.create).not.toHaveBeenCalled()
  })

  it('writeNotice writes the confirmed notice with the Air Waybill, once per event', async () => {
    const tx = makeTx()
    await service.writeNotice(tx as unknown as Prisma.TransactionClient, 'b1', { id: 'ev-confirmed', event_type: 'confirmed' })
    expect(tx.cargo_notice.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        cargo_booking_id: 'b1',
        cargo_shipment_event_id: 'ev-confirmed',
        title: 'Booking confirmed',
        message: expect.stringContaining('Air Waybill 999-0000042-0'),
        notified_at: NOW,
      }),
    })

    tx.cargo_notice.findFirst.mockResolvedValue({ id: 'n1' })
    tx.cargo_notice.create.mockClear()
    await service.writeNotice(tx as unknown as Prisma.TransactionClient, 'b1', { id: 'ev-confirmed', event_type: 'confirmed' })
    expect(tx.cargo_notice.create).not.toHaveBeenCalled()
  })
})
