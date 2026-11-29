import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import type { Prisma } from '@backend/db/generated/prisma/client'
import { DbService } from '@backend/db/db.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { CargoEventsService } from './cargo-events.service'
import { CargoOperationsService } from './cargo-operations.service'
import { chargeableKg, freightCharge, availableKg, awbNumber } from './cargo-calc'
import { getAircraftCapacity, seatsTakenOnFlight, awbPrefix } from './cargo-deps'
import { committedKgOnFlight } from './cargo-weight'

const CARGO_CURRENCY = 'USD'
/** The statuses a booking can have between its confirm and its capture and still be the shipper's: they get the Air Waybill. */
const WAYBILL_STATUSES = new Set(['booked', 'rebook_required'])
/** How many times a hold re-assigns a flight when the room it was quoted is taken before it gets the flight lock. */
const MAX_ASSIGN_ATTEMPTS = 3

export interface QuoteInput {
  routeId: string
  shipDate: string
  commodityTypeId: string
  goodsDescription: string
  unNumber?: string
  pieces: number
  declaredWeightKg: number
  declaredVolumeM3: number
}

export interface BookingInput extends QuoteInput {
  shipperName: string
  shipperPhone?: string
  consigneeName: string
  consigneeAddress: string
  consigneePhone?: string
}

interface QuoteResult {
  flightId: string
  flightNumber: string
  depAt: Date
  arrAt: Date
  routeId: string
  distanceKm: number
  commodityTypeId: string
  handlingClass: string
  chargeableKg: number
  rateId: string
  ratePerKg: number
  minCharge: number
  charge: number
  currency: string
}

@Injectable()
export class CargoBookingService {
  constructor(
    private readonly db: DbService,
    private readonly events: CargoEventsService,
    private readonly ops: CargoOperationsService,
    private readonly clock: SimulationClock,
  ) {}

  async quote(input: QuoteInput): Promise<QuoteResult> {
    return this.runQuote(this.db, input)
  }

