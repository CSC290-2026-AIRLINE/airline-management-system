// Feature 12 — Onboard Products. The Add Extra Services page (page 2
// of the Figma). The customer picks a flight, picks a passenger, picks
// a product, and the right-column "Your order" card shows the running
// total. On Place order: $0 short-circuits to confirmed + back to the
// booking; >$0 creates a pending_payment order and shows a dev alert
// (F5 hand-off comes in a later page).
//
// Data flow:
// - The booking is fetched once to get passengers + flights.
// - Catalog + cabin setting are re-fetched whenever the active flight
//   changes. The in-memory cart is also reset on flight switch —
//   per-passenger choices belong to the flight they were made for.
// - The cart is a flat list of lines keyed by passengerId. A passenger
//   without entries is on the cabin's default meal (no order line).
// - On Place order: flatten the cart into payload lines, then either
//   confirm+return ($0) or stay put with a dev alert (>$0).
//
// UI: meals use the radio-row UI (single choice per passenger);
// snacks / drinks / duty-free use a table with a quantity stepper.

import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import { Alert, AlertDescription } from '@customer-web/components/ui/alert'
import { Button } from '@customer-web/components/ui/button'
import { Card, CardDescription, CardHeader, CardTitle } from '@customer-web/components/ui/card'
import { Skeleton } from '@customer-web/components/ui/skeleton'
import { useAppAuth } from '../../auth/AuthProvider'
import {
  cancelProductOrder,
  fetchBooking,
  fetchProductOrdersForBooking,
  fetchShop,
  openOrderCheckout,
  placeOrder,
  reportPayment,
} from './api'
import { CabinInfoStrip } from './CabinInfoStrip'
import { CategoryTabs } from './CategoryTabs'
import { CountdownBanner } from './CountdownBanner'
import { FlightSwitcher } from './FlightSwitcher'
import { OrderSummary } from './OrderSummary'
import { PassengerPicker } from './PassengerPicker'
import { ProductList } from './ProductList'
import { defaultCutoffFor } from './format'
import type { Booking, CabinSetting, Cart, CartLine, PlaceOrderPayload, Product, ProductOrder } from './types'

export interface Props {
  // The booking reference (F3b's public id), e.g. FLY7K2.
  reference: string
  cart?: 'snacks' | 'duty-free' | 'empty' | 'none' | undefined
  f5?: 'pending' | 'failed' | 'confirmed' | 'none' | undefined
}

type BookingState = { kind: 'loading' } | { kind: 'error'; error: string } | { kind: 'ready'; booking: Booking }

type CatalogState =
  | { kind: 'idle' }
  | {
      kind: 'ready'
      flightId: string
      products: Product[]
      setting: CabinSetting
      cutoffAt: string
      // The last moment an order that needs a card can start (the cutoff less the minutes a payment needs).
      lastPaidOrderAt?: string
      minPaymentMinutes?: number
      clockOffsetMs?: number
      orderWindowOpen: boolean
      currency: string
    }
  | { kind: 'error'; flightId: string; error: string }

type Tab = 'meals' | 'snacks' | 'duty-free'

const DEFAULT_MEAL_PRODUCT_ID = 'prod-default'

function productsForTab(products: Product[], tab: Tab): Product[] {
  if (tab === 'meals') return products.filter((p) => p.category === 'meal')
  if (tab === 'snacks') return products.filter((p) => p.category === 'snack' || p.category === 'beverage')
  return products.filter((p) => p.category === 'duty_free')
}

function tabLabel(tab: Tab): string {
  if (tab === 'meals') return 'Meals'
  if (tab === 'snacks') return 'Snacks and drinks'
  return 'Duty-free'
}

function tabSubtitle(tab: Tab, setting: CabinSetting | null): string {
  const mealService = setting?.mealService
  if (tab === 'meals') {
    if (mealService === 'paid') {
      return 'Tap a meal for the selected passenger. Meals are charged in this cabin; tier members get a regular meal free. Premium meals are always charged. Passengers who order nothing can buy a meal on board.'
    }
    return 'Tap a meal for the selected passenger. The included meal is free, and so is a regular meal for tier members. Premium meals are always charged. Passengers who choose nothing get the default meal at no charge.'
  }
  if (tab === 'snacks') {
    if (!setting?.snacksEnabled) return 'Snacks and drinks are unavailable in this cabin.'
    return setting.snacksComplimentary ? 'Complimentary in this cabin.' : 'Available for purchase in this cabin.'
  }
  if (setting && !setting.dutyFreeEnabled) return 'Duty-free is unavailable in this cabin.'
  return 'Order ahead and collect on board. Alcohol is for adults only and ID is checked at collection.'
}

