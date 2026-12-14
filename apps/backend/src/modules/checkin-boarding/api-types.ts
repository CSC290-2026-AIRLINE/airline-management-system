export type CheckInStatus = 'started' | 'on_hold' | 'denied' | 'checked_in' | 'boarded' | 'no_show' | 'cancelled'
export type Cabin = 'economy' | 'premium_economy' | 'business' | 'first'
export type SeatType = 'standard' | 'front' | 'exit' | 'business'
export type SeatStatus = 'free' | 'taken' | 'held' | 'blocked' | 'mine'
export type RejectReason = 'WRONG_GATE' | 'WRONG_FLIGHT' | 'ALREADY_BOARDED' | 'NOT_FOUND' | 'GATE_CLOSED' | 'ON_HOLD' | 'CANCELLED'
export type IssueCode = 'NAME_MISMATCH' | 'EXCESS_UNPAID' | 'ON_HOLD' | 'VISA_CHECK' | 'PROFILE_DIFFERS'

export interface ApiError {
  error: {
    code: string
    message: string
    details?: Record<string, unknown>
  }
}
export interface FlightSummary {
  id: string
  flightNumber: string
  serviceDate: string
  depAt: string
  status: string
  origin: { code: string; city: string; country: string }
  destination: { code: string; city: string; country: string }
  gate: { id: string; code: string } | null
  boardingAt: string
}
export interface CheckInWindow {
  opensAt: string
  closesAt: string
  boardingAt: string
  isOpen: boolean
}
export interface TravelDocumentView {
  id: string
  numberLast4: string
  issuingCountry: string
  nationality: string | null
  expiryDate: string
  visaNumber: string | null
  visaRequired: boolean
  /** When a member of staff checked the visa; null until they do. */
  visaCheckedAt: string | null
  /** The name as the passport shows it. The backend does not keep it, so it stays null. */
  nameOnPassport: string | null
  nameMismatch: boolean
  nameMismatchClearedAt: string | null
  profileDifferences: string[]
}
/** A fee feature 5 is still collecting: the payer finishes on the provider's page, and the seat or bag follows the payment. */
export interface PendingPayment {
  paymentId: string
  /** The provider's page to send the payer to. Null while the capture of a confirmed payment is still running. */
  checkoutUrl: string | null
}
export interface SeatChoice {
  code: string
  type: SeatType
  fee: number
  paymentId: string | null
}
export interface CheckInView {
  id: string
  status: CheckInStatus
  flight: FlightSummary
  window: CheckInWindow
  booking: { pnr: string; bookingPassengerId: string }
  passenger: { id: string; firstName: string; lastName: string; cabin: Cabin; fareClass: string; specialAssistance: string[] }
  steps: { document: boolean; seat: boolean; baggage: boolean; boardingPass: boolean }
  document: TravelDocumentView | null
  seat: SeatChoice | null
  declaredBags: number | null
  /** Feature 4's checked allowance and the size limit, so the bags step can show them. */
  allowance: BagAllowance
  /** The carry-on rule of the cabin. */
  carryOn: CarryOnAllowance
  boardingPassId: string | null
  checkedInAt: string | null
}
export interface SeatMapSeat {
  code: string
  row: number
  letter: string
  cabin: Cabin
  type: SeatType
  status: SeatStatus
  fee: number
}
export interface SeatMap {
  flightId: string
  rows: Array<{ row: number; exitRow: boolean; seats: SeatMapSeat[] }>
}
export interface SeatLock {
  id: string
  flightId: string
  seatCode: string
  expiresAt: string
  fee: number
}
export interface BoardingPassView {
  id: string
  checkInId: string
  reference: string
  qrPayload: string
  passengerName: string
  flightNumber: string
  date: string
  origin: string
  originCity: string
  destination: string
  destinationCity: string
  depAt: string
  seat: string
  gate: string | null
  boardingAt: string
  boardingGroup: number
  bags: number
  printedAt: string | null
  walletPass: { format: 'flython-wallet-v1'; reference: string; flightNumber: string; seat: string; passengerName: string }
}
export interface CheckedBagView {
  id: string
  checkInId: string
  weightKg: number
  excessKg: number
  ratePerKg: number
  excessFee: number
  excessPaymentId: string | null
  tagNumber: string | null
  status: 'weighed' | 'tagged' | 'offloaded'
  weighedAt: string
}
export interface BagAllowance {
  freeKg: number
  tierBonusKg: number
  ratePerKg: number
  maxBagKg: number
  maxLinearCm: number
}
export interface CarryOnAllowance {
  maxKg: number
  maxLengthCm: number
  maxWidthCm: number
  maxHeightCm: number
}
/** `PUT /check-ins/:id/seat`: the check-in, and the seat fee feature 5 is still collecting, if any. */
export type SeatConfirmView = CheckInView & { pendingPayment: PendingPayment | null }
/** `POST /staff/check-ins/:id/bags/pay`: the counter view, and the excess fee feature 5 is still collecting, if any. */
export type ExcessPaymentView = StaffCheckInView & { pendingPayment: PendingPayment | null }
export interface StaffCheckInView {
  checkIn: CheckInView
  bags: CheckedBagView[]
  allowance: BagAllowance
  carryOn: CarryOnAllowance
  carryOnCheck: { weightKg: number; withinSize: boolean; result: 'ok' | 'must_check'; checkedAt: string } | null
  issues: IssueCode[]
  totals: { weightKg: number; excessKg: number; unpaidFee: number }
  boardingPass: BoardingPassView | null
  isPolice: boolean
}
/** A booked passenger on the counter's list. `id` is the check-in; it is null until one is started. */
export interface StaffCheckInRow {
  id: string | null
  bookingPassengerId: string
  flightId: string
  pnr: string
  passengerName: string
  flightNumber: string
  seat: string | null
  status: CheckInStatus | 'not_started'
  issues: IssueCode[]
}
export interface BagLookup {
  bag: CheckedBagView
  passengerName: string
  pnr: string
  flight: FlightSummary
}
export interface GateListEntry {
  checkInId: string
  boardingPassId: string
  reference: string
  passengerName: string
  seat: string
  boardingGroup: number
  specialAssistance: string[]
  isPolice: boolean
  boarded: boolean
  status: CheckInStatus
}
/** An air marshal on Feature 8's published roster: crew, not a passenger, so no seat, boarding pass or check-in status. */
export interface RosteredOfficerView {
  crewId: string
  name: string
  /**
   * A police passenger on this flight has the same full name. Crew have no passenger id or passport to match on, so this may
   * be the same person booked as a passenger, or two people with one name: the officer is always listed and the agent checks.
   */
  possibleDuplicate: boolean
}
export interface GateList {
  gate: { id: string; code: string }
  flight: FlightSummary
  closedAt: string | null
  boardedCount: number
  police: GateListEntry[]
  groups: Record<'1' | '2' | '3' | '4', GateListEntry[]>
  /** Feature 8's rostered officers. Apart from the passenger rows, so they never count as boarded, not boarded or no-show. */
  rosteredOfficers: RosteredOfficerView[]
  /** Feature 8's roster could not be read, so `rosteredOfficers` is empty because of the failure, not because nobody is rostered. */
  rosterUnavailable: boolean
}
export interface ScanResult {
  event: 'boarded' | 'rejected'
  reason: RejectReason | null
  message: string
  passenger: { name: string; seat: string; boardingGroup: number } | null
  correctGate: string | null
}
export interface Headcount {
  flightId: string
  gateCode: string
  sensorCount: number | null
  manualCount: number | null
  boardedCount: number
  closedAt: string | null
}
export interface GateInfo {
  id: string
  code: string
  airportCode: string
  isActive: boolean
  /** The flight that boards at this gate now; null when the gate is free. */
  flight: { id: string; flightNumber: string; depAt: string } | null
}
export interface AirportGateCount {
  airportCode: string
  city: string
  /** The gates that are turned on. */
  gates: number
}
export interface AddGatesResult {
  added: GateInfo[]
  /** The codes that were already there. */
  skipped: string[]
}
