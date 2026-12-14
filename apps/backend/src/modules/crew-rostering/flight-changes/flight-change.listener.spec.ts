import type { DbService } from '@backend/db/db.service'
import type { AssignCrewService } from '@backend/modules/crew-rostering/assign-crew/assign-crew.service'
import type { BuildPairingService } from '@backend/modules/crew-rostering/build-pairing/build-pairing.service'
import type { CrewNotifier } from '@backend/modules/crew-rostering/crew-notify/crew-notifier'
import { FlightEventBus, type FlightStatusEvent } from '@backend/modules/flight-scheduling/operations/flight-event-bus'
import { FlightChangeListener } from './flight-change.listener'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))
jest.mock('@backend/db/generated/prisma/client', () => ({ Prisma: { PrismaClientKnownRequestError: class extends Error {} } }))

const event = (type: string, flightId = 'flight-1'): FlightStatusEvent =>
  ({ event_id: `e-${type}`, type, flight_id: flightId, flight_number: 'XX101' }) as FlightStatusEvent

function setup(options: { runId?: string | null; notifier?: { collectFlightChange: jest.Mock; send: jest.Mock } } = {}) {
  const runId = options.runId === undefined ? 'run-1' : options.runId
  const db = {
    pairing_leg: {
      findUnique: jest
        .fn()
        .mockResolvedValue(runId === null ? null : { pairing: { code: 'P-1', roster_run_pairing: { roster_run_id: runId } } }),
    },
  }
  const assignCrew = { check: jest.fn().mockResolvedValue(undefined) }
  const buildPairing = { releaseCancelledFlights: jest.fn().mockResolvedValue([]) }
  const bus = new FlightEventBus()
  const listener = new FlightChangeListener(
    bus,
    db as unknown as DbService,
    assignCrew as unknown as AssignCrewService,
    buildPairing as unknown as BuildPairingService,
    options.notifier as unknown as CrewNotifier,
  )
  listener.onModuleInit()
  return { bus, db, assignCrew, buildPairing, listener }
}

describe('FlightChangeListener', () => {
  it.each(['flight.delayed', 'flight.rescheduled', 'flight.aircraft_changed', 'flight.diverted', 'flight.cancelled'])(
    're-checks the roster run of a flight after %s',
    async (type) => {
      const { bus, assignCrew } = setup()

      await bus.publish(event(type))

      expect(assignCrew.check).toHaveBeenCalledWith('run-1')
    },
  )

  it('takes a cancelled flight off its pairing before the run is re-checked', async () => {
    const { bus, assignCrew, buildPairing } = setup()
    const order: string[] = []
    buildPairing.releaseCancelledFlights.mockImplementation(() => Promise.resolve(order.push('release')))
    assignCrew.check.mockImplementation(() => Promise.resolve(order.push('check')))

    await bus.publish(event('flight.cancelled'))

    expect(buildPairing.releaseCancelledFlights).toHaveBeenCalledWith({ flightId: 'flight-1' })
    expect(order).toEqual(['release', 'check'])
  })

  it('releases nothing for a delay, which only moves times', async () => {
    const { bus, buildPairing } = setup()

    await bus.publish(event('flight.delayed'))

    expect(buildPairing.releaseCancelledFlights).not.toHaveBeenCalled()
  })

  it('ignores events that cannot change a roster', async () => {
    const { bus, db, assignCrew } = setup()

    await bus.publish(event('flight.created'))
    await bus.publish(event('flight.departed'))

    expect(db.pairing_leg.findUnique).not.toHaveBeenCalled()
    expect(assignCrew.check).not.toHaveBeenCalled()
  })

  it('ignores a flight that is in no pairing or in no run', async () => {
    const none = setup({ runId: null })
    await none.bus.publish(event('flight.delayed'))
    expect(none.assignCrew.check).not.toHaveBeenCalled()
  })

  it('stops listening when the module is destroyed', async () => {
    const { bus, assignCrew, listener } = setup()
    listener.onModuleDestroy()

    await bus.publish(event('flight.delayed'))

    expect(assignCrew.check).not.toHaveBeenCalled()
  })

  it('throws a failed re-check back so Feature 2 keeps the event for a replay', async () => {
    const { bus, assignCrew } = setup()
    assignCrew.check.mockRejectedValue(new Error('db down'))

    await expect(bus.publish(event('flight.delayed'))).rejects.toThrow('db down')
  })

  it('re-checks one run at a time', async () => {
    const { bus, assignCrew } = setup()
    const order: string[] = []
    assignCrew.check.mockImplementation(async () => {
      order.push('start')
      await new Promise((resolve) => setTimeout(resolve, 10))
      order.push('end')
    })

    await Promise.all([bus.publish(event('flight.delayed')), bus.publish(event('flight.rescheduled'))])

    expect(order).toEqual(['start', 'end', 'start', 'end'])
  })

  describe('crew emails', () => {
    const notifier = () => ({
      collectFlightChange: jest.fn((_client: unknown, change: FlightStatusEvent) =>
        Promise.resolve(change.type === 'flight.delayed' ? [{ type: 'flight_delayed', sourceEventId: 'flight_delayed:e:a-1' }] : []),
      ),
      send: jest.fn(),
    })

    it('emails the crew about a delay and still re-checks the run', async () => {
      const crewNotifier = notifier()
      const { bus, db, assignCrew } = setup({ notifier: crewNotifier })

      await bus.publish(event('flight.delayed'))

      expect(crewNotifier.collectFlightChange).toHaveBeenCalledWith(db, expect.objectContaining({ type: 'flight.delayed' }))
      expect(crewNotifier.send).toHaveBeenCalledWith([{ type: 'flight_delayed', sourceEventId: 'flight_delayed:e:a-1' }])
      expect(assignCrew.check).toHaveBeenCalledWith('run-1')
    })

    it('asks about every change it hears, and the notifier decides which ones email (a cancellation is emailed on release)', async () => {
      const crewNotifier = notifier()
      const { bus } = setup({ notifier: crewNotifier })

      for (const type of ['flight.rescheduled', 'flight.diverted', 'flight.aircraft_changed', 'flight.cancelled'])
        await bus.publish(event(type))

      expect(crewNotifier.collectFlightChange).toHaveBeenCalledTimes(4)
      expect(crewNotifier.send).toHaveBeenCalledTimes(4)
      expect(crewNotifier.send).toHaveBeenCalledWith([])
    })

    it('does not let a failed email stop the re-check', async () => {
      const crewNotifier = notifier()
      crewNotifier.collectFlightChange.mockRejectedValue(new Error('db down'))
      const { bus, assignCrew, listener } = setup({ notifier: crewNotifier })
      const warn = jest.spyOn((listener as unknown as { logger: { warn: () => void } }).logger, 'warn').mockImplementation(() => undefined)

      await bus.publish(event('flight.delayed'))

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('Crew emails for flight.delayed on XX101 failed: db down'))
      expect(assignCrew.check).toHaveBeenCalledWith('run-1')
    })

    it('emails nobody about a flight in no pairing', async () => {
      const crewNotifier = notifier()
      const { bus } = setup({ runId: null, notifier: crewNotifier })

      await bus.publish(event('flight.delayed'))

      expect(crewNotifier.collectFlightChange).not.toHaveBeenCalled()
    })
  })
})
