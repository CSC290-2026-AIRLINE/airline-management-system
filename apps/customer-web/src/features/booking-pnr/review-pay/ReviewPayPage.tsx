import { Link, useNavigate } from '@tanstack/react-router'
import { Button } from '@customer-web/components/ui/button'
import { useEffect, useRef, useState } from 'react'
import { useRefundsApi } from '@customer-web/features/payments-refunds/api/refunds'
import type { MyVoucherDto } from '@customer-web/features/payments-refunds/types'
import { ApiError, useBookingPnrApi } from '../api/client'
import type { BookingDetail, BookingServiceRequest, InsuranceOffer, InsurancePolicySummary } from '../api/types'
import { useBooking } from '../api/useBooking'
import { ApiErrorBanner } from '../components/ApiErrorBanner'
import { BookingRouteBar, type BookingStep } from '../components/BookingRouteBar'
import { PageShell } from '../components/PageShell'
import { HoldBanner } from '../components/HoldBanner'
import { BookingSeatChangesPanel } from '../seats/BookingSeatChangesPanel'
import { AssistanceRequestDialog } from '../assistance/AssistanceRequestDialog'
import type { AssistanceValue } from '../components/contracts'
import { heldSeatCount } from '../lib/booking'
import { toApiError } from '../lib/errors'
import { formatCabin, formatDate, formatMoney, formatTime } from '../lib/format'
import { CancelHoldDialog } from './CancelHoldDialog'
import { ChangeFlightsDialog } from './ChangeFlightsDialog'
import { ConfirmedState } from './ConfirmedState'
import { EditContactDialog } from './EditContactDialog'
import { EditPassengersDialog } from './EditPassengersDialog'
import { awardSearchForBooking, searchParamsForBooking } from './search-params-for-booking'
import controls from '../styles/controls'
import '../styles/tokens.css'

/** The steps of the booking, the same ones the route bar shows. */
const STEPS: BookingStep[] = [1, 2, 3, 4]

/** What the page says on each step of the held booking. */
const STEP_COPY: Record<BookingStep, { subtitle: string; note: string }> = {
  1: {
    subtitle: 'The flights of this booking.',
    note: 'Changing your flights releases this hold and takes you back to the search.',
  },
  2: {
    subtitle: 'The passengers of this booking.',
    note: 'You can change the contact details and add assistance while the hold runs.',
  },
  3: {
    subtitle: 'The seats of this booking.',
    note: 'You can change your seat while the hold runs. Your hold keeps running.',
  },
  4: {
    subtitle: 'Check your itinerary and passengers before paying.',
    note: 'You can go back to your flights, passengers and seats before you pay. Your hold keeps running.',
  },
}

export function ReviewPayPage({ reference, step }: { reference: string; step: BookingStep }) {
  const navigate = useNavigate()
  const { booking, error, isLoading, reload } = useBooking(reference)
  // The policy the confirm answered with, so the confirmation can show it right after paying.
  const [insurancePolicy, setInsurancePolicy] = useState<InsurancePolicySummary | null>(null)

  useEffect(() => {
    if (!booking) {
      return
    }
    if (booking.status === 'expired' || booking.status === 'cancelled') {
      void navigate({
        to: '/hold-expired/$reference',
        params: { reference },
        search: { reason: booking.status },
        replace: true,
      })
    }
  }, [booking, navigate, reference])

  if (isLoading && !booking) {
    return <LoadingState />
  }
  if (error) {
    return error.status === 404 ? <NotFoundState reference={reference} /> : <ErrorState error={error} onRetry={() => void reload()} />
  }
  if (!booking) {
    return <NotFoundState reference={reference} />
  }
  if (booking.status === 'confirmed') {
    return <ConfirmedState booking={booking} insurancePolicy={insurancePolicy} />
  }
  if (booking.status === 'expired' || booking.status === 'cancelled') {
    return <LoadingState />
  }

  return <HeldReview booking={booking} onReload={reload} step={step} onInsurancePolicy={setInsurancePolicy} />
}

