/* eslint-disable @typescript-eslint/require-await -- the repository contract is async so the Prisma implementation
   can replace this store; the maps answer straight away, so the methods have nothing to await. */
import { Inject, Injectable, Optional } from '@nestjs/common'
import type { CheckInStatus } from '../api-types'
import { boardingGroup } from '../domain/boarding'
import { CheckInError, invalidState } from '../errors'
import { BOOKINGS, GATES, PROFILES, SEEDED_DOC_EXPIRY, SEEDED_PASSES } from '../providers/fixtures'
import { CLOCK } from '../providers/providers'
import type { ClockProvider } from '../providers/providers'
import { newCheckInId } from '../reference'
import type { CheckInRepository, CheckInSearch } from './checkin-repository'

export interface CheckInRecord {
  id: string
  booking_passenger_id: string
  passenger_id: string
  flight_id: string
  status: CheckInStatus
  declared_bags: number | null
  screening_run_id: string | null
  checked_in_at: Date | null
  created_at: Date
  updated_at: Date
}

export interface TravelDocumentRecord {
  id: string
  check_in_id: string
  doc_type: 'P'
  number_last4: string
  issuing_country: string
  nationality: string | null
  expiry_date: string
  visa_number: string | null
  /** In-memory only until the migration carries the visa review columns. */
  visa_checked_by: string | null
  visa_checked_at: Date | null
  name_mismatch: boolean
  name_mismatch_cleared_by: string | null
  name_mismatch_cleared_at: Date | null
  profile_differences: string[]
  profile_differences_cleared_by: string | null
  profile_differences_cleared_at: Date | null
  created_at: Date
  updated_at: Date
}

export interface CheckedBagRecord {
  id: string
  check_in_id: string
  tag_number: string | null
  weight_kg: number
  excess_kg: number
  rate_per_kg: number
  excess_fee: number
  excess_payment_id: string | null
  status: 'weighed' | 'tagged' | 'offloaded'
  weighed_by: string | null
  weighed_at: Date | null
  created_at: Date
  updated_at: Date
  deleted_at: Date | null
}

export interface CarryOnCheckRecord {
  id: string
  check_in_id: string
  weight_kg: number
  within_size: boolean
  result: 'ok' | 'must_check'
  staff_id: string | null
  checked_at: Date
  created_at: Date
}

export interface FlightBoardingRecord {
  flight_id: string
  gate_id: string
  sensor_count: number | null
  manual_count: number | null
  boarded_count: number | null
  closed_at: Date | null
  closed_by: string | null
  created_at: Date
  updated_at: Date
}

export interface BoardingPassRecord {
  id: string
  check_in_id: string
  reference: string
  seat_code: string
  boarding_group: number
  printed_at: Date | null
  created_at: Date
  updated_at: Date
}

export interface BoardingEventRecord {
  id: string
  flight_id: string
  gate_id: string
  boarding_pass_id: string | null
  scanned_reference: string | null
  event: 'boarded' | 'rejected' | 'no_show'
  reason: string | null
  staff_id: string | null
  occurred_at: Date
  created_at: Date
}

export interface GateRecord {
  id: string
  airport_code: string
  code: string
  is_active: boolean
  created_at: Date
  updated_at: Date
}

export type CheckInPatch = Partial<
  Omit<CheckInRecord, 'id' | 'created_at' | 'updated_at' | 'booking_passenger_id' | 'passenger_id' | 'flight_id'>
>

export interface CreateCheckInInput {
  booking_passenger_id: string
  passenger_id: string
  flight_id: string
  status?: CheckInStatus
  declared_bags?: number | null
  screening_run_id?: string | null
  checked_in_at?: Date | null
}

export interface CreateDocumentInput {
  check_in_id: string
  number_last4: string
  issuing_country: string
  nationality?: string | null
  expiry_date: string
  visa_number?: string | null
  name_mismatch?: boolean
  profile_differences?: string[]
}

export type UpdateDocumentPatch = Partial<Omit<TravelDocumentRecord, 'id' | 'check_in_id' | 'created_at'>>

export interface CreateBagInput {
  check_in_id: string
  weight_kg: number
  excess_kg: number
  rate_per_kg: number
  excess_fee: number
  weighed_by: string | null
  tag_number?: string | null
  excess_payment_id?: string | null
  status?: CheckedBagRecord['status']
}

