import 'reflect-metadata'
import type { Type } from '@nestjs/common'
import { MENU_SCREENS } from './self-register'
import { F04_SCREENS } from '../pricing/pricing.screens'
import { F5_SCREENS } from '../payments-checkout/guards/f5-screens'
import { F06_SCREENS } from '../checkin-boarding/checkin-boarding.screens'
import { F08_SCREENS } from '../crew-rostering/crew-rostering.screens'
import { F10_SCREENS } from '../baggage/baggage.screens'
import { F11_SCREENS } from '../loyalty/screens'
import { REQUIRE_SCREEN_KEY, ScreenAccessGuard } from './guards/screen-access.guard'
import { AircraftController } from '../aircraft-management/aircraft.controller'
import { AircraftTypeController } from '../aircraft-management/aircraft-type.controller'
import { StaffGuard } from '../aircraft-management/staff.guard'
import { FleetController } from '../aircraft-management/fleet.controller'
import { TurnaroundController } from '../aircraft-management/turnaround.controller'
import { CargoController } from '../cargo/cargo.controller'
import { CargoClaimsController } from '../cargo/cargo-claims.controller'
import { CargoDeskController } from '../cargo/cargo-desk.controller'
import { CargoSettingsController } from '../cargo/cargo-settings.controller'
import { CargoTestToolsController } from '../cargo/cargo-test-tools.controller'
import { CrewPayController } from '../payments-crew-pay/crew-pay.controller'

// ESM-only dependencies that Jest cannot load here; these tests only read decorator metadata.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

/**
 * QA-024: the F9 (fleet), F17 (cargo) and crew-pay staff routes used to check only that the caller was staff, so any role
 * could read and write them. Each route must now name a screen, and it must be one the admin console registers.
 */
const CONTROLLERS: Type<unknown>[] = [
  AircraftController,
  AircraftTypeController,
  FleetController,
  TurnaroundController,
  CargoController,
  CargoClaimsController,
  CargoDeskController,
  CargoSettingsController,
  CargoTestToolsController,
  CrewPayController,
]

/**
 * Routes left open to any staff on purpose: the flight scheduling page reads the aircraft list and availability, and the
 * Fleet page loads the aircraft-types list beside the aircraft list.
 */
const SHARED_READS = new Set(['AircraftController.findAll', 'AircraftController.getAvailable', 'AircraftTypeController.findAll'])
/** Open to a customer token too (booking, check-in, baggage and cargo read them), so there is no staff screen to ask for. */
const PUBLIC_READS = new Set(['AircraftController.getSeatMap', 'AircraftController.getCapacity'])

const registered = new Set([...MENU_SCREENS, ...F5_SCREENS].map((s) => s.code))

function routes(controller: Type<unknown>): { name: string; handler: object }[] {
  const proto = controller.prototype as Record<string, unknown>
  return Object.getOwnPropertyNames(proto)
    .filter((name) => name !== 'constructor' && typeof proto[name] === 'function' && Reflect.hasMetadata('path', proto[name] as object))
    .map((name) => ({ name, handler: proto[name] as object }))
}

describe('staff routes of F9, F17 and crew pay name a screen', () => {
  it.each(CONTROLLERS.map((c) => [c.name, c] as const))('%s', (_name, controller) => {
    const found = routes(controller)
    expect(found.length).toBeGreaterThan(0)
    for (const { name, handler } of found) {
      const label = `${controller.name}.${name}`
      if (SHARED_READS.has(label) || PUBLIC_READS.has(label)) continue
      const screens = (Reflect.getMetadata(REQUIRE_SCREEN_KEY, handler) ?? Reflect.getMetadata(REQUIRE_SCREEN_KEY, controller)) as
        string[] | undefined
      expect({ route: label, screen: screens?.length ? 'named' : undefined }).toEqual({ route: label, screen: 'named' })
      for (const screen of screens ?? []) {
        expect({ route: label, screen, registered: registered.has(screen) }).toEqual({ route: label, screen, registered: true })
      }
    }
  })

  it('keeps the shared reads open to staff', () => {
    const aircraft = AircraftController.prototype as unknown as Record<string, object>
    for (const name of ['findAll', 'getAvailable']) {
      expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, aircraft[name])).toBeUndefined()
    }
    const types = AircraftTypeController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, types.findAll)).toBeUndefined()
  })

  /**
   * A page must hold the screen of every endpoint it calls, or a role with just that screen loses the page. The Readiness page
   * calls /fleet/* and /turnarounds/*; the cargo desk drives the test tools. Pin both.
   */
  it.each([
    [FleetController, 'f09.aircraft_readiness'],
    [TurnaroundController, 'f09.aircraft_readiness'],
    [CargoTestToolsController, 'f17.cargo_desk'],
  ] as const)('%p is the screen of the page that calls it', (controller, screen) => {
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, controller)).toEqual([screen])
  })

  /** Booking detail (cargo desk) and Flight cargo both post booking milestones, so a role with either screen can. */
  it('opens the booking events route to both pages that call it', () => {
    const desk = CargoDeskController.prototype as unknown as Record<string, object>
    expect(Reflect.getMetadata(REQUIRE_SCREEN_KEY, desk.postEvent)).toEqual(['f17.cargo_desk', 'f17.flight_cargo'])
  })

  /**
   * Decorators apply bottom-up, so `@RequireScreen` must sit above `@UseGuards(StaffGuard)` for the staff check to run first.
   * The other way round a customer token gets the screen 403 and an `access_denied` row instead of the staff message.
   */
  it('runs the staff guard before the screen guard on aircraft routes', () => {
    for (const { name, handler } of routes(AircraftController)) {
      const guards = (Reflect.getMetadata('__guards__', handler) ?? []) as unknown[]
      const screen = guards.indexOf(ScreenAccessGuard)
      if (screen === -1) continue
      expect({ route: name, order: guards }).toEqual({ route: name, order: [StaffGuard, ScreenAccessGuard] })
    }
  })
})

/**
 * `registerSelfScreens` treats the list a feature passes as the feature's whole set and turns off every other screen with
 * the same code prefix. A menu screen sharing a prefix with a feature that registers its own list would be switched off at
 * boot (this is how Pay runs and My pay vanished from the menu), so the two must never overlap.
 */
describe('menu screens do not share a code prefix with a feature that registers its own list', () => {
  const prefix = (code: string) => code.split('.')[0]
  const owned = new Set([F04_SCREENS, F5_SCREENS, F06_SCREENS, F08_SCREENS, F10_SCREENS, F11_SCREENS].flat().map((s) => prefix(s.code)))

  it.each(MENU_SCREENS.map((s) => [s.code] as const))('%s', (code) => {
    expect(owned.has(prefix(code))).toBe(false)
  })
})
