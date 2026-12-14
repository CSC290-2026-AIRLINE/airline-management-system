import type { Prisma } from '@backend/db/generated/prisma/client'
import type { NotificationService } from '@backend/modules/customer-service/notification.service'
import type { FlightStatusEvent } from '@backend/modules/flight-scheduling/operations/flight-event-bus'
import { CrewNotifier, type CrewNotice } from './crew-notifier'

// The services only need these for types; the real modules are ESM.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const BKK = 'Asia/Bangkok'
const TOKYO = 'Asia/Tokyo'

function row(
  id: string,
  options: {
    pairing?: string
    crew?: string
    role?: string
    email?: string | null
    deleted?: boolean
    flight?: string
    dep: string
    from?: string
    zone?: string
  },
) {
  const crew = options.crew ?? 'crew-1'
  return {
    id,
    pairing_id: options.pairing ?? 'pairing-1',
    role: options.role ?? 'captain',
    crew: {
      id: crew,
      first_name: crew === 'crew-1' ? 'Somchai' : 'Ann',
      last_name: crew === 'crew-1' ? 'Thongdee' : 'Lee',
      email: options.email === undefined ? `${crew}@flython.test` : options.email,
      deleted_at: options.deleted ? new Date() : null,
    },
    roster_run_pairing: { roster_run_id: 'run-1', pairing: { code: options.pairing === 'pairing-2' ? 'P-2' : 'P-1' } },
    pairing_leg: {
      flight: {
        flight_number: options.flight ?? 'FX701',
        dep_at: new Date(options.dep),
        route: {
          origin: options.from ?? 'BKK',
          destination: options.from === 'NRT' ? 'BKK' : 'NRT',
          airport_route_originToairport: { timezone: options.zone ?? BKK },
        },
      },
    },
  }
}

function clientWith(rows: ReturnType<typeof row>[]) {
  const findMany = jest.fn().mockResolvedValue(rows)
  return { client: { pairing_leg_assignment: { findMany } } as unknown as Prisma.TransactionClient, findMany }
}

describe('CrewNotifier.collect', () => {
  it('reads only live rows, and writes one email per crew member and pairing with their flights in order, in local time', async () => {
    const { client, findMany } = clientWith([
      // The way home first, to show the flights are put in departure order.
      row('a-2', { flight: 'FX702', dep: '2026-12-15T02:00:00Z', from: 'NRT', zone: TOKYO }),
      row('a-1', { flight: 'FX701', dep: '2026-12-14T00:30:00Z' }),
    ])

    const notices = await new CrewNotifier().collect(client, 'roster_published', { pairing_id: 'pairing-1' })

    expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { pairing_id: 'pairing-1', unassigned_at: null } }))
    expect(notices).toEqual([
      {
        type: 'roster_published',
        sourceEventId: 'roster_published:a-1,a-2',
        name: 'Somchai Thongdee',
        email: 'crew-1@flython.test',
        payload: {
          pairing_code: 'P-1',
          role: 'captain',
          // 00:30 UTC is 07:30 in Bangkok; 02:00 UTC is 11:00 in Tokyo.
          flights: 'FX701 BKK-NRT 14 Dec 2026 07:30, FX702 NRT-BKK 15 Dec 2026 11:00',
          crew_id: 'crew-1',
          roster_run_id: 'run-1',
        },
      },
    ])
  })

  it('keeps people and pairings apart, and names the seat in words', async () => {
    const { client } = clientWith([
      row('a-1', { dep: '2026-12-14T00:30:00Z' }),
      row('b-1', { crew: 'crew-2', role: 'first_officer', dep: '2026-12-14T00:30:00Z' }),
      row('c-1', { pairing: 'pairing-2', dep: '2026-12-20T00:30:00Z' }),
      row('d-1', { crew: 'crew-2', pairing: 'pairing-2', role: 'police', dep: '2026-12-20T00:30:00Z' }),
    ])

    const notices = await new CrewNotifier().collect(client, 'crew_duty_added', {})

    expect(notices.map((notice) => [notice.sourceEventId, notice.payload.pairing_code, notice.name, notice.payload.role])).toEqual([
      ['crew_duty_added:a-1', 'P-1', 'Somchai Thongdee', 'captain'],
      ['crew_duty_added:b-1', 'P-1', 'Ann Lee', 'first officer'],
      ['crew_duty_added:c-1', 'P-2', 'Somchai Thongdee', 'captain'],
      ['crew_duty_added:d-1', 'P-2', 'Ann Lee', 'police officer'],
    ])
  })

  it('leaves out crew with no email address and crew who were deleted', async () => {
    const { client } = clientWith([
      row('a-1', { email: null, dep: '2026-12-14T00:30:00Z' }),
      row('b-1', { crew: 'crew-2', email: '   ', dep: '2026-12-14T00:30:00Z' }),
      row('c-1', { crew: 'crew-3', deleted: true, dep: '2026-12-14T00:30:00Z' }),
    ])

    expect(await new CrewNotifier().collect(client, 'crew_duty_removed', {})).toEqual([])
  })
})

