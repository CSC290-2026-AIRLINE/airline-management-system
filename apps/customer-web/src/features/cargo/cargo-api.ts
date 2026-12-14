import { useAppAuth } from '@customer-web/auth/AuthProvider'

export class CargoApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'CargoApiError'
    this.status = status
    this.code = code
  }
}

async function readError(res: Response): Promise<CargoApiError> {
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // Not JSON
  }
  const obj = body as Record<string, unknown> | null
  const err = (obj?.error as { code?: string; message?: string } | undefined) ?? undefined
  if (err?.code) return new CargoApiError(res.status, err.code, err.message ?? res.statusText)
  const message = obj?.message
  if (Array.isArray(message)) return new CargoApiError(res.status, `HTTP_${res.status}`, message.join(', '))
  if (typeof message === 'string') return new CargoApiError(res.status, `HTTP_${res.status}`, message)
  return new CargoApiError(res.status, `HTTP_${res.status}`, res.statusText || 'Request failed')
}

/* ── Types ──────────────────────────────────────────────────────────── */

export interface CargoRoute {
  id: string
  origin: string
  originName: string
  destination: string
  destinationName: string
  distanceKm: number
}

export interface CommodityType {
  id: string
  code: string
  name: string
  handlingClass: string
  minWeightKg: number
  maxWeightKg: number
  maxPieceWeightKg: number
}

export interface QuoteResult {
  flightNumber: string
  flightId: string
  depAt: string
  arrAt: string
  origin: string
  originName: string
  destination: string
  destinationName: string
  distanceKm: number
  aircraft: string
  availableKg: number
  actualWeightKg: number
  volumetricKg: number
  chargeableKg: number
  commodityName: string
  bandLabel: string
  ratePerKg: number
  minCharge: number
  charge: number
  currency: string
  volumetricKgPerM3: number
}

export interface ShipDateInfo {
  date: string
  hasOpenFlight: boolean
  maxAvailableKg: number
  fits: boolean
}

export interface ShipDatesResult {
  dates: ShipDateInfo[]
  holdMinutes: number
}

export interface RouteFlight {
  id: string
  flightNumber: string
  depAt: string
  arrAt: string
  origin: string
  originName: string
  destination: string
  destinationName: string
  aircraft: string
  availableKg: number
}

export interface CargoSettings {
  holdMinutes: number
  requestWindowDays: number
  volumetricKgPerM3: number
  claimWindowDays: number
}

export interface CreateBookingResult {
  id: string
  bookingRef: string
  flightId: string
  amountDue: number
  currency: string
  holdExpiresAt: string
}

export interface MyBooking {
  id: string
  bookingRef: string
  awbNumber: string | null
  origin: string
  destination: string
  flightNumber: string
  shipDate: string
  commodityTypeName: string
  pieces: number
  goodsDescription: string
  declaredWeightKg: number
  charge: number
  currency: string
  status: string
  bookedAt: string
  holdExpiresAt: string
  refundAmount: number | null
}

export interface MyBookingListResult {
  data: MyBooking[]
  page: number
  pageSize: number
  total: number
  totalPages: number
}

export interface TimelineEvent {
  id: string
  occurredAt: string
  eventType: string
  statusBefore: string | null
  statusAfter: string
  actorType: string
  flightId: string
  airportCode: string | null
  note: string | null
  measuredWeightKg?: number | null
  measuredVolumeM3?: number | null
}

export interface ClaimDecision {
  decision: string
  approvedAmount: number | null
  note: string
  decidedAt: string
}

export interface BookingClaim {
  id: string
  claimRef: string
  claimType: string
  piecesAffected: number
  description: string
  claimedAmount: number
  currency: string
  filedAt: string
  decision: ClaimDecision | null
}

export interface BookingDetail {
  id: string
  bookingRef: string
  awbNumber: string | null
  status: string
  holdExpiresAt: string
  goods: {
    pieces: number
    declaredWeightKg: number
    declaredVolumeM3: number
    goodsDescription: string
    commodityTypeName: string
    handlingClass: string
    unNumber: string | null
  }
  quote: {
    distanceKm: number
    /** maxKm is exclusive, and null when the band has no upper limit. */
    distanceBand: { minKm: number; maxKm: number | null }
    chargeableKg: number
    ratePerKg: number
    minCharge: number
    charge: number
    currency: string
    /** What a voucher paid of the charge. It comes back as a new voucher on a cancel, the rest goes to the card. */
    voucherAmount: number
  }
  flight: {
    id: string
    flightNumber: string
    serviceDate: string
    scheduledDepAt: string
    scheduledArrAt: string
    depAt: string
    arrAt: string
    status: string
    origin: string
    originName: string
    destination: string
    destinationName: string
  }
  shipper: { name: string; phone: string | null }
  consignee: { name: string; address: string; phone: string | null }
  timeline: TimelineEvent[]
  claim: BookingClaim | null
}

export interface ClaimListItem {
  id: string
  bookingId: string
  claimRef: string
  bookingRef: string
  awbNumber: string | null
  claimType: string
  piecesAffected: number
  claimedAmount: number
  currency: string
  filedAt: string
  decision: { decision: string; approvedAmount: number | null; decidedAt: string } | null
}

export interface ClaimListResult {
  data: ClaimListItem[]
  page: number
  pageSize: number
  total: number
  totalPages: number
}

export interface ClaimableBooking {
  id: string
  bookingRef: string
  awbNumber: string | null
  goodsDescription: string
  declaredWeightKg: number
  flightNumber: string
  origin: string
  destination: string
  deliveredAt: string
  claimDeadline: string
  daysLeft: number
}

