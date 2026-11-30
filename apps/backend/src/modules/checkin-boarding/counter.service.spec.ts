import type { Actor } from './actor'
import { CheckInService } from './checkin.service'
import { CounterService } from './counter.service'
import { SPECIMEN_LINE1, buildLine2, buildSpecimenLine2 } from './domain/mrz'
import { BOOKINGS, FLIGHTS } from './providers/fixtures'
import {
  FixtureBookings,
  FixtureClock,
  FixtureFlights,
  FixturePassengers,
  FixturePayments,
  FixturePolice,
  FixturePricing,
  FixtureScreening,
  FixtureSeats,
  FixtureSettings,
  FixtureTiers,
  LoggerAudit,
  LoggerNotify,
} from './providers/fixture-providers'
import type { BookingPassenger } from './providers/providers'
import { CheckInStore } from './store/checkin-store'

const staff: Actor = { userId: 'user-staff', staffId: 'staff-demo' }
const cust: Actor = { userId: 'user-anna', staffId: null }

/** The demo passenger Sara Lopez with a specimen passport: a different given name, so the name flags. */
const SARA_LINE1 = 'P<UTO' + 'LOPEZ'.padEnd(10, '<') + 'MARIA'.padEnd(29, '<')
const SARA_LINE2 = buildLine2({ number: 'UTO123456', nationality3: 'UTO', dob: '910829', sex: 'F', expiry: '300415' })

/** A second passport of the same passenger: another surname, so the name flags again. */
const SARA_OTHER_LINE1 = 'P<UTO' + 'GARCIA'.padEnd(10, '<') + 'MARIA'.padEnd(29, '<')
const SARA_OTHER_LINE2 = buildLine2({ number: 'UTO123456', nationality3: 'UTO', dob: '910829', sex: 'F', expiry: '300415' })

/** The same passport with the given names of the booking: no name flag, only the profile differences. */
const SARA_SAME_LINE1 = 'P<UTO' + 'LOPEZ'.padEnd(10, '<') + 'SARA'.padEnd(29, '<')
const SARA_SAME_LINE2 = buildLine2({ number: 'UTO123456', nationality3: 'UTO', dob: '910829', sex: 'F', expiry: '300415' })

/** A third passport of the same passenger: another passport number, so the profile flags it again. */
const SARA_NEW_LINE1 = 'P<UTO' + 'LOPEZ'.padEnd(10, '<') + 'MARIA'.padEnd(29, '<')
const SARA_NEW_LINE2 = buildLine2({ number: 'UTO765432', nationality3: 'UTO', dob: '910829', sex: 'F', expiry: '300415' })

/** Anna's passport with a nationality no country table has: the profile flags it as unmapped. */
const ANNA_UNMAPPED_LINE2 = buildLine2({ number: 'L898902C3', nationality3: 'XXA', dob: '740812', sex: 'F', expiry: '300415' })

function build() {
  const clock = new FixtureClock()
  const store = new CheckInStore(clock)
  const payments = new FixturePayments()
  const audit = new LoggerAudit()
  const seats = new FixtureSeats(clock)
  const checkins = new CheckInService(
    clock,
    new FixtureFlights(),
    new FixtureBookings(),
    new FixturePassengers(),
    seats,
    new FixturePricing(),
    payments,
    new FixtureScreening(),
    new FixturePolice(),
    new FixtureTiers(),
    new LoggerNotify(),
    audit,
    new FixtureSettings(),
    store,
  )
  const counter = new CounterService(
    clock,
    new FixtureFlights(),
    new FixtureBookings(),
    seats,
    new FixturePricing(),
    new FixtureTiers(),
    new FixtureSettings(),
    payments,
    audit,
    checkins,
    store,
  )
  return { counter, checkins, store, payments, audit, clock, seats }
}

/** Pim Saetang is seeded checked_in on FY 204: economy, 20 kg free, 500 THB per kg, 32 kg a bag. */
async function pimId(store: CheckInStore): Promise<string> {
  const record = (await store.listCheckInsByFlight('flt-fy204')).find((c) => c.booking_passenger_id === 'bp-ec224g')
  if (!record) throw new Error('Pim Saetang is not seeded')
  return record.id
}

function bag(weightKg: number) {
  return { weightKg, lengthCm: 60, widthCm: 40, heightCm: 20 }
}

async function weigh(counter: CounterService, id: string, ...weights: number[]) {
  let view = await counter.detail(staff, id)
  for (const weight of weights) view = await counter.weighBag(staff, id, bag(weight))
  return view
}

