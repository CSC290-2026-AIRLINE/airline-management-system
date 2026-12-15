import { Inject, Injectable, Logger } from '@nestjs/common'
import { DbService } from '@backend/db/db.service'
import { BookingError } from '../booking-pnr/common/booking-error'
import {
  BOOKING_CLOCK,
  INVENTORY_PORT,
  PRICING_PORT,
  type BookingClock,
  type Cabin,
  type InventoryPort,
  type PricingPort,
} from '../booking-pnr/contracts'
import type { SearchFlightsDto } from './dto/search-flights.dto'
import { aircraftSeatMap } from '../booking-pnr/providers/aircraft-seat-map.adapter'

export interface SearchFare {
  cabin: Cabin
  fareClassId: string
  fareClassCode: string
  // Feature 4's display name, for example "Economy Flex", so fares in one cabin can be told apart.
  fareClassName: string
  fareQuoteId: string | null
  pricePerPassenger: number
  currency: string
  seatsLeft: number
  unavailableReason: string | null
}

export interface SearchOption {
  flightId: string
  flightNumber: string
  origin: string
  destination: string
  depAt: string
  arrAt: string
  // IANA time zones of the two airports; the page shows each time in its airport's local time.
  originTimeZone: string
  destinationTimeZone: string
  durationMinutes: number
  cabins: SearchFare[]
}

/** How many days ahead the destination fares look, starting tomorrow. */
const DAYS_AHEAD = 20

/** A route a customer can book: it is active, and so are both of its airports. */
const ACTIVE_ROUTE = {
  is_active: true,
  airport_route_originToairport: { is_active: true },
  airport_route_destinationToairport: { is_active: true },
}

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

/** The `days` calendar days after `now`, as `YYYY-MM-DD` in the given time zone. */
function daysAfter(now: Date, timeZone: string, days: number): string[] {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
  return Array.from({ length: days }, (_, index) => {
    const date = new Date(`${today}T00:00:00Z`)
    date.setUTCDate(date.getUTCDate() + index + 1)
    return date.toISOString().slice(0, 10)
  })
}

function isCabin(value: string): value is Cabin {
  return ['economy', 'premium_economy', 'business', 'first'].includes(value)
}

@Injectable()
export class SearchService {
  private readonly logger = new Logger(SearchService.name)

  constructor(
    private readonly db: DbService,
    @Inject(INVENTORY_PORT) private readonly inventory: InventoryPort,
    @Inject(PRICING_PORT) private readonly pricing: PricingPort,
    @Inject(BOOKING_CLOCK) private readonly clock: BookingClock,
  ) {}

  async search(request: SearchFlightsDto) {
    this.validateTrip(request)
    return this.findOptions(request)
  }

  /** Every airport a customer can fly from or to: those on an active route whose two ends are both active. */
  async airports() {
    const routes = await this.db.route.findMany({
      where: ACTIVE_ROUTE,
      select: {
        airport_route_originToairport: { select: { iata_code: true, city: true, name: true } },
        airport_route_destinationToairport: { select: { iata_code: true, city: true, name: true } },
      },
    })
    const found = new Map<string, { code: string; city: string; name: string }>()
    for (const route of routes) {
      for (const airport of [route.airport_route_originToairport, route.airport_route_destinationToairport]) {
        found.set(airport.iata_code, { code: airport.iata_code, city: airport.city, name: airport.name })
      }
    }
    return { airports: [...found.values()].sort((a, b) => a.city.localeCompare(b.city) || a.code.localeCompare(b.code)) }
  }