function HeldReview({
  booking,
  onReload,
  step,
  onInsurancePolicy,
}: {
  booking: BookingDetail
  onReload: () => Promise<void>
  step: BookingStep
  onInsurancePolicy: (policy: InsurancePolicySummary | null) => void
}) {
  const navigate = useNavigate()
  const api = useBookingPnrApi()
  const [cancelOpen, setCancelOpen] = useState(false)
  const [isConfirming, setIsConfirming] = useState(false)
  const [isCancelling, setIsCancelling] = useState(false)
  const [confirmError, setConfirmError] = useState<ApiError | null>(null)
  const [cancelError, setCancelError] = useState<ApiError | null>(null)
  const [contactOpen, setContactOpen] = useState(false)
  const [flightsOpen, setFlightsOpen] = useState(false)
  const [isReleasing, setIsReleasing] = useState(false)
  const [releaseError, setReleaseError] = useState<ApiError | null>(null)
  const [assistancePassengerId, setAssistancePassengerId] = useState<string | null>(null)
  const [passengersOpen, setPassengersOpen] = useState(false)
  const [insuranceOffer, setInsuranceOffer] = useState<InsuranceOffer>({ kind: 'none' })
  const [addInsurance, setAddInsurance] = useState(false)
  // The customer's usable vouchers (feature 5b) and the one picked for this payment.
  const refundsApi = useRefundsApi()
  const [vouchers, setVouchers] = useState<MyVoucherDto[]>([])
  const [voucherCode, setVoucherCode] = useState<string | null>(null)
  // One key per order of this booking's checkout, so a double click or a second tab is the same payment. A changed order
  // (insurance or a voucher added or dropped) needs a new key: the old one would answer with the payment it replaced.
  const checkoutKeys = useRef(new Map<string, string>())

  const countdownPaused = isConfirming || isCancelling || cancelOpen || confirmError !== null || cancelError !== null

  const seatCount = heldSeatCount(booking)
  const seatLabel = seatCount > 0 ? `${seatCount} held seat${seatCount === 1 ? '' : 's'}` : 'held seats'
  const copy = STEP_COPY[step]
  // Step 4 is the review & pay itself, the page the customer pays on. The other steps show one part of the booking.
  const isPayStep = step === 4

  /* Feature 11's travel insurance offer for the booker's tier. Without it the page simply shows no insurance. */
  useEffect(() => {
    let cancelled = false
    api
      .getInsuranceOffer(booking.reference)
      .then((offer) => {
        if (!cancelled) setInsuranceOffer(offer)
      })
      .catch(() => {
        if (!cancelled) setInsuranceOffer({ kind: 'none' })
      })
    return () => {
      cancelled = true
    }
    // The offer depends only on the booking; the api object is recreated on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking.reference])
  const insuranceAddOn = insuranceOffer.kind === 'member_price' && addInsurance ? insuranceOffer : null

  /* Feature 5b's vouchers. Without them the page simply shows no voucher card. */
  useEffect(() => {
    let cancelled = false
    refundsApi
      .listMyVouchers()
      .then((list) => {
        if (!cancelled) setVouchers(list.items.filter((voucher) => voucher.status === 'active' && voucher.currency === booking.currency))
      })
      .catch(() => {
        if (!cancelled) setVouchers([])
      })
    return () => {
      cancelled = true
    }
    // The list depends only on the booking's currency; the api object is recreated on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [booking.currency])
  const voucher = vouchers.find((candidate) => candidate.code === voucherCode) ?? null
  const payTotal = booking.total + (insuranceAddOn?.price ?? 0)
  // A voucher is used whole: it covers at most the total, and the rest of its value is forfeited.
  const voucherAmount = voucher ? Math.min(voucher.amount, payTotal) : 0

  /** The key of the order as it stands now, made once so a repeat click on the same order is the same payment. */
  function checkoutKeyFor(order: string): string {
    const known = checkoutKeys.current.get(order)
    if (known) return known
    const created = crypto.randomUUID()
    checkoutKeys.current.set(order, created)
    return created
  }

  /** Opens another step of this booking, so the customer can walk back and forth while the hold runs. */
  function goToStep(next: BookingStep) {
    void navigate({
      to: '/review-pay/$reference',
      params: { reference: booking.reference },
      search: { step: next },
    })
  }

  /**
   * Pay now: Feature 5a starts the payment. A card goes to the provider's hosted page and comes back to the payment result,
   * which shows the booking once the payment is captured; a payment that needs no page is settled here and the booking is
   * reloaded as confirmed. The same key for every click on this booking makes a double click one payment.
   */
  async function handleConfirm() {
    setIsConfirming(true)
    setConfirmError(null)

    try {
      const result = await api.checkoutBooking(
        booking.reference,
        { addInsurance: insuranceAddOn !== null, voucherCode: voucher?.code },
        checkoutKeyFor(`${insuranceAddOn !== null}|${voucher?.code ?? ''}`),
      )
      if (result.checkoutUrl) {
        window.location.assign(result.checkoutUrl)
        return
      }
      if (result.status !== 'captured') {
        // The seller refused (the seats are gone, the hold ran out): nobody was charged, and the booking says why on reload.
        setConfirmError(new ApiError('PAYMENT_NOT_COMPLETED', 'The payment could not be completed, and you were not charged.', 409))
        await onReload()
        return
      }
      onInsurancePolicy(result.insurancePolicy)
      await onReload()
    } catch (error) {
      const apiError = toApiError(error)
      if (apiError.code === 'HOLD_EXPIRED_REFUNDED') {
        void navigate({
          to: '/hold-expired/$reference',
          params: { reference: booking.reference },
          search: { reason: 'refunded' },
          replace: true,
        })
        return
      }
      if (apiError.code === 'INVALID_BOOKING_STATE' || apiError.code === 'PAYMENT_NOT_PAYABLE') {
        await onReload()
        return
      }
      setConfirmError(apiError)
    } finally {
      setIsConfirming(false)
    }
  }

  async function handleCancel() {
    setIsCancelling(true)
    setCancelError(null)

    try {
      await api.cancelBooking(booking.reference)
      void navigate({
        to: '/hold-expired/$reference',
        params: { reference: booking.reference },
        search: { reason: 'cancelled' },
        replace: true,
      })
    } catch (error) {
      const apiError = toApiError(error)
      if (apiError.code === 'INVALID_BOOKING_STATE') {
        await onReload()
        return
      }
      setCancelError(apiError)
    } finally {
      setIsCancelling(false)
    }
  }

  /** The contact details of a held booking can be changed in place: the price does not move. */
  async function handleSaveContact(contact: { contactEmail: string; contactPhone?: string }) {
    await api.updateContact(booking.reference, contact)
    await onReload()
  }

  /** The flights of a held booking cannot be swapped, so changing them releases the hold and starts a new search. */
  async function handleChangeFlights() {
    setIsReleasing(true)
    setReleaseError(null)
    try {
      await api.cancelBooking(booking.reference)
      if (booking.paymentType === 'miles') void navigate({ to: '/loyalty/flights', search: awardSearchForBooking(booking) })
      else void navigate({ to: '/search', search: searchParamsForBooking(booking) })
    } catch (error) {
      setReleaseError(toApiError(error))
    } finally {
      setIsReleasing(false)
    }
  }

  /** The pay action belongs to the review & pay step. The other steps send the customer back to it. */
  const payAction = (
    <Button type="button" onClick={() => void handleConfirm()} disabled={isConfirming || isCancelling}>
      {isConfirming ? 'Processing payment…' : 'Pay now'}
    </Button>
  )

  return (
    <>
      <PageShell
        title={
          <span className="inline-flex flex-wrap items-center gap-3">
            Review &amp; pay
            <span className="rounded-md border border-white/30 bg-white/10 px-2 py-0.5 font-mono text-xs font-normal text-white">
              Booking {booking.reference}
            </span>
          </span>
        }
        subtitle={copy.subtitle}
      >
        <div className="space-y-6">
          {/* The bar takes the customer back to a step of this booking. Every step but the one they are on can be
              opened, so they can walk back and forth while the hold runs. */}
          <BookingRouteBar
            currentStep={step}
            clickableSteps={STEPS.filter((item) => item !== step)}
            onStepClick={(next) => goToStep(next)}
          />
          <HoldBanner
            reference={booking.reference}
            holdExpiresAt={booking.holdExpiresAt}
            serverNow={booking.serverNow}
            paused={countdownPaused}
            onExpire={() => {
              void navigate({
                to: '/hold-expired/$reference',
                params: { reference: booking.reference },
                search: { reason: 'expired' },
                replace: true,
              })
            }}
          />

          {confirmError ? <ApiErrorBanner error={confirmError} /> : null}

          <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
            <div className="min-w-0 space-y-6">
              {step === 1 || isPayStep ? (
                <FlightsCard
                  booking={booking}
                  onEdit={isPayStep ? () => goToStep(1) : undefined}
                  onChangeFlights={() => setFlightsOpen(true)}
                />
              ) : null}
              {step === 2 || isPayStep ? (
                <PassengersCard
                  booking={booking}
                  onEdit={isPayStep ? () => goToStep(2) : undefined}
                  onEditContact={() => setContactOpen(true)}
                  onEditDetails={() => setPassengersOpen(true)}
                  onRequestAssistance={(passengerId) => setAssistancePassengerId(passengerId)}
                />
              ) : null}
              {/* The seat of a held booking can still be changed, so the panel works on a hold too. */}
              {step === 3 || isPayStep ? <BookingSeatChangesPanel reference={booking.reference} onChanged={() => void onReload()} /> : null}
            </div>

            <aside className="space-y-4 lg:sticky lg:top-16">
              <PriceCard booking={booking} insuranceAddOn={insuranceAddOn} voucherAmount={voucherAmount} />
              {isPayStep ? <ExtrasNote /> : null}
              {isPayStep ? (
                <InsuranceCard offer={insuranceOffer} checked={addInsurance} onChange={setAddInsurance} disabled={isConfirming} />
              ) : null}
              {isPayStep ? (
                <VoucherCard vouchers={vouchers} selected={voucherCode} onChange={setVoucherCode} disabled={isConfirming} />
              ) : null}

              <div className="flex flex-col gap-2 [&>*]:w-full">
                {isPayStep ? (
                  payAction
                ) : (
                  <Link
                    to="/review-pay/$reference"
                    params={{ reference: booking.reference }}
                    search={{ step: 4 }}
                    className={controls.primary}
                  >
                    Back to review &amp; pay
                  </Link>
                )}
                {isPayStep ? (
                  <Button variant="outline" type="button" onClick={() => goToStep(3)}>
                    Back to seats
                  </Button>
                ) : null}
                <Link to="/search" className={controls.secondary}>
                  Search again
                </Link>
                {isPayStep ? (
                  <Button
                    variant="outline"
                    type="button"

                    onClick={() => {
                      setCancelError(null)
                      setCancelOpen(true)
                    }}
                    disabled={isConfirming || isCancelling}
                  >
                    Cancel
                  </Button>
                ) : null}
              </div>

              <p className="text-xs text-muted-foreground">{copy.note}</p>
              {isPayStep ? (
                <p className="text-xs text-muted-foreground">Want a meal on board? You can add meals from your booking once it is paid.</p>
              ) : null}
            </aside>
          </div>
        </div>
      </PageShell>

      <CancelHoldDialog
        open={cancelOpen}
        reference={booking.reference}
        seatLabel={seatLabel}
        isCancelling={isCancelling}
        error={cancelError}
        onKeep={() => {
          setCancelOpen(false)
          setCancelError(null)
        }}
        onConfirm={() => void handleCancel()}
      />

      {/* The dialogs are mounted while they are open, so they always start with the details the booking holds now. */}
      {contactOpen ? (
        <EditContactDialog
          open
          contactEmail={booking.contactEmail}
          contactPhone={booking.contactPhone}
          onClose={() => setContactOpen(false)}
          onSave={handleSaveContact}
        />
      ) : null}

      {flightsOpen ? (
        <ChangeFlightsDialog
          open
          reference={booking.reference}
          seatLabel={seatLabel}
          isReleasing={isReleasing}
          error={releaseError}
          onKeep={() => {
            setFlightsOpen(false)
            setReleaseError(null)
          }}
          onConfirm={() => void handleChangeFlights()}
        />
      ) : null}

      {passengersOpen ? (
        <EditPassengersDialog
          open
          booking={booking}
          onClose={() => setPassengersOpen(false)}
          onRebooked={(reference) => {
            void navigate({ to: '/review-pay/$reference', params: { reference } })
          }}
        />
      ) : null}

      <AssistanceRequestDialog
        open={assistancePassengerId !== null}
        onClose={() => setAssistancePassengerId(null)}
        passengerName={booking.passengers
          .filter((person) => person.bookingPassengerId === assistancePassengerId)
          .map((person) => `${person.firstName} ${person.lastName}`)
          .join('')}
        flightLabel="All flights"
        onSubmit={async (value: AssistanceValue) => {
          if (!assistancePassengerId || !value.serviceCode) return
          await api.createServiceRequest(booking.reference, {
            bookingPassengerId: assistancePassengerId,
            bookingSegmentId: null,
            serviceCode: value.serviceCode,
            note: value.note || null,
          })
          await onReload()
        }}
      />
    </>
  )
}

function FlightsCard({
  booking,
  onEdit,
  onChangeFlights,
}: {
  booking: BookingDetail
  /** Jumps back to the flights step. Only on the review & pay step, where the card is a summary of the other steps. */
  onEdit?: () => void
  onChangeFlights: () => void
}) {
  const passengerById = new Map(booking.passengers.map((passenger) => [passenger.bookingPassengerId, passenger]))
  const seatsBySegment = new Map<string, string[]>()

  for (const coupon of booking.coupons) {
    if (!coupon.seatCode) {
      continue
    }
    const passenger = passengerById.get(coupon.bookingPassengerId)
    if (!passenger) {
      continue
    }
    const seats = seatsBySegment.get(coupon.bookingSegmentId) ?? []
    seats.push(`${coupon.seatCode} (${passenger.firstName})`)
    seatsBySegment.set(coupon.bookingSegmentId, seats)
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-6 text-card-foreground shadow-sm [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2>Flights</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" type="button" onClick={onChangeFlights}>
            Change flights
          </Button>
          {onEdit ? (
            <Button variant="outline" size="sm" type="button" onClick={onEdit}>
              Back to flights
            </Button>
          ) : null}
        </div>
      </div>
      {booking.segments.map((segment) => {
        const seats = seatsBySegment.get(segment.bookingSegmentId) ?? []
        return (
          <div className="flex flex-wrap items-start justify-between gap-2" key={segment.bookingSegmentId}>
            <div>
              <p className="text-sm font-medium">
                {segment.flightNumber} · {formatDate(segment.depAt, segment.originTimeZone)} · {formatCabin(segment.cabin)}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {segment.origin} {formatTime(segment.depAt, segment.originTimeZone)} → {segment.destination}{' '}
                {formatTime(segment.arrAt, segment.destinationTimeZone)} · direct
              </p>
            </div>
            <div className="text-sm text-muted-foreground">{seats.length > 0 ? `Seats ${seats.join(', ')}` : 'Seats: choose later'}</div>
          </div>
        )
      })}
    </section>
  )
}

function PassengersCard({
  booking,
  onEdit,
  onEditContact,
  onEditDetails,
  onRequestAssistance,
}: {
  booking: BookingDetail
  /** Jumps back to the passengers step. Only on the review & pay step, where the card is a summary of the other steps. */
  onEdit?: () => void
  onEditContact: () => void
  onEditDetails: () => void
  onRequestAssistance: (passengerId: string) => void
}) {
  const requestsByPassenger = new Map<string, BookingServiceRequest[]>()
  for (const request of booking.serviceRequests) {
    const requests = requestsByPassenger.get(request.bookingPassengerId) ?? []
    requests.push(request)
    requestsByPassenger.set(request.bookingPassengerId, requests)
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-6 text-card-foreground shadow-sm [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2>Passengers</h2>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" type="button" onClick={onEditDetails}>
            Edit details
          </Button>
          {onEdit ? (
            <Button variant="outline" size="sm" type="button" onClick={onEdit}>
              Back to passengers
            </Button>
          ) : null}
        </div>
      </div>
      {booking.passengers.map((passenger) => {
        const requests = requestsByPassenger.get(passenger.bookingPassengerId) ?? []
        const lapAdult = passenger.lapOfBookingPassengerId
          ? booking.passengers.find((adult) => adult.bookingPassengerId === passenger.lapOfBookingPassengerId)
          : undefined
        const passengerDetail =
          passenger.passengerType === 'infant' && lapAdult ? `infant · on ${lapAdult.firstName}'s lap` : passenger.passengerType

        return (
          <div
            className="flex flex-wrap items-start justify-between gap-2 border-b pb-3 last:border-b-0 last:pb-0"
            key={passenger.bookingPassengerId}
          >
            <div>
              <p className="text-sm font-medium">
                {passenger.firstName} {passenger.lastName}
              </p>
              <p className="text-sm text-muted-foreground">{passengerDetail}</p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {requests.length === 0 ? (
                <span className="text-sm text-muted-foreground">no extras</span>
              ) : (
                requests.map((request) => (
                  <span
                    className="inline-flex items-center rounded-md border border-warn/25 bg-warn/10 px-2 py-0.5 text-xs font-medium text-warn"
                    key={request.serviceRequestId}
                    title={request.decisionNote ?? undefined}
                  >
                    {request.serviceCode} {request.status}
                    {request.status === 'requested' ? ' · staff will review' : ''}
                  </span>
                ))
              )}
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button variant="link" className="h-auto p-0" type="button" onClick={() => onRequestAssistance(passenger.bookingPassengerId)}>
                Request assistance
              </Button>
            </div>
          </div>
        )
      })}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <div>
          <p className="text-sm text-muted-foreground">Contact for this booking</p>
          <p className="text-sm">
            {booking.contactEmail}
            {booking.contactPhone ? ` · ${booking.contactPhone}` : ''}
          </p>
        </div>
        <Button variant="outline" size="sm" type="button" onClick={onEditContact}>
          Change contact details
        </Button>
      </div>
    </section>
  )
}

/** Onboard meals and shop products (feature 12) are optional. They are ordered once the booking is confirmed. */
function ExtrasNote() {
  return (
    <section
      className="flex flex-col gap-2 rounded-xl border bg-card p-6 text-card-foreground shadow-sm [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold"
      aria-labelledby="rp-extras-title"
    >
      <h2 id="rp-extras-title">Meals &amp; extras (optional)</h2>
      <p className="m-0 text-sm text-muted-foreground">
        After you pay, you can add meals, snacks and duty-free to this booking. Ordering stays open until 48 hours before departure.
      </p>
    </section>
  )
}

/**
 * Travel insurance, a loyalty tier benefit (feature 11): included for some tiers, an add-on at the member price for
 * others, and absent otherwise. The policy is issued when the booking is confirmed.
 */
function InsuranceCard({
  offer,
  checked,
  onChange,
  disabled,
}: {
  offer: InsuranceOffer
  checked: boolean
  onChange: (checked: boolean) => void
  disabled: boolean
}) {
  if (offer.kind === 'none') {
    return null
  }

  return (
    <section
      className="flex flex-col gap-4 rounded-xl border bg-card p-6 text-card-foreground shadow-sm [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold"
      aria-labelledby="rp-insurance-title"
    >
      <h2 id="rp-insurance-title">Travel insurance</h2>
      {offer.kind === 'included' ? (
        <p className="text-sm">Included with your {offer.tierName} membership. The policy is issued when you pay.</p>
      ) : (
        <label className="flex cursor-pointer items-start gap-2.5 text-sm [&_input]:mt-0.5 [&_input]:size-4 [&_input]:accent-primary [&_small]:block">
          <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} disabled={disabled} />
          <span>
            Add travel insurance for {formatMoney(offer.price, offer.currency)}
            <small className="text-xs text-muted-foreground">{offer.tierName} member price, covering everyone on this booking.</small>
          </span>
        </label>
      )}
    </section>
  )
}

/**
 * Compensation vouchers (feature 5b) the customer can spend on this payment. One can be used, whole; checkout checks it again
 * and says so if it can no longer be used. A customer with no usable voucher does not see the card.
 */
function VoucherCard({
  vouchers,
  selected,
  onChange,
  disabled,
}: {
  vouchers: MyVoucherDto[]
  selected: string | null
  onChange: (code: string | null) => void
  disabled: boolean
}) {
  if (vouchers.length === 0) {
    return null
  }

  return (
    <section
      className="flex flex-col gap-4 rounded-xl border bg-card p-6 text-card-foreground shadow-sm [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold"
      aria-labelledby="rp-voucher-title"
    >
      <h2 id="rp-voucher-title">Voucher</h2>
      <div className="flex flex-col gap-3" role="radiogroup" aria-labelledby="rp-voucher-title">
        <label className="flex cursor-pointer items-start gap-2.5 text-sm [&_input]:mt-0.5 [&_input]:size-4 [&_input]:accent-primary">
          <input type="radio" name="voucher" checked={selected === null} onChange={() => onChange(null)} disabled={disabled} />
          <span>Don&apos;t use a voucher</span>
        </label>
        {vouchers.map((voucher) => (
          <label
            key={voucher.id}
            className="flex cursor-pointer items-start gap-2.5 text-sm [&_input]:mt-0.5 [&_input]:size-4 [&_input]:accent-primary [&_small]:block"
          >
            <input
              type="radio"
              name="voucher"
              checked={selected === voucher.code}
              onChange={() => onChange(voucher.code)}
              disabled={disabled}
            />
            <span>
              <span className="font-mono">{voucher.code}</span> · {formatMoney(voucher.amount, voucher.currency)}
              <small className="text-xs text-muted-foreground">
                {voucher.description} Valid until {formatDate(voucher.expires_at)}.
              </small>
            </span>
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        A voucher is used once, in full. If it is worth more than your total, the excess is forfeited.
      </p>
    </section>
  )
}

function PriceCard({
  booking,
  insuranceAddOn,
  voucherAmount,
}: {
  booking: BookingDetail
  insuranceAddOn: { price: number; currency: string } | null
  voucherAmount: number
}) {
  const totals = new Map<string, number>()
  for (const coupon of booking.coupons) {
    totals.set(coupon.bookingPassengerId, (totals.get(coupon.bookingPassengerId) ?? 0) + coupon.priceTotal)
  }

  return (
    <section className="flex flex-col gap-4 rounded-xl border bg-card p-6 text-card-foreground shadow-sm [&_h2]:m-0 [&_h2]:text-base [&_h2]:font-semibold">
      <h2>Price</h2>
      {booking.passengers.map((passenger) => (
        <div className="flex justify-between gap-3 text-sm [&>span:last-child]:tabular-nums" key={passenger.bookingPassengerId}>
          <span>
            {passenger.firstName} · {passenger.passengerType}
          </span>
          <span>{formatMoney(totals.get(passenger.bookingPassengerId) ?? 0, booking.currency)}</span>
        </div>
      ))}
      {insuranceAddOn ? (
        <div className="flex justify-between gap-3 text-sm [&>span:last-child]:tabular-nums">
          <span>Travel insurance</span>
          <span>{formatMoney(insuranceAddOn.price, insuranceAddOn.currency)}</span>
        </div>
      ) : null}
      <div className="flex justify-between gap-3 border-t pt-3 text-base font-semibold tabular-nums">
        <span>Total</span>
        <span>{formatMoney(booking.total + (insuranceAddOn?.price ?? 0), booking.currency)}</span>
      </div>
      {voucherAmount > 0 ? (
        <>
          <div className="flex justify-between gap-3 text-sm tabular-nums">
            <span>Voucher</span>
            <span>−{formatMoney(voucherAmount, booking.currency)}</span>
          </div>
          <div className="flex justify-between gap-3 text-base font-semibold tabular-nums">
            <span>To pay by card</span>
            <span>{formatMoney(booking.total + (insuranceAddOn?.price ?? 0) - voucherAmount, booking.currency)}</span>
          </div>
        </>
      ) : null}
      <p className="text-xs text-muted-foreground">Fares are quoted by pricing and fixed for this hold. Payment is taken at checkout.</p>
    </section>
  )
}

function LoadingState() {
  return (
    <PageShell>
      <div
        className="space-y-3 rounded-xl border bg-card p-6 text-left shadow-xs [&_h1]:m-0 [&_h1]:text-lg [&_h1]:font-semibold"
        aria-busy="true"
      >
        <h1>Loading booking…</h1>
        <p className="text-sm text-muted-foreground">Checking your hold.</p>
      </div>
    </PageShell>
  )
}

function NotFoundState({ reference }: { reference: string }) {
  return (
    <PageShell>
      <div className="space-y-3 rounded-xl border bg-card p-6 text-left shadow-xs [&_h1]:m-0 [&_h1]:text-lg [&_h1]:font-semibold">
        <h1>We couldn&apos;t find booking {reference}</h1>
        <p className="text-sm text-muted-foreground">Check the reference or go back to your trips.</p>
        <div className="flex flex-wrap gap-2">
          <Link to="/bookings" className={controls.primary}>
            Go to My Trips
          </Link>
          <Link to="/search" className={controls.secondary}>
            Search flights
          </Link>
        </div>
      </div>
    </PageShell>
  )
}

function ErrorState({ error, onRetry }: { error: ApiError; onRetry: () => void }) {
  return (
    <PageShell>
      <div className="space-y-3 rounded-xl border bg-card p-6 text-left shadow-xs [&_h1]:m-0 [&_h1]:text-lg [&_h1]:font-semibold">
        <ApiErrorBanner error={error} />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" type="button" onClick={onRetry}>
            Try again
          </Button>
          <Link to="/bookings" className={controls.secondary}>
            Go to My Trips
          </Link>
        </div>
      </div>
    </PageShell>
  )
}