const addedBookings: BookingPassenger[] = []

afterEach(() => {
  for (const booking of addedBookings.splice(0)) {
    const i = BOOKINGS.indexOf(booking)
    if (i >= 0) BOOKINGS.splice(i, 1)
  }
  jest.restoreAllMocks()
})

describe('CounterService.weighBag', () => {
  it('weighs bags in order, each keeps the excess it added, fee at the copied rate', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    await counter.weighBag(staff, id, bag(15))
    await counter.weighBag(staff, id, bag(8))
    const v = await counter.weighBag(staff, id, bag(10))
    expect(v.bags.map((b) => [b.excessKg, b.excessFee])).toEqual([
      [0, 0],
      [3, 1500],
      [10, 5000],
    ])
    expect(v.totals).toEqual({ weightKg: 33, excessKg: 13, unpaidFee: 6500 })
    expect(v.issues).toContain('EXCESS_UNPAID')
    expect(v.allowance).toEqual({ freeKg: 20, tierBonusKg: 0, ratePerKg: 500, maxBagKg: 32, maxLinearCm: 158 })
  })

  it('weighBag rejects non-positive weight', async () => {
    const { counter, store } = build()
    await expect(counter.weighBag(staff, await pimId(store), bag(0))).rejects.toMatchObject({ code: 'VALIDATION' })
  })

  it('refuses an overweight or oversize bag and stores nothing', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    await expect(counter.weighBag(staff, id, bag(32.5))).rejects.toMatchObject({
      code: 'BAG_REFUSED',
      details: { reason: 'overweight', maxBagKg: 32, maxLinearCm: 158 },
    })
    await expect(counter.weighBag(staff, id, { weightKg: 10, lengthCm: 100, widthCm: 40, heightCm: 30 })).rejects.toMatchObject({
      code: 'BAG_REFUSED',
      details: { reason: 'oversize' },
    })
    expect((await counter.detail(staff, id)).bags).toHaveLength(0)
  })

  it('weighs a bag only while the check-in is open', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    await store.updateCheckIn(id, { status: 'boarded' })
    await expect(counter.weighBag(staff, id, bag(10))).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })
})

describe('CounterService.tagBag', () => {
  it('no tag until the fee is paid: EXCESS_UNPAID names the bag and the fee', async () => {
    const { counter, store, payments } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15, 8)
    await expect(counter.tagBag(staff, v.bags[1].id)).rejects.toMatchObject({
      code: 'EXCESS_UNPAID',
      details: { bagId: v.bags[1].id, fee: 1500 },
    })
    expect(payments.charges).toHaveLength(0)
    expect((await counter.detail(staff, id)).issues).toContain('EXCESS_UNPAID')
  })

  it('pays all unpaid bags together and numbers them', async () => {
    const { counter, store, payments } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15, 8)
    const [b1, b2] = v.bags
    const paid = await counter.payExcess(staff, id)
    expect(paid.issues).not.toContain('EXCESS_UNPAID')
    const t = await counter.tagBag(staff, b2.id)
    expect(t.bag).toMatchObject({ tagNumber: '0402000001', status: 'tagged', excessPaymentId: 'pay-1' })
    // The 15 kg bag has no excess, the payment of 1500 baht never covered it.
    expect(t.view.bags[0].excessPaymentId).toBeNull()
    expect((await counter.tagBag(staff, b1.id)).bag.tagNumber).toBe('0402000002')
    expect(t.view.issues).not.toContain('EXCESS_UNPAID')
    expect(payments.charges).toEqual([
      {
        amount: 1500,
        currency: 'THB',
        purpose: 'excess_baggage',
        reference: `check_in:${id}:bags:1`,
        bookingId: 'bk-ec224g',
        // One line per bag that owes something: the 15 kg bag is not on the payment.
        lines: [{ description: 'Excess baggage 3 kg', amount: 1500, sourceRef: `checked_bag:${b2.id}` }],
      },
    ])
  })

  it('a second excess bag paid later gets the next payment of the check-in', async () => {
    const { counter, store, payments } = build()
    const id = await pimId(store)
    const first = await weigh(counter, id, 25)
    await counter.payExcess(staff, id)
    await counter.tagBag(staff, first.bags[0].id)
    const second = await weigh(counter, id, 10)
    await counter.payExcess(staff, id)
    await counter.tagBag(staff, second.bags[1].id)

    expect(payments.charges.map((c) => c.reference)).toEqual([`check_in:${id}:bags:1`, `check_in:${id}:bags:2`])
  })

  it('a bag with no excess tags without a payment', async () => {
    const { counter, store, payments } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15)
    const t = await counter.tagBag(staff, v.bags[0].id)
    expect(t.bag).toMatchObject({ tagNumber: '0402000001', status: 'tagged', excessPaymentId: null })
    expect(payments.charges).toHaveLength(0)
  })

  it('a bag without excess is not marked as paid', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 5, 25)
    await counter.payExcess(staff, id)
    const t = await counter.tagBag(staff, v.bags[1].id)
    expect(t.bag.excessPaymentId).toBe('pay-1')
    expect(t.view.bags[0]).toMatchObject({ excessFee: 0, excessPaymentId: null })
  })

  it('a bag is only tagged while the check-in is open', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15)
    await store.updateCheckIn(id, { status: 'on_hold' })
    await expect(counter.tagBag(staff, v.bags[0].id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })

  it('tagging an already tagged bag keeps its number', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15)
    const first = await counter.tagBag(staff, v.bags[0].id)
    const again = await counter.tagBag(staff, v.bags[0].id)
    expect(again.bag.tagNumber).toBe(first.bag.tagNumber)
  })

  it('two tag requests at the same moment print one tag number, the one the bag keeps', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15)
    const [a, b] = await Promise.all([counter.tagBag(staff, v.bags[0].id), counter.tagBag(staff, v.bags[0].id)])
    const stored = (await store.getBag(v.bags[0].id))!.tag_number
    expect(a.bag.tagNumber).toBe(stored)
    expect(b.bag.tagNumber).toBe(stored)
  })
})

