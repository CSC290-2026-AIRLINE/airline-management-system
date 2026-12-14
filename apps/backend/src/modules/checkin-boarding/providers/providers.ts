import type { Cabin, CarryOnAllowance, SeatLock, SeatMap, SeatType } from '../api-types'
import type { WindowSettings } from '../domain/window'

export const CLOCK = Symbol('CLOCK')
export const FLIGHTS = Symbol('FLIGHTS')
export const BOOKINGS = Symbol('BOOKINGS')
export const PASSENGERS = Symbol('PASSENGERS')
export const SEATS = Symbol('SEATS')
export const PRICING = Symbol('PRICING')
export const PAYMENTS = Symbol('PAYMENTS')
export const SCREENING = Symbol('SCREENING')
export const POLICE = Symbol('POLICE')
export const TIERS = Symbol('TIERS')
export const NOTIFY = Symbol('NOTIFY')
export const AUDIT = Symbol('AUDIT')
export const SENSOR = Symbol('SENSOR')
export const STAFF_IDENTITY = Symbol('STAFF_IDENTITY')
export const SETTINGS = Symbol('SETTINGS')

/** Feature 4 stores the seat type in its own words; feature 6 calls them standard, front and exit. */
export const SEAT_FEE_TYPE: Record<SeatType, string> = {
  standard: 'normal',
  front: 'extra_legroom',
  exit: 'exit_row',
  business: 'normal',
}

/** Feature 1 owns the simulation clock; every business timestamp comes from here. */
export interface ClockProvider {
  now(): Date
  set?(d: Date): void
}

export interface AirportRecord {
  code: string
  city: string
  country: string
}

export interface FlightRecord {
  id: string
  flightNumber: string
  serviceDate: string
  depAt: Date
  status: 'scheduled' | 'delayed' | 'cancelled' | 'departed'
  origin: AirportRecord
  destination: AirportRecord
  routeId: string
}

export interface FlightProvider {
  byId(id: string): Promise<FlightRecord | null>
  /** Several flights in one read; an id that is not a flight is left out. */
  byIds(ids: string[]): Promise<FlightRecord[]>
  list(): Promise<FlightRecord[]>
  /** Every airport of the airline, sorted by code. */
  airports(): Promise<AirportRecord[]>
}

/** Feature 3 owns bookings; F6 only needs the passenger behind a PNR. */
export interface BookingPassenger {
  bookingPassengerId: string
  pnr: string
  paid: boolean
  /** The booking or this coupon was cancelled by feature 3: the check-in follows (see `CheckInService.refreshCancelled`). */
  cancelled: boolean
  /** The booking this passenger is on; the payments of feature 6 hang on it. */
  bookingId: string
  flightId: string
  passengerId: string
  firstName: string
  lastName: string
  cabin: Cabin
  fareClass: string
  specialAssistance: string[]
  isPolice: boolean
  /**
   * The user who may act on this booking as its customer. Null when the booking has no customer, or its customer has no
   * Clerk account (the seed's demo customer): nobody could ever sign in as that owner, so the check-in id is the only wall.
   */
  customerUserId: string | null
}

export interface BookingProvider {
  findByPnrAndLastName(pnr: string, lastName: string): Promise<BookingPassenger[]>
  /** The coupon of a booking passenger on one flight: a return trip has one per flight. */
  byBookingPassengerId(id: string, flightId: string): Promise<BookingPassenger | null>
  listByFlight(flightId: string): Promise<BookingPassenger[]>
  /** The counter's search: the coupons of a flight, of a booking ref (part of it) or of a name (every word of it). */
  search(query: { flightId?: string; pnr?: string; name?: string }): Promise<BookingPassenger[]>
}

/** Feature 7 owns the passenger profile; F6 fills empty fields and flags differences. */
export interface PassengerProfile {
  id: string
  firstName: string
  lastName: string
  dateOfBirth: string | null
  gender: string | null
  nationality: string | null
  passportNumber: string | null
}

export interface PassengerProfileProvider {
  byId(id: string): Promise<PassengerProfile | null>
  findByPassportNumber(n: string): Promise<PassengerProfile[]>
  fill(id: string, fields: Partial<Omit<PassengerProfile, 'id' | 'firstName' | 'lastName'>>): Promise<void>
}

