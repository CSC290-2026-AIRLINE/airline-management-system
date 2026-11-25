import type { DbService } from '@backend/db/db.service'
import type { AssignCrewService } from '@backend/modules/crew-rostering/assign-crew/assign-crew.service'
import { FlightEventBus, type FlightStatusEvent } from '@backend/modules/flight-scheduling/operations/flight-event-bus'
import { FlightChangeListener } from './flight-change.listener'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const event = (type: string, flightId = 'flight-1'): FlightStatusEvent =>
  ({ event_id: `e-${type}`, type, flight_id: flightId, flight_number: 'XX101' }) as FlightStatusEvent

function setup(options: { runId?: string | null } = {}) {
  const runId = options.runId === undefined ? 'run-1' : options.runId
  const db = {
    pairing_leg: {
      findUnique: jest
        .fn()
        .mockResolvedValue(runId === null ? null : { pairing: { code: 'P-1', roster_run_pairing: { roster_run_id: runId } } }),
    },
  }
  const assignCrew = { check: jest.fn().mockResolvedValue(undefined) }
  const bus = new FlightEventBus()
  const listener = new FlightChangeListener(bus, db as unknown as DbService, assignCrew as unknown as AssignCrewService)
  listener.onModuleInit()
  return { bus, db, assignCrew, listener }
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
})