export interface ClaimableResult {
  claimWindowDays: number
  data: ClaimableBooking[]
}

export interface CargoCheckoutResult {
  payment_id: string
  /** `captured` or `authorised` when paid on the spot; `created` when the customer goes to `checkout_url`. */
  status: string
  checkout_url: string | null
}

export interface TrackResult {
  bookingId: string
  bookingRef: string
  awbNumber: string | null
  status: string
  timeline: { occurredAt: string; eventType: string; statusAfter: string; airportCode: string | null; note: string | null }[]
}

export interface NoticeItem {
  id: string
  bookingId: string
  bookingRef: string
  title: string
  message: string
  notifiedAt: string
  readAt: string | null
}

export interface NoticeListResult {
  data: NoticeItem[]
  page: number
  pageSize: number
  total: number
  totalPages: number
  unreadCount: number
}

/* ── Hook ───────────────────────────────────────────────────────────── */

export function useCustomerCargoApi() {
  const { fetchWithAuth } = useAppAuth()

  async function send<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetchWithAuth(path, {
      ...init,
      headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    })
    if (!res.ok) throw await readError(res)
    return (await res.json()) as T
  }

  return {
    listRoutes: () => send<CargoRoute[]>('/api/cargo/routes'),
    listCommodityTypes: () => send<CommodityType[]>('/api/cargo/commodity-types'),
    getSettings: () => send<CargoSettings>('/api/cargo/settings'),

    getShipDates: (routeId: string, weightKg?: number) => {
      const qs = new URLSearchParams()
      if (weightKg != null) qs.set('weight_kg', String(weightKg))
      const query = qs.toString()
      return send<ShipDatesResult>(`/api/cargo/routes/${routeId}/ship-dates${query ? `?${query}` : ''}`)
    },

    getRouteFlights: (routeId: string, date: string) => send<RouteFlight[]>(`/api/cargo/routes/${routeId}/flights?date=${date}`),

    getQuote: (body: {
      route_id: string
      ship_date: string
      commodity_type_id: string
      pieces: number
      weight_kg: number
      volume_m3: number
      description: string
      un_number?: string
    }) => send<QuoteResult>('/api/cargo/quotes', { method: 'POST', body: JSON.stringify(body) }),

    createBooking: (body: {
      route_id: string
      ship_date: string
      commodity_type_id: string
      pieces: number
      weight_kg: number
      volume_m3: number
      description: string
      un_number?: string
      shipper_company: string
      shipper_phone?: string
      consignee_name: string
      consignee_address: string
      consignee_phone?: string
    }) => send<CreateBookingResult>('/api/cargo/bookings', { method: 'POST', body: JSON.stringify(body) }),

    listMyBookings: (params: { status?: string; page?: number; pageSize?: number }) => {
      const qs = new URLSearchParams()
      if (params.status && params.status !== 'all') qs.set('status', params.status)
      if (params.page) qs.set('page', String(params.page))
      if (params.pageSize) qs.set('page_size', String(params.pageSize))
      const query = qs.toString()
      return send<MyBookingListResult>(`/api/cargo/bookings${query ? `?${query}` : ''}`)
    },

    getBookingDetail: (id: string) => send<BookingDetail>(`/api/cargo/bookings/${id}`),
    cancelBooking: (id: string) => send<{ status: string; refundId?: string }>(`/api/cargo/bookings/${id}`, { method: 'DELETE' }),
    /** Feature 5's checkout for a held cargo booking, with an optional compensation voucher. The key makes a second click the same payment. */
    checkout: (cargoBookingId: string, idempotencyKey: string, voucherCode?: string) =>
      send<CargoCheckoutResult>('/api/checkout', {
        method: 'POST',
        headers: { 'Idempotency-Key': idempotencyKey },
        body: JSON.stringify({ cargo_booking_id: cargoBookingId, ...(voucherCode ? { voucher_code: voucherCode } : {}) }),
      }),

    fileClaim: (bookingId: string, body: { claim_type: string; pieces_affected: number; description: string; claimed_amount: number }) =>
      send<{ id: string; claimRef: string }>(`/api/cargo/bookings/${bookingId}/claims`, { method: 'POST', body: JSON.stringify(body) }),

    listMyClaims: (params: { page?: number; pageSize?: number }) => {
      const qs = new URLSearchParams()
      if (params.page) qs.set('page', String(params.page))
      if (params.pageSize) qs.set('page_size', String(params.pageSize))
      const query = qs.toString()
      return send<ClaimListResult>(`/api/cargo/claims${query ? `?${query}` : ''}`)
    },

    listMyNotices: (params: { unread?: boolean; page?: number; pageSize?: number }) => {
      const qs = new URLSearchParams()
      if (params.unread !== undefined) qs.set('unread', String(params.unread))
      if (params.page) qs.set('page', String(params.page))
      if (params.pageSize) qs.set('page_size', String(params.pageSize))
      const query = qs.toString()
      return send<NoticeListResult>(`/api/cargo/notices${query ? `?${query}` : ''}`)
    },
    markNoticeRead: (id: string) => send<{ id: string; readAt: string }>(`/api/cargo/notices/${id}`, { method: 'PUT' }),
    markAllNoticesRead: () => send<{ marked: number }>('/api/cargo/notices/read-all', { method: 'POST' }),

    listClaimable: () => send<ClaimableResult>('/api/cargo/claims/claimable'),

    trackBooking: (params: { ref?: string; awb?: string }) => {
      const qs = new URLSearchParams()
      if (params.ref) qs.set('ref', params.ref)
      if (params.awb) qs.set('awb', params.awb)
      return send<TrackResult>(`/api/cargo/track?${qs.toString()}`)
    },
  }
}