export type UpdateBagPatch = Partial<Omit<CheckedBagRecord, 'id' | 'check_in_id' | 'created_at'>>

export interface UpsertCarryOnCheckInput {
  check_in_id: string
  weight_kg: number
  within_size: boolean
  result: 'ok' | 'must_check'
  staff_id: string | null
}

export type UpdateFlightBoardingPatch = Partial<Omit<FlightBoardingRecord, 'flight_id' | 'created_at'>>

export interface CreatePassInput {
  check_in_id: string
  reference: string
  seat_code: string
  boarding_group: number
}

export type UpdatePassPatch = Partial<Omit<BoardingPassRecord, 'id' | 'check_in_id' | 'created_at'>>

/**
 * In-memory stand-in for the feature 6 tables. The records use the column names of the migration, so moving to
 * Prisma is a change of this file only.
 *
 * The repository contract is async and the maps answer straight away: every method writes its row and hands back a
 * promise, so the Prisma implementation can replace this one without touching the services.
 */
/**
 * The database refuses it too (the checks of `flight_boarding`): a closed gate always has who closed it, the frozen
 * boarded count and a head-count; an open one has none of the first two.
 */
function closedRule(row: FlightBoardingRecord): FlightBoardingRecord {
  // `!= null`: a field that was not given is a field the database leaves empty.
  const closed = row.closed_at != null
  if (closed !== (row.closed_by != null) || closed !== (row.boarded_count != null)) {
    throw new Error('flight_boarding: closed_at, closed_by and boarded_count are set together')
  }
  if (closed && row.sensor_count == null && row.manual_count == null) throw new Error('flight_boarding: a closed gate has a head-count')
  return row
}

@Injectable()
export class CheckInStore implements CheckInRepository {
  private readonly checkIns = new Map<string, CheckInRecord>()
  private readonly documents = new Map<string, TravelDocumentRecord>()
  private readonly bags = new Map<string, CheckedBagRecord>()
  private readonly carryOnChecks = new Map<string, CarryOnCheckRecord>()
  private readonly boardingRows = new Map<string, FlightBoardingRecord>()
  private readonly passes = new Map<string, BoardingPassRecord>()
  private readonly events = new Map<string, BoardingEventRecord>()
  private readonly gates = new Map<string, GateRecord>()
  private bagTagSeq = 0
  private seq = 0
  private clock: ClockProvider | null = null

  constructor(@Optional() @Inject(CLOCK) clock?: ClockProvider) {
    if (clock) this.seedDemo(clock)
  }

  /**
   * The demo rows of the memory mode. They are written synchronously, so the store is ready the moment the
   * constructor returns and nobody has to wait for a promise before the first read.
   */
  seedDemo(clock: ClockProvider): void {
    this.clock = clock
    this.checkIns.clear()
    this.documents.clear()
    this.bags.clear()
    this.carryOnChecks.clear()
    this.boardingRows.clear()
    this.passes.clear()
    this.events.clear()
    this.gates.clear()
    this.bagTagSeq = 0
    this.seq = 0

    const now = clock.now()
    for (const gate of GATES) {
      this.gates.set(gate.id, { ...gate, created_at: now, updated_at: now })
    }
    this.insertFlightBoarding('flt-fy204', 'gate-a1')
    this.insertFlightBoarding('flt-fy318', 'gate-a2')

    for (const seed of SEEDED_PASSES) {
      const booking = BOOKINGS.find((b) => b.pnr === seed.pnr)
      if (!booking) continue
      const profile = PROFILES.find((p) => p.id === booking.passengerId)
      const checkIn = this.insertCheckIn({
        booking_passenger_id: booking.bookingPassengerId,
        passenger_id: booking.passengerId,
        flight_id: booking.flightId,
        status: seed.status,
        screening_run_id: seed.status === 'on_hold' ? 'scr-demo-hold' : null,
        checked_in_at: now,
      })
      this.insertDocument({
        check_in_id: checkIn.id,
        number_last4: profile?.passportNumber?.slice(-4) ?? '0000',
        issuing_country: profile?.nationality ?? 'th',
        nationality: profile?.nationality ?? null,
        expiry_date: SEEDED_DOC_EXPIRY,
      })
      this.insertPass({
        check_in_id: checkIn.id,
        reference: seed.reference,
        seat_code: seed.seat,
        // The air marshals board first, the same group the service gives them.
        boarding_group: booking.isPolice
          ? 1
          : boardingGroup({ specialAssistance: booking.specialAssistance, cabin: booking.cabin, tier: null }),
      })
    }
  }