  /**
   * The cheapest bookable economy fare from one airport to each place its active routes reach, cheapest first. A
   * destination with no bookable fare in the window is left out. `origins` lists the airports that have a route.
   */
  async destinations(origin: string) {
    const routes = await this.db.route.findMany({
      where: ACTIVE_ROUTE,
      select: {
        origin: true,
        destination: true,
        airport_route_originToairport: { select: { city: true, timezone: true } },
        airport_route_destinationToairport: { select: { city: true, country: true } },
      },
      orderBy: [{ origin: 'asc' }, { destination: 'asc' }],
    })
    const origins = [...new Map(routes.map((route) => [route.origin, route.airport_route_originToairport.city]))].map(([code, city]) => ({
      code,
      city,
    }))
    const outbound = routes.filter((route) => route.origin === origin)
    if (!outbound.length) return { origins, destinations: [] as DestinationFare[] }

    const dates = daysAfter(this.clock.now(), outbound[0].airport_route_originToairport.timezone, DAYS_AHEAD)
    const { legs } = await this.findOptions({
      tripType: 'multi_city',
      legs: outbound.flatMap((route) => dates.map((date) => ({ origin, destination: route.destination, date }))),
      adults: 1,
      children: 0,
      infants: 0,
      cabin: 'economy',
    })
    const cheapest = new Map<string, { date: string; price: number; currency: string }>()
    for (const { leg, options } of legs) {
      for (const fare of options.flatMap((option) => option.cabins)) {
        if (fare.unavailableReason !== null) continue
        const best = cheapest.get(leg.destination)
        if (!best || fare.pricePerPassenger < best.price) {
          cheapest.set(leg.destination, { date: leg.date, price: fare.pricePerPassenger, currency: fare.currency })
        }
      }
    }
    const destinations: DestinationFare[] = outbound.flatMap((route) => {
      const fare = cheapest.get(route.destination)
      const { city, country } = route.airport_route_destinationToairport
      return fare ? [{ code: route.destination, city, country, ...fare }] : []
    })
    destinations.sort((a, b) => a.price - b.price || a.city.localeCompare(b.city))
    return { origins, destinations }
  }