/** Feature 3 owns the seat map and the five minute hold. */
export interface SeatProvider {
  seatMap(flightId: string, viewer: { bookingPassengerId: string | null; cabin: Cabin | null }): Promise<SeatMap>
  hold(flightId: string, seatCode: string, bookingPassengerId: string, ttlMs: number): Promise<SeatLock>
  /** A live hold and who holds it; null once it was released, confirmed or never existed. */
  lock(lockId: string): Promise<(SeatLock & { bookingPassengerId: string }) | null>
  release(lockId: string): Promise<void>
  /** Moves the end of a live hold (the seat fee's payment window). False when the hold is no longer live. */
  extendHold(lockId: string, expiresAt: Date): Promise<boolean>
  /** A paid seat is confirmed with the payment id, so the row carries both. A repeat with the same payment is a yes. */
  confirm(lockId: string, paymentId: string | null): Promise<{ seatCode: string; type: SeatType }>
  assigned(bookingPassengerId: string, flightId: string): Promise<{ seatCode: string; type: SeatType; paymentId: string | null } | null>
  assignAnyStandard(
    flightId: string,
    bookingPassengerId: string,
    opts: { avoidExitRow: boolean },
  ): Promise<{ seatCode: string; type: SeatType }>
  releaseAssigned(bookingPassengerId: string, flightId: string): Promise<void>
  /** The assigned seat codes of several flights in one read: flight id, then booking passenger id, then the seat. */
  assignedSeats(flightIds: string[]): Promise<Map<string, Map<string, string>>>
}

/** Feature 4 owns baggage allowance and seat fees. */
export interface PricingProvider {
  baggage(fareClass: string, routeId: string): Promise<{ freeKg: number; ratePerKg: number; maxBagKg: number }>
  seatFee(cabin: Cabin, type: SeatType): Promise<number>
}

/**
 * Where a fee stands at feature 5. `paid`: feature 5 settled it on the spot, `pending`: the payer finishes on the
 * provider's page (`checkoutUrl`) or the capture is still running, `failed`: nothing was charged.
 */
export interface FeePayment {
  paymentId: string
  status: 'paid' | 'pending' | 'failed'
  checkoutUrl: string | null
}

/**
 * Feature 5 owns payments. A seat or a bag counts as paid only once feature 5 reports it paid: it asks
 * `CheckInService.seatFeePaid` or `CounterService.excessFeePaid` once the card is authorised, and captures on a yes.
 */
export interface PaymentProvider {
  /** Starts the payment of a fee, or picks up the live one of the same purchase when it asks for the same money. */
  charge(input: {
    amount: number
    currency: 'THB'
    purpose: 'seat' | 'excess_baggage'
    reference: string
    /** The booking the check-in or the seat belongs to; the payment row hangs on it. */
    bookingId: string
    /** One line per thing charged (`seat_assignment:<id>`, `checked_bag:<id>`); they add up to `amount`. */
    lines: { description: string; amount: number; sourceRef: string }[]
    /** The deadline of the payment: the seat hold's end, the same instant. Bags have none of their own. */
    expiresAt?: Date
  }): Promise<FeePayment>
}

/** Feature 7 owns screening: clear or held. */
export interface ScreeningProvider {
  check(input: {
    passengerId: string
    flightId: string
    numberLast4: string
    lastName: string
  }): Promise<{ runId: string; outcome: 'clear' | 'held' }>
  /** Where a held passenger stands now: released (`clear`), still `held`, `denied`, or never screened at all. */
  status(input: { passengerId: string; flightId: string }): Promise<'clear' | 'held' | 'denied' | 'not_screened'>
}

/** An air marshal on Feature 8's published roster: crew, not a passenger, so no booking, seat or boarding pass. */
export interface RosteredOfficer {
  /** Feature 8's `crew.id`. */
  crewId: string
  name: string
}

/** Feature 8 owns air marshals on a flight. */
export interface PoliceProvider {
  policePassengerIds(flightId: string): Promise<string[]>
  /** The officers Feature 8 rostered on the flight. Optional: the fixture has no roster. */
  rosteredOfficers?(flightId: string): Promise<RosteredOfficer[]>
}

/** Feature 11 owns the loyalty tier. */
export interface TierProvider {
  tier(passengerId: string): Promise<{ level: 'top' | 'other'; bagBonusKg: number } | null>
}

/** Feature 13 owns notifications. */
export interface NotifyProvider {
  send(
    event: 'check_in_completed' | 'boarding_pass_issued' | 'gate_changed' | 'boarding_call' | 'check_in_cancelled',
    payload: Record<string, unknown>,
  ): Promise<void>
}

/** Feature 15 owns the audit log. */
export interface AuditProvider {
  record(entry: {
    actorType: 'staff' | 'customer' | 'system'
    actorId: string | null
    action: string
    entityType: string
    entityId: string
    summary: string
    isSensitive?: boolean
    before?: unknown
    after?: unknown
  }): Promise<void>
}

/** Feature 16 owns the head count sensor. */
export interface SensorProvider {
  read(gateId: string, hint: { boardedCount: number }): Promise<number | null>
}

/** Feature 1 owns roles; until the platform ships a staff guard every signed-in user is staff. */
export interface StaffIdentityProvider {
  resolve(user: { id: string; email: string }): Promise<{ isStaff: boolean; staffId: string | null }>
}

export interface SettingsProvider {
  window(): Promise<WindowSettings>
  checkedBagMaxLinearCm(): Promise<number>
  bagTagAirlineNumber(): Promise<string>
  carryOn(cabin: Cabin): Promise<CarryOnAllowance>
  visaRequired(nationality2: string, destinationCountry2: string): Promise<boolean>
}