  async createCheckIn(input: CreateCheckInInput): Promise<CheckInRecord> {
    return this.insertCheckIn(input)
  }

  async getCheckIn(id: string): Promise<CheckInRecord | null> {
    return this.checkIns.get(id) ?? null
  }

  async updateCheckIn(id: string, patch: CheckInPatch): Promise<CheckInRecord> {
    const record = this.checkIns.get(id)
    if (!record) throw new CheckInError(404, 'NOT_FOUND', 'Check-in not found')
    // A new object, like a database row: a caller holding the old record must use the returned one.
    const next = { ...record, ...patch, updated_at: this.now() }
    this.checkIns.set(id, next)
    return next
  }

  async cancelCheckIn(id: string): Promise<CheckInRecord> {
    return this.updateCheckIn(id, { status: 'cancelled' })
  }

  async findActiveCheckInByBookingPassenger(bookingPassengerId: string, flightId: string): Promise<CheckInRecord | null> {
    for (const record of this.checkIns.values()) {
      if (record.booking_passenger_id === bookingPassengerId && record.flight_id === flightId && record.status !== 'cancelled')
        return record
    }
    return null
  }

  async listCheckIns(): Promise<CheckInRecord[]> {
    return [...this.checkIns.values()]
  }

  async listCheckInsByFlight(flightId: string): Promise<CheckInRecord[]> {
    return [...this.checkIns.values()].filter((c) => c.flight_id === flightId)
  }

  /**
   * The check-ins of a flight. The pnr and the name belong to the booking, so this store filters the flight only
   * and the service filters the pnr and the name.
   */
  async searchCheckIns(query: CheckInSearch): Promise<CheckInRecord[]> {
    return [...this.checkIns.values()].filter(
      (c) => (!query.flightId || c.flight_id === query.flightId) && (!query.flightIds || query.flightIds.includes(c.flight_id)),
    )
  }

  async createDocument(input: CreateDocumentInput): Promise<TravelDocumentRecord> {
    return this.insertDocument(input)
  }

  async getDocument(id: string): Promise<TravelDocumentRecord | null> {
    return this.documents.get(id) ?? null
  }

  async getDocumentByCheckIn(checkInId: string): Promise<TravelDocumentRecord | null> {
    for (const document of this.documents.values()) {
      if (document.check_in_id === checkInId) return document
    }
    return null
  }

  async documentsForCheckIns(checkInIds: string[]): Promise<TravelDocumentRecord[]> {
    return [...this.documents.values()].filter((d) => checkInIds.includes(d.check_in_id))
  }

  async listDocuments(): Promise<TravelDocumentRecord[]> {
    return [...this.documents.values()]
  }

  async updateDocument(id: string, patch: UpdateDocumentPatch): Promise<TravelDocumentRecord> {
    const record = this.documents.get(id)
    if (!record) throw new CheckInError(404, 'NOT_FOUND', 'Travel document not found')
    const next = { ...record, ...patch, updated_at: this.now() }
    this.documents.set(id, next)
    return next
  }

  async createBag(input: CreateBagInput): Promise<CheckedBagRecord> {
    const now = this.now()
    const record: CheckedBagRecord = {
      id: `bag-${(this.seq += 1)}`,
      check_in_id: input.check_in_id,
      tag_number: input.tag_number ?? null,
      weight_kg: input.weight_kg,
      excess_kg: input.excess_kg,
      rate_per_kg: input.rate_per_kg,
      excess_fee: input.excess_fee,
      excess_payment_id: input.excess_payment_id ?? null,
      status: input.status ?? 'weighed',
      weighed_by: input.weighed_by,
      weighed_at: now,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    }
    this.bags.set(record.id, record)
    return record
  }

