import { Component, useEffect, useRef, useState, type ReactNode } from 'react'
import { Card, CardContent, CardTitle } from '@staff-web/components/ui/card'
import { Field, FieldLabel } from '@staff-web/components/ui/field'
import { Alert, AlertDescription } from '@staff-web/components/ui/alert'
import { Button } from '@staff-web/components/ui/button'
import { CircleAlert } from 'lucide-react'
import { Input } from '@staff-web/components/ui/input'
import { Link } from '@tanstack/react-router'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@staff-web/components/ui/select'
import { FlightSearchPage, type SearchItinerary } from '@customer-web/features/booking-search/pages/FlightSearchPage'
import type { FlightSearchUrlState } from '@customer-web/features/booking-search/search-params'
import { PassengersPage } from '@customer-web/features/booking-pnr/passengers/PassengersPage'
import { travellersFor, validateTravellers, type BookingContact, type TravellerDraft } from '@customer-web/features/booking-pnr/flow/draft'
import { validateSeatChoices, type SeatChoice } from '@customer-web/features/booking-pnr/flow/integration'
import type { SavedTraveller } from '@customer-web/features/booking-pnr/passengers/saved-travellers'
import { ApiError, useBookingPnrApi } from '../api/client'
import type { BookForCustomerRequest, HoldBookingResponse } from '../api/types'
import { lookupMoney as money, ticketLabel } from '../booking-lookup/lookup-utils'
import { isUnchangedSavedTraveller, isUnchangedTypedTraveller, type StaffTravellerDraft } from './staff-travellers'
import { paymentAttemptIsDead, paymentResultMessage } from './payment-result'
import { useCustomerSearch, useStaffCustomer, useStaffTravellerSaver, type StaffBookingCustomer } from './useStaffCustomers'
import { clearBookingDraft, readBookingDraft, saveBookingDraft, type StaffBookingStep, type StaffPaymentAttempt } from './booking-draft'
import { STAFF_BOOKING_STAGES } from './booking-stages'
import { StaffBookingStepper } from './StaffBookingStepper'
import { StaffSeatStep } from './StaffSeatStep'
import { useStaffBookingStatus } from './useStaffBookingStatus'

/** The title and the line under it of each step of the staff flow. */
const STEP_COPY: Record<'passengers' | 'seats' | 'held', { title: string; intro: string }> = {
  passengers: {
    title: 'Passengers & extras',
    intro: 'Enter every traveller exactly as their passport shows. Nothing is held until you create the booking.',
  },
  seats: {
    title: 'Choose seats',
    intro: 'Pick a seat for each traveller, or hold the booking without any. The seats are held for 15 minutes with the booking.',
  },
  held: {
    title: 'Booking held',
    intro: 'The booking is held, not ticketed. Share the reference with your customer before the hold expires.',
  },
}

const PAYMENT_FAILED = 'We could not take the payment. Please try again.'

/** The minimum hold a card payment needs, when the server named it. */
function minimumHoldMinutes(details: unknown): number | null {
  if (typeof details !== 'object' || details === null) return null
  const value = (details as { min_hold_minutes?: unknown }).min_hold_minutes
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** What went wrong with a staff checkout, in words a booking agent can act on. */
function paymentErrorMessage(cause: unknown): string {
  if (!(cause instanceof ApiError)) return cause instanceof Error ? cause.message : PAYMENT_FAILED
  switch (cause.code) {
    case 'PAYMENT_NOT_PAYABLE':
      return 'This booking can no longer be paid. The hold may have run out or the booking is already settled.'
    case 'HOLD_TOO_SHORT':
      return `There is not enough time left on the hold to pay. A card payment needs at least ${minimumHoldMinutes(cause.details) ?? 3} minutes left. Start a new booking to hold the seats again.`
    case 'BOOKING_NOT_FOUND':
      return 'We could not find that booking. It may no longer exist.'
    case 'FORBIDDEN':
      return 'Your role cannot take payments. Ask a finance user to check role access, or have the customer pay from their own account.'
    case 'PROVIDER_UNAVAILABLE':
      return 'The payment provider is unavailable right now. Please try again shortly.'
    default:
      return cause.message || PAYMENT_FAILED
  }
}

const formatDateTime = (value: string) =>
  new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))

class StaffBookingBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 text-left md:py-10 [&_h1]:m-0 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold">
        <h1>Staff booking is unavailable</h1>
        <p>Refresh the page to try again.</p>
        <Button onClick={() => window.location.reload()}>Refresh page</Button>
      </main>
    ) : (
      this.props.children
    )
  }
}
export function BookForCustomerPage() {
  return (
    <StaffBookingBoundary>
      <StaffBookingContent />
    </StaffBookingBoundary>
  )
}

function StaffBookingContent() {
  const { bookForCustomer, checkoutForCustomer } = useBookingPnrApi()
  const [restored] = useState(readBookingDraft)
  const [accountId, setAccountId] = useState(restored?.accountId ?? '')
  const [searchTerm, setSearchTerm] = useState('')
  const account = useStaffCustomer(accountId)
  const saveTraveller = useStaffTravellerSaver(accountId)
  const search = useCustomerSearch(searchTerm)
  const [addedTravellers, setAddedTravellers] = useState<SavedTraveller[]>([])
  const [step, setStep] = useState<StaffBookingStep>(restored?.step ?? 'search')
  const [searchState, setSearchState] = useState<FlightSearchUrlState | null>(restored?.search ?? null)
  const [itinerary, setItinerary] = useState<SearchItinerary | null>(restored?.itinerary ?? null)
  const [travellers, setTravellers] = useState<StaffTravellerDraft[]>(restored?.travellers ?? [])
  const [contact, setContact] = useState<BookingContact>(restored?.contact ?? { email: '', phone: '', promoCode: '' })
  const [choices, setChoices] = useState<SeatChoice[]>(restored?.choices ?? [])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [held, setHeld] = useState<HoldBookingResponse | null>(restored?.held ?? null)
  const [attempt, setAttempt] = useState<{ body: string; key: string } | null>(restored?.attempt ?? null)
  const [paymentAttempt, setPaymentAttempt] = useState<StaffPaymentAttempt | null>(restored?.checkout ?? null)
  const [paymentBusy, setPaymentBusy] = useState(false)
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const [paymentPage, setPaymentPage] = useState<string | null>(null)
  const [paymentCaptured, setPaymentCaptured] = useState(false)
  const inFlight = useRef(false)
  const customer = account.customer
  const customerMissing = account.missing
  const savedTravellers = [
    ...account.travellers,
    ...addedTravellers.filter((added) => !account.travellers.some((existing) => existing.id === added.id)),
  ]
  const activeStep: StaffBookingStep = customerMissing && step !== 'held' ? 'search' : step
  const bookingReference = activeStep === 'held' && held ? held.reference : ''
  const {
    booking: bookingDetail,
    error: bookingStatusError,
    refresh: refreshBookingStatus,
  } = useStaffBookingStatus(bookingReference, paymentPage !== null)
  const bookingStatus = bookingDetail?.status ?? null
  const paymentConfirmed = paymentCaptured || bookingStatus === 'confirmed'
  const holdEnded = !paymentConfirmed && (bookingStatus === 'cancelled' || bookingStatus === 'expired')
  const ticketNumbers = Array.from(
    new Set((bookingDetail?.coupons ?? []).map((coupon) => coupon.ticketNumber).filter((value): value is string => value !== null)),
  )
  const heldCopy = paymentConfirmed
    ? { title: 'Payment confirmed', intro: 'The payment went through and tickets are issued.' }
    : holdEnded
      ? { title: 'Hold ended', intro: 'The hold ended before payment, so this booking can no longer be paid.' }
      : STEP_COPY.held
  const tripCurrency = held?.currency ?? itinerary?.selections[0]?.fare.currency ?? 'THB'
  /* The stepper starts at the passengers step, because the flights are already chosen when it appears. */
  const stageIndex = activeStep === 'search' ? 0 : activeStep === 'passengers' ? 1 : activeStep === 'seats' ? 2 : 3
  const stageCopy = activeStep === 'held' ? heldCopy : activeStep === 'seats' ? STEP_COPY.seats : STEP_COPY.passengers

  /* Keeps the draft in this tab so a refresh comes back to the same step. */
  useEffect(() => {
    if (!accountId && !itinerary && !held && !searchState && step === 'search') {
      clearBookingDraft()
      return
    }
    saveBookingDraft({
      version: 3,
      accountId,
      step,
      search: searchState,
      itinerary,
      travellers,
      contact,
      choices,
      held,
      attempt,
      checkout: paymentAttempt,
    })
  }, [accountId, step, searchState, itinerary, travellers, contact, choices, held, attempt, paymentAttempt])

  function chooseCustomer(next: StaffBookingCustomer) {
    setAccountId(next.accountId)
    setSearchTerm('')
    setContact({ email: next.email, phone: next.phone, promoCode: '' })
    setTravellers([])
    setAddedTravellers([])
    setItinerary(null)
    setChoices([])
    setHeld(null)
    setError(null)
    setStep('search')
    setAttempt(null)
    setPaymentAttempt(null)
    setPaymentPage(null)
    setPaymentError(null)
    setPaymentCaptured(false)
  }
  function startNewBooking() {
    setAccountId('')
    setSearchTerm('')
    setStep('search')
    setSearchState(null)
    setItinerary(null)
    setTravellers([])
    setAddedTravellers([])
    setContact({ email: '', phone: '', promoCode: '' })
    setChoices([])
    setHeld(null)
    setError(null)
    setAttempt(null)
    setPaymentAttempt(null)
    setPaymentPage(null)
    setPaymentError(null)
    setPaymentCaptured(false)
    clearBookingDraft()
  }
  function chooseFlights(selection: SearchItinerary) {
    setItinerary(selection)
    setTravellers((current) => travellersFor(selection, current))
    setChoices([])
    setError(null)
    setStep('passengers')
  }
  function updateTraveller(key: string, change: Partial<TravellerDraft>) {
    setTravellers((current) =>
      current.map((person) => {
        if (person.key !== key) return person
        const next: StaffTravellerDraft = { ...person, ...change }
        /* Picking from the saved list starts a picked traveller, not one saved from typed details. */
        if ('savedPassengerId' in change) {
          delete next.savedFromTypedDetails
          delete next.savedPassportNumber
        } else if (next.savedPassengerId) {
          /* Editing a saved traveller turns it into a new traveller to save to the customer. */
          const profile = savedTravellers.find((candidate) => candidate.id === next.savedPassengerId)
          const unchanged =
            profile &&
            (next.savedFromTypedDetails
              ? isUnchangedTypedTraveller(profile, next, next.savedPassportNumber)
              : isUnchangedSavedTraveller(profile, next))
          if (!unchanged) {
            delete next.savedPassengerId
            delete next.savedFromTypedDetails
            delete next.savedPassportNumber
          }
        }
        return next
      }),
    )
    /* A changed traveller may need another seat, so the chosen seats are dropped. */
    setChoices([])
    setError(null)
  }
  function continueToSeats() {
    if (!itinerary) return
    const validation = validateTravellers(travellers, contact, itinerary)
    if (validation) {
      setError(validation.message)
      return
    }
    if (account.loading) {
      setError('Loading the customer’s saved travellers. Try again in a moment.')
      return
    }
    setError(null)
    setStep('seats')
  }
  async function resolveTravellers(current: StaffTravellerDraft[]) {
    const used = new Set<string>()
    const ids: Array<{ key: string; passengerId: string }> = []
    let working = current
    for (const person of current) {
      const profile = person.savedPassengerId ? savedTravellers.find((candidate) => candidate.id === person.savedPassengerId) : undefined
      const unchanged =
        profile &&
        (isUnchangedSavedTraveller(profile, person) ||
          (person.savedFromTypedDetails === true && isUnchangedTypedTraveller(profile, person, person.savedPassportNumber)))
      if (profile && unchanged) {
        if (used.has(profile.id)) throw new Error('Choose a different saved traveller for each passenger.')
        used.add(profile.id)
        ids.push({ key: person.key, passengerId: profile.id })
        continue
      }
      if (person.savedPassengerId && !profile) throw new Error('The saved traveller could not be loaded. Choose the traveller again.')
      const created = await saveTraveller(person)
      used.add(created.id)
      ids.push({ key: person.key, passengerId: created.id })
      setAddedTravellers((existing) => (existing.some((item) => item.id === created.id) ? existing : [...existing, created]))
      working = working.map((item) =>
        item.key === person.key
          ? { ...item, savedPassengerId: created.id, savedFromTypedDetails: true, savedPassportNumber: person.passportNumber }
          : item,
      )
      setTravellers(working)
    }
    return { ids, travellers: working }
  }
  async function createHold(expectedTotal: number, selectedSeats: SeatChoice[]) {
    if (!customer || !itinerary || inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    try {
      const validation = validateTravellers(travellers, contact, itinerary)
      if (validation) throw new Error(validation.message)
      validateSeatChoices(selectedSeats, travellers, itinerary)
      const { ids, travellers: resolvedTravellers } = await resolveTravellers(travellers)
      const idFor = (key: string) => ids.find((person) => person.key === key)!.passengerId
      const request: BookForCustomerRequest = {
        customerId: customer.customerId,
        tripType: itinerary.request.tripType,
        paymentType: 'cash',
        passengers: resolvedTravellers.map((person) => ({
          passengerId: idFor(person.key),
          passengerType: person.expectedType,
          ...(person.expectedType === 'infant' ? { lapOfPassengerId: idFor(person.lapOfKey) } : {}),
        })),
        segments: itinerary.selections.map(({ flight, fare }) => ({
          flightId: flight.flightId,
          cabin: fare.cabin,
          fareClassId: fare.fareClassId,
          fareQuoteId: fare.fareQuoteId,
        })),
        contactEmail: contact.email.trim(),
        contactPhone: contact.phone.trim(),
        promoCode: contact.promoCode.trim() || undefined,
        expectedTotal,
        seats: selectedSeats.map((choice) => ({
          passengerId: idFor(choice.travellerKey),
          flightId: choice.flightId,
          seatCode: choice.seatCode,
        })),
      }
      const body = JSON.stringify(request)
      /* The same request keeps the same idempotency key, so a retry after a refresh is not a second booking. */
      const next = attempt && attempt.body === body ? attempt : { body, key: crypto.randomUUID() }
      setAttempt(next)
      saveBookingDraft({
        version: 3,
        accountId,
        step,
        search: searchState,
        itinerary,
        travellers: resolvedTravellers,
        contact,
        choices: selectedSeats,
        held,
        attempt: next,
        checkout: null,
      })
      const booking = await bookForCustomer(request, next.key)
      setHeld(booking)
      setStep('held')
      setPaymentAttempt(null)
      setPaymentPage(null)
      setPaymentError(null)
      setPaymentCaptured(false)
    } catch (cause) {
      setError(
        cause instanceof ApiError && cause.code === 'PRICE_CHANGED'
          ? 'The fare has changed. Return to flights and check the new price. No booking was held.'
          : cause instanceof ApiError && cause.code === 'SEAT_UNAVAILABLE'
            ? 'A chosen seat is no longer available. Pick another seat and try again. No booking was held.'
            : cause instanceof ApiError && cause.code === 'FARE_UNAVAILABLE'
              ? 'This fare is no longer available. Return to flights and choose another option. No booking was held.'
              : cause instanceof Error
                ? cause.message
                : 'We could not create the booking. Please try again.',
      )
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  async function takePayment() {
    if (!held || paymentBusy) return
    setPaymentBusy(true)
    setPaymentError(null)
    try {
      /* The held booking keeps one key, so a double click or a retry after a refresh is the same payment. */
      const next = paymentAttempt?.reference === held.reference ? paymentAttempt : { reference: held.reference, key: crypto.randomUUID() }
      setPaymentAttempt(next)
      saveBookingDraft({
        version: 3,
        accountId,
        step,
        search: searchState,
        itinerary,
        travellers,
        contact,
        choices,
        held,
        attempt,
        checkout: next,
      })
      const result = await checkoutForCustomer(held.reference, next.key)
      if (result.checkoutUrl) {
        setPaymentPage(result.checkoutUrl)
        window.open(result.checkoutUrl, '_blank', 'noopener')
        return
      }
      if (result.status === 'captured') {
        setPaymentPage(null)
        setPaymentCaptured(true)
        await refreshBookingStatus()
        return
      }
      if (paymentAttemptIsDead(result.status)) {
        /* This key belongs to an ended payment; a retry must start a new payment with a fresh key. */
        setPaymentAttempt(null)
        setPaymentPage(null)
      }
      setPaymentError(paymentResultMessage(result.status))
      await refreshBookingStatus()
    } catch (cause) {
      setPaymentError(paymentErrorMessage(cause))
      if (
        cause instanceof ApiError &&
        (cause.code === 'PAYMENT_NOT_PAYABLE' || cause.code === 'HOLD_TOO_SHORT' || cause.code === 'BOOKING_NOT_FOUND')
      ) {
        await refreshBookingStatus()
      }
    } finally {
      setPaymentBusy(false)
    }
  }
  return (
    <div className="flex flex-col">
      <section className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 text-left md:py-10 [&_h1]:m-0 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold pb-0 md:pb-0">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1>Book for customer</h1>
          </div>
        </div>
        <p className="m-0 text-muted-foreground">Select a customer, then choose flights and enter the booking details on their behalf.</p>
        {(account.error || search.error) && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription className="flex flex-wrap items-center gap-2">
              {account.error ?? search.error}
              {account.error && (
                <Button variant="outline" size="sm" onClick={account.retry}>
                  Try again
                </Button>
              )}
            </AlertDescription>
          </Alert>
        )}
        {customerMissing && (
          <Alert variant="destructive">
            <CircleAlert />
            <AlertDescription className="flex flex-wrap items-center gap-2">
              That customer is no longer available. Choose a customer again to continue.
            </AlertDescription>
          </Alert>
        )}
        <Card>
          <CardContent className="space-y-2.5">
            <Field className="max-w-xl">
              <FieldLabel htmlFor="staff-booking-customer-search">Find a customer</FieldLabel>
              <Input
                id="staff-booking-customer-search"
                type="search"
                placeholder="Name, email or phone"
                autoComplete="off"
                value={searchTerm}
                disabled={busy || activeStep === 'held'}
                onChange={(event) => setSearchTerm(event.target.value)}
              />
            </Field>
            {searchTerm.trim().length >= 2 && (
              <Field className="max-w-xl">
                <FieldLabel htmlFor="staff-booking-customer">Customer</FieldLabel>
                <Select
                  value=""
                  disabled={search.loading || busy || activeStep === 'held' || search.results.length === 0}
                  onValueChange={(value) => {
                    const next = search.results.find((row) => row.accountId === value)
                    if (next) chooseCustomer(next)
                  }}
                >
                  <SelectTrigger id="staff-booking-customer" className="w-full">
                    <SelectValue
                      placeholder={
                        search.loading ? 'Searching…' : search.results.length ? 'Choose a customer' : 'No customers match this search'
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {search.results.map((row) => (
                      <SelectItem key={row.accountId} value={row.accountId}>
                        {row.name} · {row.email}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
            {account.loading && <p className="text-sm text-muted-foreground">Loading the customer…</p>}
            {customer && (
              <p className="text-sm text-muted-foreground">
                Booking for <strong className="text-foreground">{customer.name}</strong> · {customer.email}
                {customer.phone ? ` · ${customer.phone}` : ''}
              </p>
            )}
          </CardContent>
        </Card>
      </section>
      {activeStep === 'search' && (
        <FlightSearchPage
          urlState={searchState ?? undefined}
          onUrlChange={setSearchState}
          initialItinerary={searchState ? undefined : (itinerary ?? undefined)}
          onContinue={customer && !account.error ? chooseFlights : undefined}
        />
      )}
      {activeStep !== 'search' && itinerary && (
        <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 text-left md:py-10 [&_h1]:m-0 [&_h1]:text-2xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold">
          <header className="space-y-1">
            <h1>{stageCopy.title}</h1>
            <p className="text-muted-foreground">{stageCopy.intro}</p>
          </header>
          <StaffBookingStepper stages={STAFF_BOOKING_STAGES} current={stageIndex} />
          <div
            className={`grid items-start gap-6 [&>div]:min-w-0 ${activeStep === 'seats' ? 'grid-cols-1' : 'grid-cols-1 lg:grid-cols-[minmax(0,1fr)_260px]'}`}
          >
            <div>
              {activeStep === 'passengers' && (
                <PassengersPage
                  itinerary={itinerary}
                  travellers={travellers}
                  contact={contact}
                  onTravellerChange={updateTraveller}
                  onContactChange={setContact}
                  onBack={() => {
                    setError(null)
                    setStep('search')
                  }}
                  onContinue={continueToSeats}
                  error={error}
                  savedTravellers={savedTravellers}
                  savedLoading={account.loading}
                  savedError={account.error}
                  savedForCustomer
                />
              )}
              {activeStep === 'seats' && (
                <StaffSeatStep
                  itinerary={itinerary}
                  currency={tripCurrency}
                  travellers={travellers}
                  choices={choices}
                  busy={busy}
                  error={error}
                  promoCode={contact.promoCode.trim() || undefined}
                  onChange={(next) => {
                    if (!inFlight.current) {
                      setChoices(next)
                      setError(null)
                    }
                  }}
                  onBack={() => {
                    setError(null)
                    setStep('passengers')
                  }}
                  onContinue={(expectedTotal) => void createHold(expectedTotal, choices)}
                  onSkip={(expectedTotal) => void createHold(expectedTotal, [])}
                />
              )}
              {activeStep === 'held' && held && (
                <Card className="min-w-0 gap-4 p-5 sm:p-6 [&>p]:text-sm [&>p]:text-muted-foreground">
                  <span
                    className={`inline-flex w-fit rounded-md border px-2 py-0.5 text-xs font-medium ${
                      paymentConfirmed
                        ? 'border-success/25 bg-success-soft text-success'
                        : holdEnded
                          ? 'border-danger/25 bg-danger-soft text-danger'
                          : 'border-warning/25 bg-warning-soft text-warning'
                    }`}
                  >
                    {paymentConfirmed
                      ? 'Confirmed · tickets issued'
                      : holdEnded
                        ? bookingDetail?.status === 'cancelled'
                          ? 'Cancelled'
                          : 'Hold expired'
                        : 'Held · awaiting payment'}
                  </span>
                  <p className="text-xs font-medium text-muted-foreground">Booking reference</p>
                  <h2 className="font-mono text-3xl font-semibold tracking-widest">{held.reference}</h2>
                  <dl className="grid grid-cols-[repeat(auto-fit,minmax(160px,1fr))] gap-3.5 border-y py-4 [&_dt]:text-xs [&_dt]:text-muted-foreground [&_dd]:mt-1 [&_dd]:font-semibold">
                    <div>
                      <dt>Customer</dt>
                      <dd>{customer ? customer.name : 'Selected customer'}</dd>
                    </div>
                    <div>
                      <dt>{paymentConfirmed ? 'Total paid' : 'Total'}</dt>
                      <dd>{money(held.total, held.currency)}</dd>
                    </div>
                    {paymentConfirmed ? (
                      <div>
                        <dt>Confirmed</dt>
                        <dd>{bookingDetail?.confirmedAt ? formatDateTime(bookingDetail.confirmedAt) : 'Paid'}</dd>
                      </div>
                    ) : (
                      <div>
                        <dt>Hold expires</dt>
                        <dd>{formatDateTime(held.holdExpiresAt)}</dd>
                      </div>
                    )}
                  </dl>
                  {paymentConfirmed && ticketNumbers.length > 0 && (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-muted-foreground">Tickets</p>
                      <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
                        {ticketNumbers.map((ticket) => (
                          <li key={ticket} className="rounded-md border bg-muted px-2 py-0.5 font-mono text-sm">
                            {ticketLabel(ticket)}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {paymentConfirmed ? (
                    <p className="text-sm text-muted-foreground">
                      The customer’s payment went through and tickets are issued. They can also see the booking in their account.
                    </p>
                  ) : holdEnded ? (
                    <p className="text-sm text-muted-foreground">
                      The hold ended before this booking was paid, so it can no longer be paid. Start a new booking to hold seats again.
                    </p>
                  ) : paymentPage ? (
                    <div className="space-y-2 rounded-lg border bg-secondary px-4 py-3 text-sm" role="status">
                      <p className="m-0 font-semibold text-foreground">Waiting for payment</p>
                      <p className="m-0 text-muted-foreground">
                        The payment page is open in a new tab. Ask the customer to pay there; this page checks the booking every few seconds
                        and updates when the payment goes through.
                      </p>
                      {bookingStatusError && (
                        <p className="m-0 text-danger" role="alert">
                          We could not check the booking status automatically. Use <strong>Check status</strong> to try again.
                        </p>
                      )}
                    </div>
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      This booking is not confirmed and the hold ends when the timer runs out or the booking is cancelled. Take payment now,
                      or share the reference so the customer can pay from their own account.
                    </p>
                  )}
                  {paymentError && !paymentConfirmed && !holdEnded && (
                    <Alert variant="destructive">
                      <CircleAlert />
                      <AlertDescription>{paymentError}</AlertDescription>
                    </Alert>
                  )}
                  <div className="flex flex-col-reverse items-stretch justify-between gap-3 sm:flex-row sm:flex-wrap sm:items-center">
                    <Button variant="outline" type="button" onClick={startNewBooking} disabled={paymentBusy}>
                      Start a new booking
                    </Button>
                    {paymentConfirmed ? (
                      <Button asChild>
                        <Link to="/booking-lookup" search={{ reference: held.reference }}>
                          Open booking lookup
                        </Link>
                      </Button>
                    ) : holdEnded ? (
                      <Button variant="outline" asChild>
                        <Link to="/booking-lookup" search={{ reference: held.reference }}>
                          Open booking lookup
                        </Link>
                      </Button>
                    ) : (
                      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:justify-end">
                        <Button variant="outline" asChild>
                          <Link to="/booking-lookup" search={{ reference: held.reference }}>
                            Open booking lookup
                          </Link>
                        </Button>
                        {paymentPage ? (
                          <>
                            <Button variant="outline" type="button" onClick={() => void refreshBookingStatus()}>
                              Check status
                            </Button>
                            <Button asChild>
                              <a href={paymentPage} target="_blank" rel="noopener noreferrer">
                                Open payment page
                              </a>
                            </Button>
                          </>
                        ) : (
                          <Button type="button" onClick={() => void takePayment()} disabled={paymentBusy}>
                            {paymentBusy ? 'Starting payment…' : 'Take payment'}
                          </Button>
                        )}
                      </div>
                    )}
                  </div>
                </Card>
              )}
            </div>
            {activeStep !== 'seats' && (
              <Card className="order-2 md:order-none lg:sticky lg:top-16" aria-label="Staff trip summary">
                <CardContent className="space-y-3">
                  <CardTitle>Your customer’s trip</CardTitle>
                  {itinerary.selections.map(({ flight, fare }) => (
                    <article key={flight.flightId} className="space-y-1 border-b pb-3">
                      <strong>
                        {flight.origin} → {flight.destination}
                      </strong>
                      <p className="text-xs text-muted-foreground">
                        {flight.flightNumber} · {fare.cabin.replace('_', ' ')}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {new Intl.DateTimeFormat('en-GB', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                          timeZone: flight.originTimeZone,
                        }).format(new Date(flight.depAt))}
                      </p>
                    </article>
                  ))}
                  <strong className="block text-xl tabular-nums">{money(itinerary.expectedTotal, tripCurrency)}</strong>
                  <p className="text-xs text-muted-foreground">The hold lasts 15 minutes from booking creation.</p>
                </CardContent>
              </Card>
            )}
          </div>
        </main>
      )}
    </div>
  )
}
