import type { SearchItinerary } from '../../booking-search/pages/FlightSearchPage'
import type { Cabin } from '../../booking-search/api/types'
import type { AwardSearchParams } from '../../loyalty/award-search'

/** The cash still due on one seat paid with miles. */
export interface AwardTaxes {
  currency: string
  amount: number
}

export interface MilesLeg {
  flightId: string
  flightNumber: string
  origin: string
  destination: string
  originTimeZone: string
  destinationTimeZone: string
  departsAt: string
  arrivesAt: string
  durationMin: number
  /** The flight's service date, yyyy-mm-dd. */
  date: string
  cabin: Cabin
  /** Miles for the whole party on this flight. */
  miles: number
}

/** The loyalty search that found this itinerary, so going back to it does not ask for the route and dates again. */
export function awardSearchFor(itinerary: SearchItinerary): AwardSearchParams {
  const [out, back] = itinerary.request.legs
  return {
    from: out?.origin,
    to: out?.destination,
    date: out?.date,
    back: back?.date,
    adults: itinerary.request.adults,
    children: itinerary.request.children,
  }
}

/** The booking flow's itinerary for award seats: no fare class, and only the taxes to pay in cash. */
export function milesItinerary(legs: MilesLeg[], party: { adults: number; children: number }, taxes: AwardTaxes): SearchItinerary {
  const seats = party.adults + party.children
  return {
    paymentType: 'miles',
    miles: legs.reduce((sum, leg) => sum + leg.miles, 0),
    request: {
      tripType: legs.length > 1 ? 'return' : 'one_way',
      legs: legs.map(({ origin, destination, date }) => ({ origin, destination, date })),
      adults: party.adults,
      children: party.children,
      infants: 0,
    },
    selections: legs.map((leg) => ({
      flight: {
        flightId: leg.flightId,
        flightNumber: leg.flightNumber,
        origin: leg.origin,
        destination: leg.destination,
        depAt: leg.departsAt,
        arrAt: leg.arrivesAt,
        originTimeZone: leg.originTimeZone,
        destinationTimeZone: leg.destinationTimeZone,
        durationMinutes: leg.durationMin,
        cabins: [],
      },
      fare: {
        cabin: leg.cabin,
        fareClassId: '',
        fareClassCode: '',
        fareClassName: '',
        fareQuoteId: null,
        pricePerPassenger: taxes.amount,
        currency: taxes.currency,
        seatsLeft: seats,
        unavailableReason: null,
      },
    })),
    expectedTotal: Math.round(taxes.amount * 100 * seats * legs.length) / 100,
  }
}