  async getBag(id: string): Promise<CheckedBagRecord | null> {
    return this.bags.get(id) ?? null
  }

  async listBags(checkInId: string): Promise<CheckedBagRecord[]> {
    return [...this.bags.values()].filter((b) => b.check_in_id === checkInId && b.deleted_at === null)
  }

  async bagsForCheckIns(checkInIds: string[]): Promise<CheckedBagRecord[]> {
    return [...this.bags.values()].filter((b) => checkInIds.includes(b.check_in_id) && b.deleted_at === null)
  }

  /** Feature 10 looks a bag up by the number on its tag. */
  async findBagByTag(tagNumber: string): Promise<CheckedBagRecord | null> {
    for (const bag of this.bags.values()) {
      if (bag.tag_number === tagNumber && bag.deleted_at === null) return bag
    }
    return null
  }

  async updateBag(id: string, patch: UpdateBagPatch): Promise<CheckedBagRecord> {
    const record = this.bags.get(id)
    if (!record) throw new CheckInError(404, 'NOT_FOUND', 'Bag not found')
    const next = { ...record, ...patch, updated_at: this.now() }
    // The database refuses it too (checked_bag_check2): only a bag with a tag number leaves `weighed`.
    if (next.status !== 'weighed' && next.tag_number === null) throw new Error('A bag with no tag number stays weighed')
    // Its two neighbours: no tag before the fee is paid, and only a weighed bag is ever removed.
    if (next.status !== 'weighed' && next.excess_fee !== 0 && !next.excess_payment_id)
      throw new Error('A bag with an unpaid fee stays weighed')
    if (next.deleted_at && next.status !== 'weighed') throw new Error('Only a weighed bag is removed')
    this.bags.set(id, next)
    return next
  }

  async tagBagOnce(id: string, tagNumber: string): Promise<CheckedBagRecord> {
    const record = this.bags.get(id)
    if (!record || record.deleted_at) throw new CheckInError(404, 'NOT_FOUND', 'Bag not found')
    return record.tag_number ? record : this.updateBag(id, { tag_number: tagNumber, status: 'tagged' })
  }

  /** Soft delete: a tagged bag is never removed, the row stays for the audit. */
  async deleteBag(id: string): Promise<CheckedBagRecord> {
    const record = this.bags.get(id)
    if (!record) throw new CheckInError(404, 'NOT_FOUND', 'Bag not found')
    if (record.tag_number !== null || record.status !== 'weighed') {
      throw invalidState('Only a weighed bag without a tag can be removed')
    }
    record.deleted_at = this.now()
    record.updated_at = record.deleted_at
    return record
  }

  async nextBagTagSeq(): Promise<number> {
    this.bagTagSeq += 1
    return this.bagTagSeq
  }

  async upsertCarryOnCheck(input: UpsertCarryOnCheckInput): Promise<CarryOnCheckRecord> {
    const now = this.now()
    const existing = this.carryOnChecks.get(input.check_in_id)
    const record: CarryOnCheckRecord = {
      id: existing?.id ?? `co-${(this.seq += 1)}`,
      check_in_id: input.check_in_id,
      weight_kg: input.weight_kg,
      within_size: input.within_size,
      result: input.result,
      staff_id: input.staff_id,
      checked_at: now,
      created_at: existing?.created_at ?? now,
    }
    this.carryOnChecks.set(input.check_in_id, record)
    return record
  }

  async getCarryOnCheck(checkInId: string): Promise<CarryOnCheckRecord | null> {
    return this.carryOnChecks.get(checkInId) ?? null
  }

  async listGates(): Promise<GateRecord[]> {
    return [...this.gates.values()]
  }

  async getGate(id: string): Promise<GateRecord | null> {
    return this.gates.get(id) ?? null
  }

  /**
   * Adds the gates of an airport. A code that is already there is skipped, the way the database skips it, so the
   * memory and the database end up with the same gates.
   */
  async createGates(airportCode: string, codes: string[]): Promise<GateRecord[]> {
    const now = this.now()
    const created: GateRecord[] = []
    for (const code of codes) {
      if ([...this.gates.values()].some((g) => g.airport_code === airportCode && g.code === code)) continue
      const record: GateRecord = {
        id: `gate-${airportCode.toLowerCase()}-${code.toLowerCase()}`,
        airport_code: airportCode,
        code,
        is_active: true,
        created_at: now,
        updated_at: now,
      }
      this.gates.set(record.id, record)
      created.push(record)
    }
    return created
  }