describe('CounterService.payExcess through feature 5', () => {
  it('bags paid on the provider page stay unpaid until feature 5 reports the payment', async () => {
    const { counter, store, payments } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 25)
    jest.spyOn(payments, 'charge').mockResolvedValue({ paymentId: 'pay-9', status: 'pending', checkoutUrl: 'https://pay.example/9' })

    const pending = await counter.payExcess(staff, id)
    expect(pending.pendingPayment).toEqual({ paymentId: 'pay-9', checkoutUrl: 'https://pay.example/9' })
    expect(pending.issues).toContain('EXCESS_UNPAID')
    await expect(counter.tagBag(staff, v.bags[0].id)).rejects.toMatchObject({ code: 'EXCESS_UNPAID' })

    const lines = [{ sourceRef: `checked_bag:${v.bags[0].id}`, amount: 2500 }]
    await expect(counter.excessFeePaid(id, 'pay-9', lines)).resolves.toBe(true)
    // A repeat of the same payment is a yes.
    await expect(counter.excessFeePaid(id, 'pay-9', lines)).resolves.toBe(true)
    expect((await counter.tagBag(staff, v.bags[0].id)).bag).toMatchObject({ status: 'tagged', excessPaymentId: 'pay-9' })
  })

  it('feature 5 is told no when the bags on the payment no longer owe that money', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 25, 10)
    // The second bag owes 5000 baht; a line of 2500 is not what it owes.
    await expect(counter.excessFeePaid(id, 'pay-9', [{ sourceRef: `checked_bag:${v.bags[1].id}`, amount: 2500 }])).resolves.toBe(false)
    // A bag removed since is not sold.
    await counter.removeBag(staff, v.bags[1].id)
    await expect(counter.excessFeePaid(id, 'pay-9', [{ sourceRef: `checked_bag:${v.bags[1].id}`, amount: 5000 }])).resolves.toBe(false)
    // A bag of another check-in is not sold on this one.
    await expect(
      counter.excessFeePaid('other-check-in', 'pay-9', [{ sourceRef: `checked_bag:${v.bags[0].id}`, amount: 2500 }]),
    ).resolves.toBe(false)
    expect((await counter.detail(staff, id)).issues).toContain('EXCESS_UNPAID')
  })

  it('an excess fee feature 5 could not take leaves the bags unpaid', async () => {
    const { counter, store, payments } = build()
    const id = await pimId(store)
    await weigh(counter, id, 25)
    jest.spyOn(payments, 'charge').mockResolvedValue({ paymentId: 'pay-9', status: 'failed', checkoutUrl: null })
    await expect(counter.payExcess(staff, id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect((await counter.detail(staff, id)).issues).toContain('EXCESS_UNPAID')
  })
})