describe('CrewNotifier.collectFlightChange', () => {
  const change = (type: string, extra: Partial<FlightStatusEvent> = {}) =>
    ({
      event_id: 'event-9',
      type,
      flight_id: 'flight-1',
      flight_number: 'FX701',
      service_date: '2026-12-14',
      new_dep_at: '2026-12-14T02:30:00.000Z',
      new_destination: null,
      ...extra,
    }) as FlightStatusEvent

  function clientFor(rows: ReturnType<typeof row>[], flightDepAt = '2026-12-14T00:30:00Z') {
    const findMany = jest.fn().mockResolvedValue(rows)
    const findUnique = jest.fn().mockResolvedValue({
      dep_at: new Date(flightDepAt),
      route: { origin: 'BKK', airport_route_originToairport: { timezone: BKK } },
    })
    const client = { pairing_leg_assignment: { findMany }, flight: { findUnique } } as unknown as Prisma.TransactionClient
    return { client, findMany, findUnique }
  }

  it('emails the crew on the flight of a published roster with the new time in local time, keyed by the event', async () => {
    const { client, findMany } = clientFor([row('a-1', { dep: '2026-12-14T02:30:00Z' })])

    const [notice] = await new CrewNotifier().collectFlightChange(client, change('flight.delayed'))

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          pairing_leg: { flight_id: 'flight-1' },
          roster_run_pairing: { roster_run: { status: 'published' } },
          unassigned_at: null,
        },
      }),
    )
    expect(notice).toMatchObject({
      type: 'flight_delayed',
      sourceEventId: 'flight_delayed:event-9:a-1',
      email: 'crew-1@flython.test',
      // 02:30 UTC is 09:30 in Bangkok.
      payload: { flight_number: 'FX701', service_date: '2026-12-14', new_departure: '14 Dec 2026 09:30 BKK time', diverted_to: '' },
    })
  })

  it("states the time the event announced, not the flight's time now, so a replayed event stays true", async () => {
    const { client } = clientFor([row('a-1', { dep: '2026-12-14T05:00:00Z' })], '2026-12-14T05:00:00Z')

    const [notice] = await new CrewNotifier().collectFlightChange(client, change('flight.rescheduled'))

    expect(notice.type).toBe('flight_rescheduled')
    expect(notice.payload.new_departure).toBe('14 Dec 2026 09:30 BKK time')
  })

  it('names the airport a diverted flight goes to, and falls back to the flight time when the event has none', async () => {
    const { client } = clientFor([row('a-1', { dep: '2026-12-14T00:30:00Z' })])

    const [notice] = await new CrewNotifier().collectFlightChange(
      client,
      change('flight.diverted', { new_dep_at: null, new_destination: 'CNX' }),
    )

    expect(notice.type).toBe('flight_diverted')
    expect(notice.payload).toMatchObject({ diverted_to: 'CNX', new_departure: '14 Dec 2026 07:30 BKK time' })
  })

  it('reads nothing for a change crew are not emailed about here', async () => {
    const { client, findMany, findUnique } = clientFor([row('a-1', { dep: '2026-12-14T00:30:00Z' })])

    for (const type of ['flight.cancelled', 'flight.aircraft_changed', 'flight.holding']) {
      expect(await new CrewNotifier().collectFlightChange(client, change(type))).toEqual([])
    }
    expect(findUnique).not.toHaveBeenCalled()
    expect(findMany).not.toHaveBeenCalled()
  })
})

describe('CrewNotifier.send', () => {
  const notice = (id: string): CrewNotice => ({
    type: 'crew_duty_removed',
    sourceEventId: `crew_duty_removed:${id}`,
    name: 'Ann Lee',
    email: 'ann@flython.test',
    payload: {
      pairing_code: 'P-1',
      role: 'cabin crew',
      flights: 'FX701 BKK-NRT 14 Dec 2026 07:30',
      crew_id: 'crew-2',
      roster_run_id: 'run-1',
    },
  })

  it('hands each email to Feature 13 as one event from Feature 8, addressed to the crew member only', async () => {
    const handleEvent = jest.fn().mockResolvedValue({ ignored: false })
    const notifier = new CrewNotifier({ handleEvent } as unknown as NotificationService)

    notifier.send([notice('a-1')])
    await notifier.idle()

    expect(handleEvent).toHaveBeenCalledWith({
      source: '8',
      sourceEventId: 'crew_duty_removed:a-1',
      eventType: 'crew_duty_removed',
      payload: notice('a-1').payload,
      recipients: [{ passengerName: 'Ann Lee', email: 'ann@flython.test', phone: null, customerId: null }],
    })
  })

  it('returns before the emails go out, sends them one at a time in order, and keeps going after one fails', async () => {
    const order: string[] = []
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => (release = resolve))
    const handleEvent = jest.fn(async (input: { sourceEventId: string }) => {
      order.push(`start ${input.sourceEventId}`)
      if (input.sourceEventId.endsWith('a-1')) await gate
      if (input.sourceEventId.endsWith('a-2')) throw new Error('mail server down')
      order.push(`end ${input.sourceEventId}`)
      return { ignored: false }
    })
    const notifier = new CrewNotifier({ handleEvent } as unknown as NotificationService)
    const warn = jest.spyOn((notifier as unknown as { logger: { warn: () => void } }).logger, 'warn').mockImplementation(() => undefined)

    notifier.send([notice('a-1'), notice('a-2')])
    notifier.send([notice('a-3')])
    await Promise.resolve()
    expect(order).toEqual(['start crew_duty_removed:a-1'])

    release()
    await notifier.idle()

    expect(order).toEqual([
      'start crew_duty_removed:a-1',
      'end crew_duty_removed:a-1',
      'start crew_duty_removed:a-2',
      'start crew_duty_removed:a-3',
      'end crew_duty_removed:a-3',
    ])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('crew_duty_removed:a-2 failed: mail server down'))
  })

  it('does nothing without Feature 13, or with nothing to send', async () => {
    const handleEvent = jest.fn()
    new CrewNotifier().send([notice('a-1')])
    const notifier = new CrewNotifier({ handleEvent } as unknown as NotificationService)
    notifier.send([])
    await notifier.idle()

    expect(handleEvent).not.toHaveBeenCalled()
  })
})