  async setGateActive(id: string, isActive: boolean): Promise<GateRecord> {
    const record = this.gates.get(id)
    if (!record) throw new CheckInError(404, 'NOT_FOUND', 'Gate not found')
    const next = { ...record, is_active: isActive, updated_at: this.now() }
    this.gates.set(id, next)
    return next
  }

  async flightBoarding(flightId: string): Promise<FlightBoardingRecord | null> {
    return this.boardingRows.get(flightId) ?? null
  }

  async flightBoardings(flightIds: string[]): Promise<FlightBoardingRecord[]> {
    return flightIds.map((id) => this.boardingRows.get(id)).filter((b) => b !== undefined)
  }

  /** The flights that still board: a closed gate is done. */
  async openFlightBoardings(): Promise<FlightBoardingRecord[]> {
    return [...this.boardingRows.values()].filter((b) => b.closed_at === null)
  }

  async upsertFlightBoarding(flightId: string, gateId: string): Promise<FlightBoardingRecord> {
    return this.insertFlightBoarding(flightId, gateId)
  }

  async updateFlightBoarding(flightId: string, patch: UpdateFlightBoardingPatch): Promise<FlightBoardingRecord> {
    const record = this.boardingRows.get(flightId)
    if (!record) throw new CheckInError(404, 'NOT_FOUND', 'Flight boarding not found')
    const next = closedRule({ ...record, ...patch, updated_at: this.now() })
    this.boardingRows.set(flightId, next)
    return next
  }

  async claimFlightBoardingClose(flightId: string, closedAt: Date, closedBy: string, boardedCount: number): Promise<boolean> {
    const record = this.boardingRows.get(flightId)
    if (!record || record.closed_at !== null) return false
    const closed = { ...record, closed_at: closedAt, closed_by: closedBy, boarded_count: boardedCount, updated_at: this.now() }
    this.boardingRows.set(flightId, closedRule(closed))
    return true
  }

  async createPass(input: CreatePassInput): Promise<BoardingPassRecord> {
    return this.insertPass(input)
  }

  async getPass(id: string): Promise<BoardingPassRecord | null> {
    return this.passes.get(id) ?? null
  }

  async passByReference(reference: string): Promise<BoardingPassRecord | null> {
    for (const pass of this.passes.values()) {
      if (pass.reference === reference) return pass
    }
    return null
  }

  async passesForCheckIn(checkInId: string): Promise<BoardingPassRecord[]> {
    return this.passesOf(checkInId)
  }

  async passesForCheckIns(checkInIds: string[]): Promise<BoardingPassRecord[]> {
    return [...this.passes.values()].filter((p) => checkInIds.includes(p.check_in_id))
  }

  async listPasses(): Promise<BoardingPassRecord[]> {
    return [...this.passes.values()]
  }

  async updatePass(id: string, patch: UpdatePassPatch): Promise<BoardingPassRecord> {
    const record = this.passes.get(id)
    if (!record) throw new CheckInError(404, 'NOT_FOUND', 'Boarding pass not found')
    const next = { ...record, ...patch, updated_at: this.now() }
    this.passes.set(id, next)
    return next
  }

  /** The unique index on the final events: a pass boards or no-shows exactly once. */
  async appendEvent(input: Omit<BoardingEventRecord, 'id' | 'created_at'>): Promise<BoardingEventRecord> {
    // The row that lost the race comes back as a rejection, the way the database answers it.
    const lost =
      !!input.boarding_pass_id && (input.event === 'boarded' || input.event === 'no_show') && this.hasFinalEventNow(input.boarding_pass_id)
    if (lost && input.event === 'no_show') {
      // The database writes nothing for a no-show that lost: the caller gets the final row that won.
      return [...this.events.values()].find(
        (e) => e.boarding_pass_id === input.boarding_pass_id && (e.event === 'boarded' || e.event === 'no_show'),
      )!
    }
    const now = this.now()
    const record: BoardingEventRecord = {
      id: `ev-${(this.seq += 1)}`,
      flight_id: input.flight_id,
      gate_id: input.gate_id,
      boarding_pass_id: input.boarding_pass_id,
      scanned_reference: input.scanned_reference,
      event: lost ? 'rejected' : input.event,
      reason: lost ? 'ALREADY_BOARDED' : input.reason,
      staff_id: input.staff_id,
      occurred_at: input.occurred_at,
      created_at: now,
    }
    this.events.set(record.id, record)
    return record
  }

