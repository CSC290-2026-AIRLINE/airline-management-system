export type Cabin = 'economy' | 'premium_economy' | 'business' | 'first'
export type TripType = 'one_way' | 'return' | 'multi_city'

export interface FlightSearchLeg {
  origin: string
  destination: string
  date: string
}

export interface FlightSearchRequest {
  tripType: TripType
  legs: FlightSearchLeg[]
  adults: number
  children: number
  infants: number
  cabin?: Cabin
}

// One fare of one flight. The ids go into POST /bookings (HoldBookingSegment) unchanged.
export interface CabinAvailability {
  cabin: Cabin
  fareClassId: string
  // For display, for example "Y".
  fareClassCode: string
  // The fare's marketing name, for example "Economy Saver"; shown with the code, for example "Economy Saver (Q)".
  fareClassName: string
  // Feature 4's saved quote, when one is live. Search prices without saving, so a priced option can still be null;
  // a refused option is told by unavailableReason, not by this.
  fareQuoteId: string | null
  // Price per passenger (D2); the trip total is pricePerPassenger x (adults + children).
  pricePerPassenger: number
  currency: string
  // Show "9+" above 9.
  seatsLeft: number
  // Set when Feature 4 rejects the option (for example an advance-purchase window): show it as unavailable.
  unavailableReason: string | null
  milesPrice?: number | null
}

export interface FlightOption {
  flightId: string
  flightNumber: string
  origin: string
  destination: string
  depAt: string
  arrAt: string
  // IANA time zones of the two airports; times are shown in the airport's local time.
  originTimeZone: string
  destinationTimeZone: string
  durationMinutes: number
  cabins: CabinAvailability[]
}

export interface FlightSearchLegResult {
  leg: FlightSearchLeg
  options: FlightOption[]
}

export interface FlightSearchResponse {
  legs: FlightSearchLegResult[]
}

export interface ApiErrorBody {
  error: {
    code: string
    message: string
    details?: unknown
  }
}

/** The cheapest economy fare found for a destination, and the day it is on. */
export interface DestinationFare {
  code: string
  city: string
  /** ISO 3166-1 alpha-2, lower case. */
  country: string
  /** `YYYY-MM-DD`, in the departure airport's calendar. */
  date: string
  price: number
  currency: string
}

export interface DestinationFaresResponse {
  /** Airports that have at least one route out. */
  origins: { code: string; city: string }[]
  destinations: DestinationFare[]
}