describe('CounterService.removeBag', () => {
  it('removing a bag weighed by mistake recomputes the unpaid bags and never removes a tagged bag', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15, 8, 10)
    await counter.removeBag(staff, v.bags[0].id)
    expect((await counter.detail(staff, id)).bags.map((b) => b.excessKg)).toEqual([0, 0])
    const t = await counter.tagBag(staff, (await counter.detail(staff, id)).bags[0].id)
    await expect(counter.removeBag(staff, t.bag.id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
  })

  it('never removes a tagged bag, not even after the gate offloaded it', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15)
    const tagged = await counter.tagBag(staff, v.bags[0].id)
    // The gate offloads the bags of a no-show, the printed tag stays on the bag.
    await store.updateBag(tagged.bag.id, { status: 'offloaded' })
    await expect(counter.removeBag(staff, tagged.bag.id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect((await counter.detail(staff, id)).bags).toHaveLength(1)
  })

  it('never removes a bag that was paid together with another one', async () => {
    const { counter, store, payments } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 25, 10)
    await counter.payExcess(staff, id)
    const tagged = await counter.tagBag(staff, v.bags[0].id)
    expect(tagged.bag.excessPaymentId).toBe('pay-1')
    // The second bag was charged in the same payment, so it may not be removed.
    await expect(counter.removeBag(staff, v.bags[1].id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
    expect(payments.charges).toEqual([
      expect.objectContaining({ amount: 7500, purpose: 'excess_baggage', reference: `check_in:${id}:bags:1`, bookingId: 'bk-ec224g' }),
    ])
    expect((await counter.detail(staff, id)).bags).toHaveLength(2)
  })
})

describe('CounterService.carryOn', () => {
  it('carry-on over 7 kg or oversize must be checked', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const ok = await counter.carryOn(staff, id, { weightKg: 6, lengthCm: 50, widthCm: 30, heightCm: 20 })
    expect(ok.carryOnCheck).toMatchObject({ weightKg: 6, withinSize: true, result: 'ok' })
    const heavy = await counter.carryOn(staff, id, { weightKg: 8, lengthCm: 50, widthCm: 30, heightCm: 20 })
    expect(heavy.carryOnCheck).toMatchObject({ withinSize: true, result: 'must_check' })
    const big = await counter.carryOn(staff, id, { weightKg: 5, lengthCm: 60, widthCm: 40, heightCm: 25 })
    expect(big.carryOnCheck).toMatchObject({ withinSize: false, result: 'must_check' })
  })
})