  private async findOptions(request: SearchFlightsDto) {
    const cutoff = new Date(this.clock.now().getTime() + 60 * 60 * 1000)
    const flights = await this.db.flight.findMany({
      where: {
        status: { in: ['scheduled', 'delayed'] },
        aircraft: { deleted_at: null, aircraft_type: { deleted_at: null } },
        dep_at: { gte: cutoff },
        seat_inventory: { some: request.cabin ? { cabin: request.cabin } : {} },
        OR: request.legs.map((leg) => ({
          service_date: new Date(`${leg.date}T00:00:00Z`),
          route: { origin: leg.origin, destination: leg.destination },
        })),
      },
      include: {
        route: {
          include: {
            airport_route_originToairport: { select: { timezone: true } },
            airport_route_destinationToairport: { select: { timezone: true } },
          },
        },
        seat_inventory: true,
        aircraft: { select: { aircraft_type: { select: { id: true, layout: true } } } },
      },
    })
    const keys = flights.flatMap((flight) =>
      flight.seat_inventory
        .filter((row) => !request.cabin || row.cabin === request.cabin)
        .map((row) => ({ flightId: flight.id, cabin: row.cabin })),
    )
    const counts = await this.inventory.availability(keys, {
      adults: request.adults,
      children: request.children,
      infants: request.infants,
    })
    const available = new Map(counts.map((row) => [`${row.flightId}/${row.cabin}`, row.seatsLeft]))
    const fares = flights.length
      ? await this.db.fare_class.findMany({
          where: { deleted_at: null, is_active: true, ...(request.cabin ? { cabin: request.cabin } : {}) },
          orderBy: { code: 'asc' },
        })
      : []
    // The base currency only fills the currency of an option whose quote failed; a priced option carries the
    // currency of its own quote. A settings failure must not take the whole search down with it.
    let baseCurrency = 'THB'
    if (fares.length) {
      try {
        baseCurrency = await this.pricing.baseCurrency()
      } catch (error) {
        const reason = error instanceof Error ? error.message : 'unknown error'
        this.logger.warn(`Base currency unavailable, falling back to THB: ${reason}`)
      }
    }
    const options = new Map<string, SearchOption>()
    for (const flight of flights) {
      let aircraftCabins: Set<string>
      try {
        const type = flight.aircraft.aircraft_type
        const layout = aircraftSeatMap(type.layout, type.id)
        aircraftCabins = new Set(
          layout.cabins.filter((cabin) => cabin.capacity >= request.adults + request.children).map((cabin) => cabin.cabin),
        )
      } catch {
        this.logger.warn(`Seat layout unavailable for flight ${flight.id}`)
        continue
      }
      const cabins: SearchFare[] = []
      for (const fare of fares) {
        if (!isCabin(fare.cabin) || !aircraftCabins.has(fare.cabin)) continue
        const seatsLeft = available.get(`${flight.id}/${fare.cabin}`) ?? 0
        if (seatsLeft < request.adults + request.children) continue
        try {
          // Price only: search must not save a quote per flight and fare class; the hold asks for the real quote.
          const quote = await this.pricing.price({ flightId: flight.id, cabin: fare.cabin, fareClassId: fare.id })
          cabins.push({
            cabin: fare.cabin,
            fareClassId: fare.id,
            fareClassCode: fare.code,
            fareClassName: fare.name,
            fareQuoteId: quote.fareQuoteId,
            pricePerPassenger: quote.pricePerPassenger,
            currency: quote.currency,
            seatsLeft,
            unavailableReason: null,
          })
        } catch (error) {
          cabins.push({
            cabin: fare.cabin,
            fareClassId: fare.id,
            fareClassCode: fare.code,
            fareClassName: fare.name,
            fareQuoteId: null,
            pricePerPassenger: 0,
            currency: baseCurrency,
            seatsLeft,
            unavailableReason: error instanceof BookingError ? error.message : 'Fare quote unavailable',
          })
        }
      }
      if (!cabins.length) continue
      options.set(flight.id, {
        flightId: flight.id,
        flightNumber: flight.flight_number,
        origin: flight.route.origin,
        destination: flight.route.destination,
        depAt: flight.dep_at.toISOString(),
        arrAt: flight.arr_at.toISOString(),
        originTimeZone: flight.route.airport_route_originToairport.timezone,
        destinationTimeZone: flight.route.airport_route_destinationToairport.timezone,
        durationMinutes: Math.round((flight.arr_at.getTime() - flight.dep_at.getTime()) / 60000),
        cabins,
      })
    }
    const price = (option: SearchOption) =>
      Math.min(...option.cabins.filter((fare) => !fare.unavailableReason).map((fare) => fare.pricePerPassenger))
    const compare = (a: SearchOption, b: SearchOption) => {
      if (request.sortBy === 'price') {
        const difference = price(a) - price(b)
        if (!Number.isNaN(difference) && difference !== 0) return difference
      }
      if (request.sortBy === 'duration' && a.durationMinutes !== b.durationMinutes) return a.durationMinutes - b.durationMinutes
      return a.depAt.localeCompare(b.depAt) || a.flightId.localeCompare(b.flightId)
    }
    return {
      legs: request.legs.map((leg) => ({
        leg,
        options: flights
          .filter(
            (flight) =>
              flight.route.origin === leg.origin &&
              flight.route.destination === leg.destination &&
              flight.service_date.toISOString().slice(0, 10) === leg.date,
          )
          .map((flight) => options.get(flight.id))
          .filter((option): option is SearchOption => !!option)
          .sort(compare),
      })),
    }
  }

  private validateTrip(request: SearchFlightsDto): void {
    const invalid = (message: string): never => {
      throw new BookingError('INVALID_BOOKING_STATE', message, 400)
    }
    const { legs, tripType, adults, children, infants } = request
    if (legs.some((leg) => leg.origin === leg.destination)) invalid('Origin and destination must differ')
    if (adults + children < 1 || adults + children > 9 || infants > adults) invalid('Invalid passenger party')
    if (tripType === 'one_way' && legs.length !== 1) invalid('One-way search requires one leg')
    if (tripType === 'return') {
      if (legs.length !== 2) invalid('Return search requires two legs')
      if (legs[1].origin !== legs[0].destination || legs[1].destination !== legs[0].origin || legs[1].date < legs[0].date) {
        invalid('Return leg must reverse the outbound route and cannot precede it')
      }
    }
    if (tripType === 'multi_city' && (legs.length < 2 || legs.length > 5)) invalid('Multi-city search requires two to five legs')
  }
}