  async listEvents(flightId: string): Promise<BoardingEventRecord[]> {
    return [...this.events.values()].filter((e) => e.flight_id === flightId)
  }

  async hasFinalEvent(boardingPassId: string): Promise<boolean> {
    return this.hasFinalEventNow(boardingPassId)
  }

  private insertCheckIn(input: CreateCheckInInput): CheckInRecord {
    const now = this.now()
    const record: CheckInRecord = {
      id: newCheckInId(),
      booking_passenger_id: input.booking_passenger_id,
      passenger_id: input.passenger_id,
      flight_id: input.flight_id,
      status: input.status ?? 'started',
      declared_bags: input.declared_bags ?? null,
      screening_run_id: input.screening_run_id ?? null,
      checked_in_at: input.checked_in_at ?? null,
      created_at: now,
      updated_at: now,
    }
    this.checkIns.set(record.id, record)
    return record
  }

  private insertDocument(input: CreateDocumentInput): TravelDocumentRecord {
    const now = this.now()
    const record: TravelDocumentRecord = {
      id: `td-${(this.seq += 1)}`,
      check_in_id: input.check_in_id,
      doc_type: 'P',
      number_last4: input.number_last4,
      issuing_country: input.issuing_country,
      nationality: input.nationality ?? null,
      expiry_date: input.expiry_date,
      visa_number: input.visa_number ?? null,
      visa_checked_by: null,
      visa_checked_at: null,
      name_mismatch: input.name_mismatch ?? false,
      name_mismatch_cleared_by: null,
      name_mismatch_cleared_at: null,
      profile_differences: input.profile_differences ?? [],
      profile_differences_cleared_by: null,
      profile_differences_cleared_at: null,
      created_at: now,
      updated_at: now,
    }
    this.documents.set(record.id, record)
    return record
  }

  private insertPass(input: CreatePassInput): BoardingPassRecord {
    // Mirrors the UNIQUE index on boarding_pass.check_in_id: one pass per check-in, even on a double submit.
    const existing = this.passesOf(input.check_in_id)[0]
    if (existing) return existing
    const now = this.now()
    const record: BoardingPassRecord = {
      id: `pass-${(this.seq += 1)}`,
      check_in_id: input.check_in_id,
      reference: input.reference,
      seat_code: input.seat_code,
      boarding_group: input.boarding_group,
      printed_at: null,
      created_at: now,
      updated_at: now,
    }
    this.passes.set(record.id, record)
    return record
  }

  private insertFlightBoarding(flightId: string, gateId: string): FlightBoardingRecord {
    const now = this.now()
    const existing = this.boardingRows.get(flightId)
    const record: FlightBoardingRecord = {
      flight_id: flightId,
      gate_id: gateId,
      sensor_count: existing?.sensor_count ?? null,
      manual_count: existing?.manual_count ?? null,
      boarded_count: existing?.boarded_count ?? null,
      closed_at: existing?.closed_at ?? null,
      closed_by: existing?.closed_by ?? null,
      created_at: existing?.created_at ?? now,
      updated_at: now,
    }
    this.boardingRows.set(flightId, record)
    return record
  }

  private passesOf(checkInId: string): BoardingPassRecord[] {
    return [...this.passes.values()].filter((p) => p.check_in_id === checkInId)
  }

  private hasFinalEventNow(boardingPassId: string): boolean {
    for (const event of this.events.values()) {
      if (event.boarding_pass_id === boardingPassId && (event.event === 'boarded' || event.event === 'no_show')) return true
    }
    return false
  }

  private now(): Date {
    if (!this.clock) throw new Error('CheckInStore has no clock: inject CLOCK or call seedDemo(clock) first')
    return this.clock.now()
  }
}