describe('CounterService issues', () => {
  it('name mismatch appears and is cleared; visa check appears and is cleared', async () => {
    const { counter, checkins, store } = build()
    const sara: BookingPassenger = {
      bookingPassengerId: 'bp-test-sara',
      bookingId: 'bk-test-sara',
      pnr: 'VS318X',
      paid: true,
      flightId: 'flt-fy318',
      passengerId: 'pax-ec338d',
      firstName: 'Sara',
      lastName: 'Lopez',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    }
    addedBookings.push(sara)
    BOOKINGS.push(sara)
    const c = await checkins.start(cust, { pnr: 'VS318X', lastName: 'Lopez' })
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_LINE1, mrzLine2: SARA_LINE2, visaNumber: 'V123' })

    const view = await counter.detail(staff, c.id)
    expect(view.issues).toEqual(expect.arrayContaining(['NAME_MISMATCH', 'VISA_CHECK']))
    const documentId = view.checkIn.document!.id
    const cleared = await counter.clearMismatch(staff, documentId)
    expect(cleared.issues).not.toContain('NAME_MISMATCH')
    const visa = await counter.checkVisa(staff, documentId)
    expect(visa.issues).not.toContain('VISA_CHECK')
    expect((await store.getDocument(documentId))!.visa_checked_at).not.toBeNull()
  })

  it('the document view tells when staff checked the visa', async () => {
    const { counter, checkins } = build()
    const c = await checkins.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    await checkins.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const before = await counter.detail(staff, c.id)
    expect(before.checkIn.document!.visaCheckedAt).toBeNull()
    const after = await counter.checkVisa(staff, before.checkIn.document!.id)
    expect(after.checkIn.document!.visaCheckedAt).toBe('2026-11-11T01:00:00.000Z')
  })

  it('a customer cannot use the counter', async () => {
    const { counter } = build()
    await expect(counter.search(cust, {})).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('clear-mismatch clears the profile differences too', async () => {
    const { counter, checkins, store } = build()
    const sara: BookingPassenger = {
      bookingPassengerId: 'bp-test-sara',
      bookingId: 'bk-test-sara',
      pnr: 'VS318X',
      paid: true,
      flightId: 'flt-fy318',
      passengerId: 'pax-ec338d',
      firstName: 'Sara',
      lastName: 'Lopez',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    }
    addedBookings.push(sara)
    BOOKINGS.push(sara)
    const c = await checkins.start(cust, { pnr: 'VS318X', lastName: 'Lopez' })
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_LINE1, mrzLine2: SARA_LINE2, visaNumber: 'V123' })

    const view = await counter.detail(staff, c.id)
    expect(view.issues).toContain('PROFILE_DIFFERS')
    const documentId = view.checkIn.document!.id
    const cleared = await counter.clearMismatch(staff, documentId)
    expect(cleared.issues).not.toContain('PROFILE_DIFFERS')
    const document = (await store.getDocument(documentId))!
    expect(document.profile_differences_cleared_by).toBe('staff-demo')
    expect(document.profile_differences_cleared_at).not.toBeNull()
  })

  it('a document with differences but no name mismatch is cleared by one call', async () => {
    const { counter, checkins, store } = build()
    const sara: BookingPassenger = {
      bookingPassengerId: 'bp-test-sara',
      bookingId: 'bk-test-sara',
      pnr: 'VS318X',
      paid: true,
      flightId: 'flt-fy318',
      passengerId: 'pax-ec338d',
      firstName: 'Sara',
      lastName: 'Lopez',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    }
    addedBookings.push(sara)
    BOOKINGS.push(sara)
    const c = await checkins.start(cust, { pnr: 'VS318X', lastName: 'Lopez' })
    // The names on the passport match the booking, so only the profile differences flag.
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_SAME_LINE1, mrzLine2: SARA_SAME_LINE2, visaNumber: 'V123' })

    const view = await counter.detail(staff, c.id)
    expect(view.issues).toContain('PROFILE_DIFFERS')
    expect(view.issues).not.toContain('NAME_MISMATCH')
    const documentId = view.checkIn.document!.id
    const cleared = await counter.clearMismatch(staff, documentId)
    expect(cleared.issues).not.toContain('PROFILE_DIFFERS')
    const document = (await store.getDocument(documentId))!
    expect(document.profile_differences_cleared_by).toBe('staff-demo')
    expect(document.profile_differences_cleared_at).not.toBeNull()
    // There was no name mismatch, so the name pair stays empty: the column forbids the other way round.
    expect(document.name_mismatch_cleared_at).toBeNull()
  })

  it('a new document after a cleared difference flags the difference again', async () => {
    const { counter, checkins, store } = build()
    const sara: BookingPassenger = {
      bookingPassengerId: 'bp-test-sara',
      bookingId: 'bk-test-sara',
      pnr: 'VS318X',
      paid: true,
      flightId: 'flt-fy318',
      passengerId: 'pax-ec338d',
      firstName: 'Sara',
      lastName: 'Lopez',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    }
    addedBookings.push(sara)
    BOOKINGS.push(sara)
    const c = await checkins.start(cust, { pnr: 'VS318X', lastName: 'Lopez' })
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_LINE1, mrzLine2: SARA_LINE2, visaNumber: 'V123' })
    const documentId = (await counter.detail(staff, c.id)).checkIn.document!.id
    await counter.clearMismatch(staff, documentId)
    expect((await counter.detail(staff, c.id)).issues).not.toContain('PROFILE_DIFFERS')

    // The clearance belongs to the first passport: the next one has to be looked at again.
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_NEW_LINE1, mrzLine2: SARA_NEW_LINE2, visaNumber: 'V123' })
    expect((await counter.detail(staff, c.id)).issues).toContain('PROFILE_DIFFERS')
    const document = (await store.getDocument(documentId))!
    expect(document.profile_differences_cleared_at).toBeNull()
    expect(document.profile_differences_cleared_by).toBeNull()
  })

  it('a new document without differences leaves the clearance empty', async () => {
    const { counter, checkins, store } = build()
    const c = await checkins.start(cust, { pnr: 'ER224F', lastName: 'Eriksson' })
    // Anna's profile has no nationality yet: an unmappable one flags the document.
    await checkins.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: ANNA_UNMAPPED_LINE2 })
    const documentId = (await counter.detail(staff, c.id)).checkIn.document!.id
    expect((await counter.detail(staff, c.id)).issues).toContain('PROFILE_DIFFERS')
    await counter.clearMismatch(staff, documentId)

    // The next passport carries a known nationality: nothing differs any more.
    await checkins.submitDocument(cust, c.id, { mrzLine1: SPECIMEN_LINE1, mrzLine2: buildSpecimenLine2() })
    const document = (await store.getDocument(documentId))!
    expect(document.profile_differences).toEqual([])
    // The column only accepts a clearance when there are differences to clear.
    expect(document.profile_differences_cleared_at).toBeNull()
  })

  it('a new document after a cleared name mismatch flags the mismatch again', async () => {
    const { counter, checkins } = build()
    const sara: BookingPassenger = {
      bookingPassengerId: 'bp-test-sara',
      bookingId: 'bk-test-sara',
      pnr: 'VS318X',
      paid: true,
      flightId: 'flt-fy318',
      passengerId: 'pax-ec338d',
      firstName: 'Sara',
      lastName: 'Lopez',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    }
    addedBookings.push(sara)
    BOOKINGS.push(sara)
    const c = await checkins.start(cust, { pnr: 'VS318X', lastName: 'Lopez' })
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_LINE1, mrzLine2: SARA_LINE2, visaNumber: 'V123' })
    const documentId = (await counter.detail(staff, c.id)).checkIn.document!.id
    await counter.clearMismatch(staff, documentId)
    expect((await counter.detail(staff, c.id)).issues).not.toContain('NAME_MISMATCH')

    // The clearance belongs to the first passport: a second one has to be looked at again.
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_OTHER_LINE1, mrzLine2: SARA_OTHER_LINE2, visaNumber: 'V123' })
    expect((await counter.detail(staff, c.id)).issues).toContain('NAME_MISMATCH')
  })

  it('a new document after a checked visa asks the staff to check the visa again', async () => {
    const { counter, checkins } = build()
    const sara: BookingPassenger = {
      bookingPassengerId: 'bp-test-sara',
      bookingId: 'bk-test-sara',
      pnr: 'VS318X',
      paid: true,
      flightId: 'flt-fy318',
      passengerId: 'pax-ec338d',
      firstName: 'Sara',
      lastName: 'Lopez',
      cabin: 'economy',
      fareClass: 'Y',
      specialAssistance: [],
      isPolice: false,
      customerUserId: null,
      cancelled: false,
    }
    addedBookings.push(sara)
    BOOKINGS.push(sara)
    const c = await checkins.start(cust, { pnr: 'VS318X', lastName: 'Lopez' })
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_LINE1, mrzLine2: SARA_LINE2, visaNumber: 'V123' })
    const documentId = (await counter.detail(staff, c.id)).checkIn.document!.id
    await counter.checkVisa(staff, documentId)
    expect((await counter.detail(staff, c.id)).issues).not.toContain('VISA_CHECK')

    // A new visa number is a new visa: the staff check does not carry over.
    await checkins.submitDocument(cust, c.id, { mrzLine1: SARA_OTHER_LINE1, mrzLine2: SARA_OTHER_LINE2, visaNumber: 'V456' })
    expect((await counter.detail(staff, c.id)).issues).toContain('VISA_CHECK')
  })

  it('detail audits the sensitive read', async () => {
    const { counter, store, audit } = build()
    const spy = jest.spyOn(audit, 'record')
    await counter.detail(staff, await pimId(store))
    expect(spy).toHaveBeenCalledWith(expect.objectContaining({ action: 'view_sensitive', isSensitive: true }))
  })
})