function cartFor(cart: NonNullable<Props['cart']>, somchaiId: string): Cart {
  if (cart === 'empty') return {}
  if (cart === 'snacks') {
    return {
      [somchaiId]: [
        {
          productId: 'prod-beef',
          productName: 'Braised beef, mash and greens',
          category: 'meal',
          quantity: 1,
          unitPrice: 0,
          priceBasis: 'included',
        },
        {
          productId: 'prod-nuts',
          productName: 'Mixed roasted nuts',
          category: 'snack',
          quantity: 2,
          unitPrice: 4,
          priceBasis: 'standard',
        },
        {
          productId: 'prod-coffee',
          productName: 'Cold brew coffee',
          category: 'beverage',
          quantity: 1,
          unitPrice: 5,
          priceBasis: 'standard',
        },
      ],
    }
  }
  return {
    [somchaiId]: [
      {
        productId: 'prod-beef',
        productName: 'Braised beef, mash and greens',
        category: 'meal',
        quantity: 1,
        unitPrice: 0,
        priceBasis: 'included',
      },
      {
        productId: 'prod-perfume',
        productName: 'Jasmine eau de parfum, 50 ml',
        category: 'duty_free',
        quantity: 1,
        unitPrice: 62,
        priceBasis: 'standard',
      },
    ],
  }
}

function tabFor(cart: NonNullable<Props['cart']>): Tab {
  if (cart === 'snacks') return 'snacks'
  if (cart === 'duty-free') return 'duty-free'
  return 'meals'
}