  async createHeldBooking(customerId: string, input: BookingInput) {
    return this.db.$transaction(async (tx) => {
      // Quote, lock the flight, then check again. If someone took the room, or placed goods that clash with these, between the quote
      // and the lock, quote once more: the new answer sees their booking, so it names the next flight of the day that fits, or
      // refuses with NO_FLIGHT_AVAILABLE / HANDLING_CONFLICT.
      const settings = await this.loadSettings(tx)
      let q: QuoteResult | null = null
      for (let attempt = 0; attempt < MAX_ASSIGN_ATTEMPTS && q == null; attempt++) {
        const candidate = await this.runQuote(tx, input)

        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`cargo-flight:${candidate.flightId}`}, 0))`

        const clash = await this.ops.conflictingBookingRef(tx, candidate.flightId, candidate.handlingClass)
        if (clash) {
          if (attempt < MAX_ASSIGN_ATTEMPTS - 1) continue
          throw new ConflictException({
            error: {
              code: 'HANDLING_CONFLICT',
              message: `These goods cannot share a flight with ${clash}`,
              details: { booking_ref: clash },
            },
          })
        }

        const committed = await committedKgOnFlight(tx, candidate.flightId)
        const aircraftId = await this.flightAircraftId(tx, candidate.flightId)
        const capacity = await getAircraftCapacity(tx, aircraftId)
        const seats = await seatsTakenOnFlight(tx, candidate.flightId)
        const available = availableKg({
          holdLimitKg: capacity.holdLimitKg,
          sellableSeats: capacity.sellableSeats,
          seatsTaken: seats,
          reserveKgPerPax: settings.reserveKgPerPax,
          floorPercent: settings.floorPercent,
          committedKg: committed,
        })
        if (available >= input.declaredWeightKg) {
          q = candidate
        } else if (attempt === MAX_ASSIGN_ATTEMPTS - 1) {
          throw new ConflictException({
            error: { code: 'CAPACITY_EXCEEDED', message: 'Not enough cargo capacity on this flight', details: { available_kg: available } },
          })
        }
      }
      if (q == null) {
        throw new ConflictException({ error: { code: 'CAPACITY_EXCEEDED', message: 'Not enough cargo capacity on this flight' } })
      }

      const now = this.clock.now()
      const ref = generateBookingRef()

      const booking = await tx.cargo_booking.create({
        data: {
          booking_ref: ref,
          customer_id: customerId,
          route_id: q.routeId,
          flight_id: q.flightId,
          ship_date: new Date(input.shipDate + 'T00:00:00Z'),
          commodity_type_id: q.commodityTypeId,
          handling_class: q.handlingClass,
          goods_description: input.goodsDescription,
          un_number: input.unNumber ?? null,
          pieces: input.pieces,
          declared_weight_kg: input.declaredWeightKg,
          declared_volume_m3: input.declaredVolumeM3,
          shipper_name: input.shipperName,
          shipper_phone: input.shipperPhone ?? null,
          consignee_name: input.consigneeName,
          consignee_address: input.consigneeAddress,
          consignee_phone: input.consigneePhone ?? null,
          distance_km: q.distanceKm,
          quoted_chargeable_kg: q.chargeableKg,
          quoted_rate_id: q.rateId,
          rate_per_kg: q.ratePerKg,
          min_charge: q.minCharge,
          quoted_charge: q.charge,
          currency: q.currency,
          booked_at: now,
          hold_expires_at: new Date(now.getTime() + settings.holdMinutes * 60_000),
        },
      })

      await this.events.appendEvent(tx, {
        bookingId: booking.id,
        eventType: 'held',
        actorType: 'customer',
      })

      return booking
    })
  }

  /**
   * Feature 5a's call once the shipper's card is authorised, before it captures: in one transaction, with the booking row locked,
   * check the hold has not run out and the amount is the quoted charge, then append `confirmed` (`held` to `booked`). The Air
   * Waybill is not issued here: the schema sets `payment_id`, `awb_number` and `awb_issued_at` together, at capture
   * (`issueAirWaybill`). A repeat for a booking already booked and not yet paid by another payment is a yes (5a allows one live
   * payment per booking). Any refusal makes 5a void the card.
   */
  async confirmCargoBooking(ref: string, paymentId: string, amount: number) {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; quoted_charge: string; hold_expires_at: Date; payment_id: string | null }[]>`
        SELECT id, quoted_charge::text, hold_expires_at, payment_id
        FROM cargo_booking
        WHERE booking_ref = ${ref}
        FOR UPDATE
      `
      if (rows.length === 0) {
        throw new NotFoundException({ error: { code: 'NOT_FOUND', message: `Booking ${ref} not found` } })
      }
      const booking = rows[0]

      if (booking.payment_id !== null && booking.payment_id !== paymentId) {
        throw new ConflictException({ error: { code: 'ALREADY_CONFIRMED', message: 'Booking is already confirmed' } })
      }
      const latest = await tx.cargo_shipment_event.findFirst({
        where: { cargo_booking_id: booking.id },
        orderBy: { seq: 'desc' },
        select: { status_after: true },
      })
      if (booking.payment_id === paymentId || latest?.status_after === 'booked') {
        return { bookingId: booking.id, idempotent: true }
      }

      const now = this.clock.now()

      if (now > booking.hold_expires_at) {
        throw new ConflictException({ error: { code: 'HOLD_EXPIRED', message: 'The booking hold has expired' } })
      }

      const quoted = Number(booking.quoted_charge)
      if (Math.abs(amount - quoted) > 0.005) {
        throw new BadRequestException({
          error: { code: 'PAYMENT_MISMATCH', message: `Payment amount ${amount} does not match quoted charge ${quoted}` },
        })
      }

      // The shipper's "Booking confirmed" notice shows the Air Waybill, so it is written when the waybill is issued.
      await this.events.appendEvent(tx, {
        bookingId: booking.id,
        eventType: 'confirmed',
        actorType: 'system',
        withoutNotice: true,
      })

      return { bookingId: booking.id, idempotent: false }
    })
  }

  /**
   * Feature 5a's call once it has captured the booking's payment: issues the Air Waybill. In one transaction, with the booking row
   * locked, it takes the next serial, sets `payment_id`, `awb_number` and `awb_issued_at` together (they never change after), and
   * writes the shipper's "Booking confirmed" notice with the number. Safe to repeat: a booking that already has its waybill from
   * this payment answers that waybill, and a second waybill is never issued. Refused for a booking that was never confirmed, or
   * whose waybill belongs to another payment.
   */
  async issueAirWaybill(ref: string, paymentId: string): Promise<{ bookingId: string; awbNumber: string; idempotent: boolean }> {
    return this.db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string; payment_id: string | null; awb_number: string | null }[]>`
        SELECT id, payment_id, awb_number
        FROM cargo_booking
        WHERE booking_ref = ${ref}
        FOR UPDATE
      `
      if (rows.length === 0) {
        throw new NotFoundException({ error: { code: 'NOT_FOUND', message: `Booking ${ref} not found` } })
      }
      const booking = rows[0]
      if (booking.payment_id === paymentId && booking.awb_number) {
        return { bookingId: booking.id, awbNumber: booking.awb_number, idempotent: true }
      }
      if (booking.payment_id !== null) {
        throw new ConflictException({ error: { code: 'ALREADY_CONFIRMED', message: 'The Air Waybill belongs to another payment' } })
      }
      // A booking cancelled (or otherwise closed) between the confirm and the capture gets no waybill and no notice: 5a gives
      // the money back instead. One waiting for a new flight (`rebook_required`) is still the shipper's booking and keeps it.
      const latest = await tx.cargo_shipment_event.findFirst({
        where: { cargo_booking_id: booking.id },
        orderBy: { seq: 'desc' },
        select: { status_after: true },
      })
      if (!WAYBILL_STATUSES.has(latest?.status_after ?? '')) {
        throw new ConflictException({
          error: {
            code: 'BOOKING_CLOSED',
            message: `Booking ${ref} is ${latest?.status_after ?? 'unknown'}; no Air Waybill is issued`,
            details: { status: latest?.status_after ?? null },
          },
        })
      }
      const confirmed = await tx.cargo_shipment_event.findFirst({
        where: { cargo_booking_id: booking.id, event_type: 'confirmed' },
        orderBy: { seq: 'desc' },
        select: { id: true, event_type: true },
      })
      if (!confirmed) {
        throw new ConflictException({ error: { code: 'INVALID_TRANSITION', message: 'The booking was never confirmed' } })
      }

      const now = this.clock.now()
      const awb = awbNumber(awbPrefix(tx), await this.nextAwbSerial(tx))
      await tx.cargo_booking.update({
        where: { id: booking.id },
        data: { payment_id: paymentId, awb_number: awb, awb_issued_at: now, updated_at: now },
      })
      await this.events.writeNotice(tx, booking.id, confirmed)

      return { bookingId: booking.id, awbNumber: awb, idempotent: false }
    })
  }

  /**
   * Feature 5a's call when the payment of a held booking ended unpaid: the hold ends now with an `expired` event and the shipper's
   * notice, instead of waiting for the hold timer. A booking that moved on (paid, cancelled, already expired) is left alone.
   */
  async releaseCargoBooking(ref: string): Promise<boolean> {
    return this.db.$transaction(async (tx) => {
      const booking = await tx.cargo_booking.findUnique({ where: { booking_ref: ref }, select: { id: true } })
      if (!booking || (await this.events.lockedStatus(tx, booking.id)) !== 'held') return false
      await this.events.appendEvent(tx, { bookingId: booking.id, eventType: 'expired', actorType: 'system' })
      return true
    })
  }

  // ── Private ────────────────────────────────────────────────────────

  private async runQuote(tx: Prisma.TransactionClient | DbService, input: QuoteInput): Promise<QuoteResult> {
    const now = this.clock.now()
    const settings = await this.loadSettings(tx)

    // 1. Prohibited items
    const prohibited = await tx.cargo_prohibited_item.findMany({ where: { is_active: true }, select: { keyword: true } })
    const descLower = input.goodsDescription.toLowerCase()
    const hit = prohibited.find((p) => descLower.includes(p.keyword.toLowerCase()))
    if (hit) {
      throw new BadRequestException({
        error: { code: 'PROHIBITED_ITEM', message: `Goods description contains prohibited keyword: ${hit.keyword}` },
      })
    }

    // 2. Commodity type weight limits
    const commodityType = await tx.cargo_commodity_type.findFirst({
      where: { id: input.commodityTypeId, is_active: true },
    })
    if (!commodityType) {
      throw new NotFoundException({ error: { code: 'NOT_FOUND', message: 'Commodity type not found or inactive' } })
    }

    if (input.declaredWeightKg < Number(commodityType.min_weight_kg) || input.declaredWeightKg > Number(commodityType.max_weight_kg)) {
      throw new BadRequestException({
        error: {
          code: 'WEIGHT_OUT_OF_RANGE',
          message: `Weight must be between ${String(commodityType.min_weight_kg)} and ${String(commodityType.max_weight_kg)} kg`,
        },
      })
    }

    if (input.pieces > 0 && input.declaredWeightKg / input.pieces > Number(commodityType.max_piece_weight_kg)) {
      throw new BadRequestException({
        error: { code: 'PIECE_TOO_HEAVY', message: `Average piece weight exceeds ${String(commodityType.max_piece_weight_kg)} kg` },
      })
    }

    // 3. Dangerous goods UN number
    if (commodityType.handling_class === 'dangerous') {
      if (!input.unNumber || !/^UN\d{4}$/.test(input.unNumber)) {
        throw new BadRequestException({
          error: { code: 'UN_NUMBER_REQUIRED', message: 'Dangerous goods require a UN number in the format UNxxxx' },
        })
      }
    }

    // 4. Find eligible flight
    const cutoffTime = new Date(now.getTime() + settings.cutoffHours * 3_600_000)
    const flights = await tx.flight.findMany({
      where: {
        route_id: input.routeId,
        service_date: new Date(input.shipDate + 'T00:00:00Z'),
        status: { in: ['scheduled', 'delayed', 'holding'] },
        dep_at: { gt: cutoffTime },
      },
      orderBy: { dep_at: 'asc' },
      select: { id: true, flight_number: true, dep_at: true, arr_at: true, aircraft_id: true },
    })

    let selectedFlight: (typeof flights)[number] | null = null
    let selectedAvailable = -1
    let firstClash: string | null = null

    // Earliest departure with room wins; a tie on departure goes to the flight with more available weight (spec). Flights are in
    // dep_at order, so once one is chosen only flights leaving at that same moment can still replace it.
    for (const flight of flights) {
      if (selectedFlight && flight.dep_at.getTime() !== selectedFlight.dep_at.getTime()) break
      const clash = await this.ops.conflictingBookingRef(tx, flight.id, commodityType.handling_class)
      if (clash) {
        firstClash ??= clash
        continue
      }
      const capacity = await getAircraftCapacity(tx, flight.aircraft_id)
      const seats = await seatsTakenOnFlight(tx, flight.id)
      const committed = await committedKgOnFlight(tx, flight.id)
      const available = availableKg({
        holdLimitKg: capacity.holdLimitKg,
        sellableSeats: capacity.sellableSeats,
        seatsTaken: seats,
        reserveKgPerPax: settings.reserveKgPerPax,
        floorPercent: settings.floorPercent,
        committedKg: committed,
      })
      if (available >= input.declaredWeightKg && available > selectedAvailable) {
        selectedFlight = flight
        selectedAvailable = available
      }
    }

    if (!selectedFlight && firstClash) {
      throw new ConflictException({
        error: {
          code: 'HANDLING_CONFLICT',
          message: `These goods cannot share a flight with ${firstClash}`,
          details: { booking_ref: firstClash },
        },
      })
    }

    if (!selectedFlight) {
      throw new BadRequestException({
        error: { code: 'NO_FLIGHT_AVAILABLE', message: 'No flight with enough capacity found for the requested date and route' },
      })
    }

    // 5. Find rate band
    const route = await tx.route.findUnique({ where: { id: input.routeId }, select: { distance_km: true } })
    if (!route) {
      throw new NotFoundException({ error: { code: 'NOT_FOUND', message: 'Route not found' } })
    }

    const rate = await tx.cargo_rate.findFirst({
      where: {
        commodity_type_id: input.commodityTypeId,
        is_active: true,
        min_distance_km: { lte: route.distance_km },
        OR: [{ max_distance_km: null }, { max_distance_km: { gt: route.distance_km } }],
      },
    })
    if (!rate) {
      throw new BadRequestException({
        error: { code: 'NO_RATE', message: 'No active rate band covers the distance for this commodity type' },
      })
    }

    // 6. Calculate charge
    const chargeable = chargeableKg(input.declaredWeightKg, input.declaredVolumeM3, settings.volumetricKgPerM3)
    const charge = freightCharge(chargeable, Number(rate.rate_per_kg), Number(rate.min_charge))

    return {
      flightId: selectedFlight.id,
      flightNumber: selectedFlight.flight_number,
      depAt: selectedFlight.dep_at,
      arrAt: selectedFlight.arr_at,
      routeId: input.routeId,
      distanceKm: route.distance_km,
      commodityTypeId: input.commodityTypeId,
      handlingClass: commodityType.handling_class,
      chargeableKg: chargeable,
      rateId: rate.id,
      ratePerKg: Number(rate.rate_per_kg),
      minCharge: Number(rate.min_charge),
      charge,
      currency: CARGO_CURRENCY,
    }
  }

  private async loadSettings(tx: Prisma.TransactionClient | DbService) {
    const rows = await tx.cargo_setting.findMany()
    const map = new Map(rows.map((r) => [r.key, r.value]))
    return {
      cutoffHours: Number(map.get('booking_cutoff_hours') ?? 4),
      holdMinutes: Number(map.get('hold_minutes') ?? 15),
      volumetricKgPerM3: Number(map.get('volumetric_kg_per_m3') ?? 167),
      reserveKgPerPax: Number(map.get('baggage_reserve_kg_per_passenger') ?? 15),
      floorPercent: Number(map.get('baggage_reserve_floor_percent') ?? 50),
      tolerancePercent: Number(map.get('weight_tolerance_percent') ?? 10),
    }
  }

  private async flightAircraftId(tx: Prisma.TransactionClient | DbService, flightId: string): Promise<string> {
    const flight = await tx.flight.findUnique({ where: { id: flightId }, select: { aircraft_id: true } })
    if (!flight) throw new NotFoundException({ error: { code: 'NOT_FOUND', message: 'Flight not found' } })
    return flight.aircraft_id
  }

  /**
   * Must run inside the transaction that writes the AWB. The advisory lock serialises every confirm up to its commit, so two
   * payments confirming at once cannot both read the same MAX and build the same (UNIQUE) AWB number.
   */
  private async nextAwbSerial(tx: Prisma.TransactionClient): Promise<number> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('cargo-awb-serial', 0))`
    const result = await tx.$queryRaw<{ next_serial: number }[]>`
      SELECT COALESCE(MAX(CAST(SUBSTRING(REPLACE(awb_number, '-', '') FROM 4 FOR 7) AS INTEGER)), 0) + 1 AS next_serial
      FROM cargo_booking
      WHERE awb_number IS NOT NULL
        AND LENGTH(REPLACE(awb_number, '-', '')) = 11
    `
    return Number(result[0].next_serial)
  }
}

function generateBookingRef(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = ''
  for (let i = 0; i < 6; i++) {
    code += chars[Math.floor(Math.random() * chars.length)]
  }
  return `CG-${code}`
}