describe('CounterService lookups', () => {
  it('bag lookups by tag and by flight return passenger, pnr and flight', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const v = await weigh(counter, id, 15)
    const t = await counter.tagBag(staff, v.bags[0].id)
    const found = await counter.bagByTag(staff, t.bag.tagNumber!)
    expect(found).toMatchObject({ pnr: 'EC224G', passengerName: 'Pim Saetang' })
    expect(found.flight.flightNumber).toBe('FY 204')
    await expect(counter.bagByTag(staff, '0402999999')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const all = await counter.bagsByFlight(staff, 'flt-fy204')
    expect(all).toHaveLength(1)
    expect(all[0].pnr).toBe('EC224G')
  })

  it('printPass stamps printed_at once and keeps it on reprint', async () => {
    const { counter, store, clock } = build()
    const id = await pimId(store)
    const pass = (await store.passesForCheckIn(id))[0]
    const first = await counter.printPass(staff, pass.id)
    expect(first.printedAt).toBe('2026-11-11T01:00:00.000Z')
    clock.set(new Date(clock.now().getTime() + 60_000))
    const again = await counter.printPass(staff, pass.id)
    expect(again.printedAt).toBe(first.printedAt)
  })

  it('search lists a booked passenger who has not started a check-in', async () => {
    const { counter } = build()
    // Anna Eriksson is booked on FY 204 and has no check-in yet.
    const anna = { id: null, status: 'not_started', pnr: 'ER224F', bookingPassengerId: 'bp-er224f', flightId: 'flt-fy204' }
    expect(await counter.search(staff, { pnr: 'ER224F' })).toEqual([expect.objectContaining(anna)])
    expect(await counter.search(staff, { name: 'eriksson' })).toEqual([expect.objectContaining(anna)])
    expect(await counter.search(staff, { flightId: 'flt-fy204' })).toContainEqual(expect.objectContaining(anna))
  })

  it('search leaves out a cancelled booking that never started', async () => {
    const { counter } = build()
    const anna = BOOKINGS.find((b) => b.pnr === 'ER224F')!
    anna.cancelled = true
    try {
      expect(await counter.search(staff, { pnr: 'ER224F' })).toEqual([])
    } finally {
      anna.cancelled = false
    }
  })

  it('the agent starts the check-in of a booked passenger, who is then a started row', async () => {
    const { counter } = build()
    const view = await counter.start(staff, { bookingPassengerId: 'bp-er224f', flightId: 'flt-fy204' })
    expect(view.checkIn).toMatchObject({ status: 'started', flight: { id: 'flt-fy204' } })
    expect(await counter.search(staff, { pnr: 'ER224F' })).toEqual([expect.objectContaining({ id: view.checkIn.id, status: 'started' })])
    await expect(counter.start(cust, { bookingPassengerId: 'bp-er224f', flightId: 'flt-fy204' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(counter.start(staff, { bookingPassengerId: 'bp-nobody', flightId: 'flt-fy204' })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('search rows carry the seat of the passenger', async () => {
    const { counter } = build()
    expect(await counter.search(staff, { pnr: 'EC224G' })).toEqual([expect.objectContaining({ seat: '14A' })])
    expect(await counter.search(staff, { pnr: 'ER224F' })).toEqual([expect.objectContaining({ seat: null })])
  })

  it('search shows a held passenger security has since cleared as checked in', async () => {
    const { counter } = build()
    // Dana Kowalski is seeded on hold with a boarding pass.
    expect(await counter.search(staff, { pnr: 'HD224H' })).toEqual([expect.objectContaining({ status: 'on_hold' })])
    jest.spyOn(FixtureScreening.prototype, 'status').mockResolvedValue('clear')
    expect(await counter.search(staff, { pnr: 'HD224H' })).toEqual([expect.objectContaining({ status: 'checked_in', issues: [] })])
  })

  it('the list still loads when feature 7 cannot say where a held passenger stands', async () => {
    const { counter } = build()
    jest.spyOn(FixtureScreening.prototype, 'status').mockRejectedValue(new Error('feature 7 is down'))
    expect(await counter.search(staff, { pnr: 'HD224H' })).toEqual([expect.objectContaining({ status: 'on_hold', issues: ['ON_HOLD'] })])
  })

  it('a search over several flights reads their seats in one go', async () => {
    const { counter, seats } = build()
    const spy = jest.spyOn(seats, 'assignedSeats')
    const rows = await counter.search(staff, { name: 'a' })
    expect(new Set(rows.map((row) => row.flightId)).size).toBe(2)
    expect(rows.find((row) => row.pnr === 'EC224G')?.seat).toBe('14A')
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('search filters by flight, pnr and name (case-insensitive substring)', async () => {
    const { counter } = build()
    const byFlight = await counter.search(staff, { flightId: 'flt-fy204' })
    expect(byFlight.length).toBeGreaterThan(0)
    expect(byFlight.every((row) => row.flightNumber === 'FY 204')).toBe(true)
    const byPnr = await counter.search(staff, { pnr: 'ec224g' })
    expect(byPnr.map((row) => row.pnr)).toEqual(['EC224G'])
    const byName = await counter.search(staff, { name: 'saetang' })
    expect(byName.map((row) => row.passengerName)).toEqual(['Pim Saetang'])
  })

  it('with nothing to search for, the list is the check-ins of the working window, bookings read in one go', async () => {
    const { counter, clock } = build()
    const batch = jest.spyOn(FixtureBookings.prototype, 'byCoupons')
    const today = await counter.search(staff, {})
    expect(today.length).toBeGreaterThan(0)
    expect(batch).toHaveBeenCalledTimes(1)
    // Two days later both demo flights have long left: their passengers are off the counter and the issue list.
    clock.set(new Date('2026-11-13T01:00:00.000Z'))
    expect(await counter.search(staff, {})).toEqual([])
  })

  it('a flight number searches the flight of that number that leaves next, not an older one', async () => {
    const { counter, clock } = build()
    const fy204 = FLIGHTS.find((flight) => flight.id === 'flt-fy204')!
    // The same number flew the evening before: listed first, earliest departure first.
    const earlier = { ...fy204, id: 'flt-fy204-earlier', depAt: new Date(fy204.depAt.getTime() - 10 * 3600_000) }
    const spy = jest.spyOn(FixtureFlights.prototype, 'departingBetween').mockResolvedValue([earlier, fy204])
    const rows = await counter.search(staff, { flightNumber: 'fy204' })
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.every((row) => row.flightId === 'flt-fy204')).toBe(true)
    // Once both have left, the last one to leave is the one the counter means.
    clock.set(new Date(fy204.depAt.getTime() + 3600_000))
    expect((await counter.search(staff, { flightNumber: 'FY 204' })).every((row) => row.flightId === 'flt-fy204')).toBe(true)
    // A number that does not fly in the window finds nobody.
    spy.mockResolvedValue([earlier])
    clock.set(new Date(earlier.depAt.getTime() - 3600_000))
    expect(await counter.search(staff, { flightNumber: 'FY 999' })).toEqual([])
  })
})

describe('CounterService and a cancelled booking', () => {
  it('nothing is weighed, charged, checked or printed once the booking is cancelled', async () => {
    const { counter, store, payments } = build()
    const id = await pimId(store)
    const pim = BOOKINGS.find((b) => b.pnr === 'EC224G')!
    // 30 kg on a 20 kg allowance: an excess fee waits to be paid.
    await counter.weighBag(staff, id, bag(30))
    const pass = (await store.passesForCheckIn(id))[0]
    pim.cancelled = true
    try {
      await expect(counter.payExcess(staff, id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
      await expect(counter.weighBag(staff, id, bag(5))).rejects.toMatchObject({ code: 'INVALID_STATE' })
      await expect(counter.carryOn(staff, id, bag(5))).rejects.toMatchObject({ code: 'INVALID_STATE' })
      await expect(counter.printPass(staff, pass.id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
      expect((await counter.detail(staff, id)).checkIn.status).toBe('cancelled')
    } finally {
      pim.cancelled = false
    }
    expect(payments.charges).toHaveLength(0)
    expect((await store.getCheckIn(id))?.status).toBe('cancelled')
  })

  it('an unpaid excess fee is no open issue once the check-in is cancelled: nobody can pay it or remove the bag', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const pim = BOOKINGS.find((b) => b.pnr === 'EC224G')!
    await counter.weighBag(staff, id, bag(30))
    expect((await counter.detail(staff, id)).issues).toContain('EXCESS_UNPAID')
    pim.cancelled = true
    try {
      const view = await counter.detail(staff, id)
      expect(view.checkIn.status).toBe('cancelled')
      expect(view.issues).not.toContain('EXCESS_UNPAID')
    } finally {
      pim.cancelled = false
    }
  })

  it('removing a bag, clearing a flag and checking a visa are refused on a cancelled check-in too', async () => {
    const { counter, store } = build()
    const id = await pimId(store)
    const pim = BOOKINGS.find((b) => b.pnr === 'EC224G')!
    const weighed = await counter.weighBag(staff, id, bag(10))
    const document = await store.getDocumentByCheckIn(id)
    if (!document) throw new Error('the seeded document is missing')
    await store.updateDocument(document.id, { name_mismatch: true })
    pim.cancelled = true
    try {
      await expect(counter.removeBag(staff, weighed.bags[0].id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
      await expect(counter.checkVisa(staff, document.id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
      await expect(counter.clearMismatch(staff, document.id)).rejects.toMatchObject({ code: 'INVALID_STATE' })
    } finally {
      pim.cancelled = false
    }
    expect((await store.getBag(weighed.bags[0].id))?.deleted_at ?? null).toBeNull()
    expect((await store.getDocument(document.id))?.visa_checked_at ?? null).toBeNull()
    expect((await store.getDocument(document.id))?.name_mismatch_cleared_at ?? null).toBeNull()
  })
})