export function AddExtraServicesPage({ reference, cart: cartPreset, f5: f5Preset }: Props) {
  const { fetchWithAuth, isLoading: isAuthLoading } = useAppAuth()
  const navigate = useNavigate()

  const [bookingState, setBookingState] = useState<BookingState>({ kind: 'loading' })
  const [selectedFlightId, setSelectedFlightId] = useState<string | null>(null)
  const [selectedPassengerId, setSelectedPassengerId] = useState<string | null>(null)
  const [activeTab, setActiveTab] = useState<Tab>('meals')
  const [cart, setCart] = useState<Cart>({})
  const [catalogState, setCatalogState] = useState<CatalogState>({ kind: 'idle' })
  const [isPlacingOrder, setIsPlacingOrder] = useState(false)
  const [pendingOrderId, setPendingOrderId] = useState<string | null>(null)
  const [checkoutPaymentId, setCheckoutPaymentId] = useState<string | null>(null)
  const [isResolvingF5, setIsResolvingF5] = useState(false)
  const [paymentFailed, setPaymentFailed] = useState(false)
  const [orderConfirmed, setOrderConfirmed] = useState(false)
  const [confirmedOrderId, setConfirmedOrderId] = useState<string | null>(null)
  const [alert, setAlert] = useState<string | null>(null)
  const cartSeededRef = useRef(false)

  useEffect(() => {
    if (isAuthLoading) return
    let cancelled = false
    fetchBooking(reference, fetchWithAuth)
      .then((b) => {
        if (cancelled) return
        setBookingState({ kind: 'ready', booking: b })
        setSelectedFlightId((prev) => prev ?? b.flights[0]?.id ?? null)
        setSelectedPassengerId((prev) => prev ?? b.passengers[0]?.id ?? null)
      })
      .catch((e: unknown) => {
        if (cancelled) return
        setBookingState({
          kind: 'error',
          error: e instanceof Error ? e.message : 'Failed to load booking',
        })
      })
    return () => {
      cancelled = true
    }
  }, [reference, fetchWithAuth, isAuthLoading])

  const readyBooking = bookingState.kind === 'ready' ? bookingState.booking : null

  // The booking's existing orders, so a passenger who already has a meal on this flight is shown with it (one meal per
  // passenger per flight). Reloaded after each order is placed or paid.
  const [existingOrders, setExistingOrders] = useState<ProductOrder[]>([])
  useEffect(() => {
    if (!readyBooking) return
    let cancelled = false
    fetchProductOrdersForBooking(readyBooking, fetchWithAuth)
      .then((orders) => {
        if (!cancelled) setExistingOrders(orders)
      })
      .catch(() => {
        // Not fatal: the chips fall back to the cart, and the server still enforces one meal per passenger.
        if (!cancelled) setExistingOrders([])
      })
    return () => {
      cancelled = true
    }
  }, [readyBooking, fetchWithAuth, orderConfirmed, pendingOrderId])

  useEffect(() => {
    if (!selectedFlightId || !readyBooking) return
    const flight = readyBooking.flights.find((f) => f.id === selectedFlightId)
    if (!flight) return
    let request = 0
    const refreshCatalog = () => {
      const currentRequest = ++request
      fetchShop(readyBooking, flight.id, flight.cabinClass, fetchWithAuth)
        .then(({ products, setting, cutoffAt, lastPaidOrderAt, minPaymentMinutes, orderWindowOpen, currency, clockOffsetMs }) => {
          if (request !== currentRequest) return
          setCatalogState({
            kind: 'ready',
            flightId: flight.id,
            products,
            setting,
            cutoffAt,
            lastPaidOrderAt,
            minPaymentMinutes,
            orderWindowOpen,
            currency,
            clockOffsetMs,
          })
        })
        .catch((error: unknown) => {
          if (request !== currentRequest) return
          setCatalogState({
            kind: 'error',
            flightId: flight.id,
            error: error instanceof Error ? error.message : 'Failed to load catalog',
          })
        })
    }

    refreshCatalog()
    window.addEventListener('focus', refreshCatalog)
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshCatalog()
    }, 60_000)
    return () => {
      request++
      window.removeEventListener('focus', refreshCatalog)
      window.clearInterval(timer)
    }
  }, [selectedFlightId, readyBooking, fetchWithAuth])

  useEffect(() => {
    if (!import.meta.env.DEV) return
    if (!cartPreset || cartPreset === 'none') return
    if (!f5Preset || f5Preset === 'none') return
    if (cartSeededRef.current) return
    if (bookingState.kind !== 'ready') return
    if (catalogState.kind !== 'ready' || catalogState.flightId !== selectedFlightId) return
    if (!selectedPassengerId) return
    const somchai = bookingState.booking.passengers[0]
    if (!somchai) return
    const seeded: Cart = cartFor(cartPreset, somchai.id)
    const targetTab: Tab = tabFor(cartPreset)
    const targetPendingOrderId: string | null = f5Preset === 'pending' ? 'PO-DEV-WAITING' : null
    const targetPaymentFailed: boolean = f5Preset === 'failed'
    const targetOrderConfirmed: boolean = f5Preset === 'confirmed'
    const targetConfirmedOrderId: string | null = f5Preset === 'confirmed' ? 'PO-2052' : null
    const targetCart: Cart = f5Preset === 'confirmed' ? {} : seeded
    const targetPassengerId = somchai.id
    Promise.resolve().then(() => {
      if (cartSeededRef.current) return
      if (targetPassengerId !== selectedPassengerId) setSelectedPassengerId(targetPassengerId)
      setActiveTab(targetTab)
      setCart(targetCart)
      if (targetPendingOrderId !== null) setPendingOrderId(targetPendingOrderId)
      if (targetPaymentFailed) {
        setPaymentFailed(true)
      }
      if (targetOrderConfirmed) {
        setOrderConfirmed(true)
        setConfirmedOrderId(targetConfirmedOrderId)
      }
      cartSeededRef.current = true
    })
  }, [cartPreset, f5Preset, bookingState, catalogState, selectedFlightId, selectedPassengerId])

  const booking = bookingState.kind === 'ready' ? bookingState.booking : null
  const selectedFlight = booking?.flights.find((f) => f.id === selectedFlightId) ?? null
  // The backend decides whether ordering is open (it uses the F1 simulation clock and this cabin's own window), so
  // its answer wins once the catalog has loaded. The browser clock only closes the window live while the page is open.
  const shop = catalogState.kind === 'ready' && catalogState.flightId === selectedFlightId ? catalogState : null
  const cutoffAt =
    shop?.cutoffAt || (selectedFlight ? (selectedFlight.cutoffAt ?? defaultCutoffFor(selectedFlight.scheduledDeparture)) : null)
  // The server's answer is only refreshed now and then, so also close the window live against the server's clock.
  const [nowMs, setNowMs] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 5_000)
    return () => window.clearInterval(timer)
  }, [])
  const pastCutoff = Boolean(shop?.cutoffAt) && nowMs + (shop?.clockOffsetMs ?? 0) >= new Date(shop?.cutoffAt ?? 0).getTime()
  // Ordering can stay open on the server for the last few minutes, but a card payment would be refused: say it is closed.
  const pastLastPaidOrder =
    Boolean(shop?.lastPaidOrderAt) && nowMs + (shop?.clockOffsetMs ?? 0) >= new Date(shop?.lastPaidOrderAt ?? 0).getTime()
  const closingSoon = pastLastPaidOrder && !pastCutoff
  const isOpen = Boolean(shop?.setting.preorderEnabled && shop.orderWindowOpen && !pastCutoff && !pastLastPaidOrder)

  const catalog: { kind: 'loading' | 'error' | 'ready'; products: Product[]; setting: CabinSetting | null; error: string | null } =
    catalogState.kind === 'ready' && catalogState.flightId === selectedFlightId
      ? { kind: 'ready', products: catalogState.products, setting: catalogState.setting, error: null }
      : catalogState.kind === 'error' && catalogState.flightId === selectedFlightId
        ? { kind: 'error', products: [], setting: null, error: catalogState.error }
        : { kind: 'loading', products: [], setting: null, error: null }

  const products = catalog.kind === 'ready' ? productsForTab(catalog.products, activeTab) : []

  // Meals already ordered on this flight (active orders only), by passenger.
  const orderedMeals: Record<string, string> = {}
  const orderedMealIds: Record<string, string> = {}
  for (const order of existingOrders) {
    if (order.flightId !== selectedFlightId) continue
    if (order.status !== 'confirmed' && order.status !== 'pending_payment') continue
    for (const line of order.lines) {
      if (line.category === 'meal' && line.passengerId) {
        orderedMeals[line.passengerId] = line.productName
        orderedMealIds[line.passengerId] = line.productId
      }
    }
  }
  const selectedHasMeal = selectedPassengerId != null && orderedMeals[selectedPassengerId] != null

  const selectedMealProductId = (() => {
    if (!selectedPassengerId) return null
    // A meal already ordered shows as the ticked choice (the list is locked in that case).
    if (orderedMealIds[selectedPassengerId]) return orderedMealIds[selectedPassengerId]
    const mealLine = (cart[selectedPassengerId] ?? []).find((l) => l.category === 'meal')
    return mealLine ? mealLine.productId : DEFAULT_MEAL_PRODUCT_ID
  })()

  const quantities = useMemo(() => {
    const m = new Map<string, number>()
    if (!selectedPassengerId) return m
    const lines = cart[selectedPassengerId] ?? []
    for (const line of lines) {
      if (line.category === 'meal') continue
      m.set(line.productId, line.quantity)
    }
    return m
  }, [selectedPassengerId, cart])

  const canPlaceOrder = bookingState.kind === 'ready' && catalog.kind === 'ready' && isOpen

  function handleFlightSwitch(flightId: string) {
    setSelectedFlightId(flightId)
    setCart({})
    setCatalogState({ kind: 'idle' })
    setAlert(null)
  }

  function handlePassengerSelect(passengerId: string) {
    setSelectedPassengerId(passengerId)
    const mealLine = cart[passengerId]?.find((l) => l.category === 'meal')
    if (mealLine) {
      setActiveTab('meals')
    }
  }

  function handleSelectMeal(productId: string) {
    if (!selectedPassengerId || catalog.kind !== 'ready') return
    const product = catalog.products.find((p) => p.id === productId)
    if (!product || product.category !== 'meal') return
    const existing = cart[selectedPassengerId] ?? []
    if (product.isDefaultChoice) {
      const next = existing.filter((l) => l.category !== 'meal')
      setCart((prev) => ({ ...prev, [selectedPassengerId]: next }))
    } else {
      const others = existing.filter((l) => l.category !== 'meal')
      const newLine: CartLine = {
        productId: product.id,
        productName: product.name,
        category: product.category,
        quantity: 1,
        unitPrice: product.unitPrice,
        priceBasis: product.unitPrice === 0 ? 'included' : 'standard',
      }
      setCart((prev) => ({ ...prev, [selectedPassengerId]: [...others, newLine] }))
    }
    setAlert(null)
  }

  function handleAddOne(productId: string) {
    if (!selectedPassengerId || catalog.kind !== 'ready') return
    const product = catalog.products.find((p) => p.id === productId)
    if (!product || product.category === 'meal' || product.unavailableReason || !isOpen) return
    const existing = cart[selectedPassengerId] ?? []
    const found = existing.find((l) => l.productId === productId)
    if (found) {
      const next = existing.map((l) => (l.productId === productId ? { ...l, quantity: l.quantity + 1 } : l))
      setCart((prev) => ({ ...prev, [selectedPassengerId]: next }))
    } else {
      const newLine: CartLine = {
        productId: product.id,
        productName: product.name,
        category: product.category,
        quantity: 1,
        unitPrice: product.unitPrice,
        priceBasis: product.unitPrice === 0 ? 'included' : 'standard',
      }
      setCart((prev) => ({ ...prev, [selectedPassengerId]: [...existing, newLine] }))
    }
    setAlert(null)
  }

  function handleRemoveOne(productId: string) {
    if (!selectedPassengerId) return
    const existing = cart[selectedPassengerId] ?? []
    const found = existing.find((l) => l.productId === productId)
    if (!found) return
    if (found.quantity > 1) {
      const next = existing.map((l) => (l.productId === productId ? { ...l, quantity: l.quantity - 1 } : l))
      setCart((prev) => ({ ...prev, [selectedPassengerId]: next }))
    } else {
      const next = existing.filter((l) => l.productId !== productId)
      setCart((prev) => ({ ...prev, [selectedPassengerId]: next }))
    }
    setAlert(null)
  }

  async function handlePlaceOrder() {
    if (!booking || !selectedFlight) return
    const lines: PlaceOrderPayload['lines'] = []
    for (const passengerId of Object.keys(cart)) {
      for (const line of cart[passengerId] ?? []) {
        lines.push({
          productId: line.productId,
          category: line.category,
          passengerId,
          quantity: line.quantity,
          unitPrice: line.unitPrice,
          priceBasis: line.priceBasis,
        })
      }
    }
    if (lines.length === 0) {
      await navigate({ to: '/bookings/$reference', params: { reference } })
      return
    }

    setIsPlacingOrder(true)
    setAlert(null)
    try {
      const placed = await placeOrder(
        { bookingId: booking.id, flightId: selectedFlight.id, cabin: selectedFlight.cabinClass, lines },
        fetchWithAuth,
        booking,
      )
      if (placed.status === 'confirmed') {
        // Nothing to pay (a free order is confirmed by the server).
        await navigate({ to: '/bookings/$reference', params: { reference } })
        return
      }
      setPendingOrderId(placed.id)
      if (placed.paymentId) {
        setCheckoutPaymentId(placed.paymentId)
        await openOrderCheckout(placed.paymentId, fetchWithAuth)
      }
    } catch (e: unknown) {
      setAlert(e instanceof Error ? e.message : 'Failed to place order')
    } finally {
      setIsPlacingOrder(false)
    }
  }

  const resumablePayment = existingOrders.find(
    (order) => order.flightId === selectedFlightId && order.status === 'pending_payment' && order.paymentId,
  )
  const paymentToContinue = checkoutPaymentId ?? resumablePayment?.paymentId ?? null

  // An unpaid order from an earlier try holds stock and is what "Continue to payment" pays, so the cart is locked while
  // it exists. Cancelling it releases the stock and lets the cart be changed and placed as a new order.
  const [isCancellingPending, setIsCancellingPending] = useState(false)
  async function cancelPendingOrder() {
    if (!resumablePayment) return
    setIsCancellingPending(true)
    setAlert(null)
    try {
      const cancelled = await cancelProductOrder(resumablePayment.id, fetchWithAuth, readyBooking)
      setExistingOrders((orders) => orders.map((o) => (o.id === cancelled.id ? cancelled : o)))
      setCheckoutPaymentId(null)
    } catch (error) {
      setAlert(error instanceof Error ? error.message : 'Could not cancel the pending order')
    } finally {
      setIsCancellingPending(false)
    }
  }

  async function continuePayment() {
    if (!paymentToContinue) return
    setIsResolvingF5(true)
    setAlert(null)
    try {
      await openOrderCheckout(paymentToContinue, fetchWithAuth)
    } catch (error) {
      setAlert(error instanceof Error ? error.message : 'Could not open checkout')
    } finally {
      setIsResolvingF5(false)
    }
  }

  async function handleF5ReportsPaid() {
    if (!pendingOrderId) return
    setIsResolvingF5(true)
    setAlert(null)
    try {
      await reportPayment(pendingOrderId, 'paid')
      setPendingOrderId(null)
      setOrderConfirmed(true)
      setConfirmedOrderId(pendingOrderId)
      setCart({})
    } catch (e: unknown) {
      setAlert(e instanceof Error ? e.message : 'Failed to confirm order')
    } finally {
      setIsResolvingF5(false)
    }
  }

  async function handleF5ReportsFailed() {
    if (!pendingOrderId) return
    setIsResolvingF5(true)
    setAlert(null)
    try {
      await reportPayment(pendingOrderId, 'failed')
      setPendingOrderId(null)
      setPaymentFailed(true)
    } catch (e: unknown) {
      setAlert(e instanceof Error ? e.message : 'Failed to cancel order')
    } finally {
      setIsResolvingF5(false)
    }
  }

  function handleBackToOrder() {
    setPaymentFailed(false)
    setAlert(null)
  }

  function handleViewInBooking() {
    if (typeof window !== 'undefined') {
      const id = confirmedOrderId ?? 'PO-2052'
      try {
        window.sessionStorage.setItem('f12:order-confirmed', id)
      } catch {
        // sessionStorage may be unavailable (private mode, disabled).
        // Best-effort: navigate without the notice stash and let the
        // booking page fall through to its unpreseted (no-notice) state.
      }
      void navigate({ to: '/bookings/$reference', params: { reference } })
    }
  }

  function handleOrderMore() {
    setOrderConfirmed(false)
    setConfirmedOrderId(null)
    setAlert(null)
  }

  if (bookingState.kind === 'loading' || isAuthLoading) {
    return (
      <div className="mx-auto w-full max-w-[79rem] px-4 pt-8 pb-24 text-left text-foreground md:px-6 md:pt-12 xl:px-8">
        <p className="py-12 text-center text-muted-foreground">Loading…</p>
      </div>
    )
  }

  if (bookingState.kind === 'error') {
    return (
      <div className="mx-auto w-full max-w-[79rem] px-4 pt-8 pb-24 text-left text-foreground md:px-6 md:pt-12 xl:px-8">
        <Alert variant="destructive" role="alert">
          <AlertDescription className="col-start-2">{bookingState.error}</AlertDescription>
        </Alert>
      </div>
    )
  }

  if (!booking || !selectedFlight || !selectedPassengerId) {
    return (
      <div className="mx-auto w-full max-w-[79rem] px-4 pt-8 pb-24 text-left text-foreground md:px-6 md:pt-12 xl:px-8">
        <p className="py-12 text-center text-muted-foreground">No booking to show.</p>
      </div>
    )
  }

  const selectedPassenger = booking.passengers.find((p) => p.id === selectedPassengerId) ?? null

  return (
    <div className="mx-auto w-full max-w-[79rem] px-4 pt-8 pb-24 text-left text-foreground md:px-6 md:pt-12 xl:px-8 flex flex-col gap-6">
      <Button asChild variant="ghost" size="sm" className="-ml-2 self-start text-muted-foreground">
        <Link to="/bookings/$reference" params={{ reference: booking.reference }}>
          <ArrowLeft aria-hidden="true" />
          Back to booking {booking.reference}
        </Link>
      </Button>

      <FlightSwitcher flights={booking.flights} selectedId={selectedFlight.id} onSelect={handleFlightSwitch} />

      <CountdownBanner
        cutoffAt={cutoffAt}
        isOpen={isOpen}
        closingSoon={closingSoon}
        minPaymentMinutes={shop?.minPaymentMinutes}
        clockOffsetMs={shop?.clockOffsetMs}
        preorderEnabled={shop?.setting.preorderEnabled}
        windowHours={shop?.setting.orderWindowHours ?? null}
        timeZone={selectedFlight?.departureTimeZone}
      />

      {catalog.kind === 'ready' && catalog.setting ? <CabinInfoStrip setting={catalog.setting} /> : <Skeleton className="h-12 w-full" />}

      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <PassengerPicker
            passengers={booking.passengers}
            cart={cart}
            orderedMeals={orderedMeals}
            mealService={catalog.setting?.mealService ?? null}
            selectedId={selectedPassengerId}
            onSelect={handlePassengerSelect}
          />

          <CategoryTabs active={activeTab} onSelect={setActiveTab} />

          <Card className="gap-4 overflow-hidden pb-0">
            <CardHeader>
              <CardTitle>
                {tabLabel(activeTab)} for {selectedPassenger?.firstName ?? ''}
              </CardTitle>
              <CardDescription>{tabSubtitle(activeTab, catalog.setting)}</CardDescription>
            </CardHeader>

            {catalog.kind === 'loading' ? (
              <div className="space-y-2 px-6">
                <Skeleton className="h-14 w-full" />
                <Skeleton className="h-14 w-full" />
              </div>
            ) : catalog.kind === 'error' ? (
              <div className="px-6">
                <Alert variant="destructive" role="alert">
                  <AlertDescription className="col-start-2">{catalog.error}</AlertDescription>
                </Alert>
              </div>
            ) : products.length === 0 ? (
              <p className="px-6 pb-5 text-sm text-muted-foreground">No {tabLabel(activeTab).toLowerCase()} offered on this flight.</p>
            ) : (
              <>
                {activeTab === 'meals' && selectedHasMeal && selectedPassengerId ? (
                  <div className="px-6">
                    <Alert role="status">
                      <AlertDescription className="col-start-2">
                        {selectedPassenger?.firstName ?? 'This passenger'} already ordered {orderedMeals[selectedPassengerId]} for this
                        flight. Cancel that order to choose a different meal.
                      </AlertDescription>
                    </Alert>
                  </div>
                ) : null}
                <ProductList
                  products={products}
                  selectedMealProductId={selectedMealProductId}
                  quantities={quantities}
                  currency={shop?.currency ?? 'THB'}
                  onSelectMeal={handleSelectMeal}
                  onAddOne={handleAddOne}
                  onRemoveOne={handleRemoveOne}
                  disabled={
                    !isOpen ||
                    pendingOrderId !== null ||
                    resumablePayment != null ||
                    paymentFailed ||
                    orderConfirmed ||
                    (activeTab === 'meals' && selectedHasMeal)
                  }
                />
              </>
            )}
          </Card>
        </div>

        <div className="min-w-0 lg:sticky lg:top-16">
          <OrderSummary
            flightNumber={selectedFlight.flightNumber}
            flightOriginCode={selectedFlight.origin.code}
            flightDestinationCode={selectedFlight.destination.code}
            cart={cart}
            passengers={booking.passengers}
            currency={shop?.currency ?? 'THB'}
            canPlaceOrder={canPlaceOrder && !paymentFailed && !orderConfirmed}
            isPlacingOrder={isPlacingOrder}
            isResolvingF5={isResolvingF5}
            pendingOrderId={pendingOrderId ?? resumablePayment?.id ?? null}
            onContinuePayment={paymentToContinue ? continuePayment : undefined}
            onCancelPending={resumablePayment ? cancelPendingOrder : undefined}
            isCancellingPending={isCancellingPending}
            paymentFailed={paymentFailed}
            orderConfirmed={orderConfirmed}
            confirmedOrderId={confirmedOrderId}
            alert={alert}
            onPlaceOrder={() => void handlePlaceOrder()}
            onF5ReportsPaid={() => void handleF5ReportsPaid()}
            onF5ReportsFailed={() => void handleF5ReportsFailed()}
            onBackToOrder={handleBackToOrder}
            onViewInBooking={() => void handleViewInBooking()}
            onOrderMore={handleOrderMore}
          />
        </div>
      </div>
    </div>
  )
}
