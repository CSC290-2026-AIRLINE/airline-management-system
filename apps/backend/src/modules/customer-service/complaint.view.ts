import type { Prisma } from '@backend/db/generated/prisma/client'
import type { CaseStatus, ComplaintType } from './customer-service.constants'
import { shortDateTime } from './display-time'

const NAME = { select: { first_name: true, last_name: true } } as const
const FLIGHT = {
  include: {
    flight: {
      select: {
        flight_number: true,
        service_date: true,
        route: { select: { origin: true, destination: true } },
      },
    },
  },
} as const

/** A booking and the flights on it, to find the booking that holds a complaint's flight. */
const BOOKING_FLIGHTS = {
  select: { booking_reference: true, customer_id: true, status: true, booking_segment: { select: { flight_id: true } } },
} as const

/** What `caseBookingReference` reads, for a query that does not load the whole case. */
export const CASE_BOOKING_SELECT = {
  booking_passenger: { select: { booking: { select: { booking_reference: true, customer_id: true } } } },
  customer: { select: { booking: BOOKING_FLIGHTS } },
  passenger: { select: { booking_passenger: { select: { booking: BOOKING_FLIGHTS } } } },
  flight_complaint: { select: { flight_id: true } },
  food_complaint: { select: { flight_id: true } },
} satisfies Prisma.complaint_caseSelect

/**
 * The booking a case is about: the one saved on it (Feature 10), else the booking the complainant made or travels on that
 * holds the complaint's flight, a confirmed one first. An employee complaint has none. The page shows it, and a
 * compensation payout goes to it, so both read it here.
 */
export function caseBookingReference(row: CaseBookingRow): string | null {
  return caseBooking(row)?.booking_reference ?? null
}

/** The case's booking belongs to another account, so a card refund would pay that person and not the complainant. */
function bookedByOther(row: CaseBookingRow & { customer_id: string | null }): boolean {
  const booking = caseBooking(row)
  return Boolean(row.customer_id && booking && booking.customer_id !== row.customer_id)
}

type CaseBookingRow = Prisma.complaint_caseGetPayload<{ select: typeof CASE_BOOKING_SELECT }>

function caseBooking(row: CaseBookingRow): { booking_reference: string; customer_id: string } | null {
  if (row.booking_passenger?.booking) return row.booking_passenger.booking
  const flightId = (row.flight_complaint ?? row.food_complaint)?.flight_id
  if (!flightId) return null
  const own = [...(row.customer?.booking ?? []), ...(row.passenger?.booking_passenger ?? []).map((bp) => bp.booking)]
  const onFlight = own.filter((b) => b.booking_segment.some((s) => s.flight_id === flightId))
  return onFlight.find((b) => b.status === 'confirmed') ?? onFlight[0] ?? null
}

/** Everything a list row needs, loaded in one query. */
export const CASE_INCLUDE = {
  // The complainant's name, and the bookings they travel on.
  passenger: { select: { first_name: true, last_name: true, booking_passenger: { select: { booking: BOOKING_FLIGHTS } } } },
  staff: NAME,
  booking_passenger: {
    include: {
      booking: { select: { booking_reference: true, customer_id: true } },
    },
  },
  // The bookings the customer made.
  customer: { include: { booking: BOOKING_FLIGHTS } },
  employee_complaint: { include: { staff: NAME } },
  flight_complaint: FLIGHT,
  food_complaint: {
    ...FLIGHT,
    include: {
      ...FLIGHT.include,
      product: { select: { name: true } },
    },
  },
  case_compensation: {
    orderBy: { decided_at: 'desc' },
  },
  // The case this one is a duplicate of.
  complaint_case: { select: { case_number: true } },
  case_event: {
    orderBy: { occurred_at: 'asc' },
    include: { staff: NAME },
  },
} satisfies Prisma.complaint_caseInclude

/** A row plus its history, oldest event first. */
export const CASE_DETAIL_INCLUDE = CASE_INCLUDE

type CaseRow = Prisma.complaint_caseGetPayload<{ include: typeof CASE_INCLUDE }>

export interface CaseEventView {
  id: string
  type: string
  actor: 'staff' | 'complainant' | 'system'
  /** The staff member's name. Null for the complainant and the system, and in the customer's view. */
  actorName: string | null
  fromValue: string | null
  toValue: string | null
  note: string | null
  isInternal: boolean
  occurredAt: string
  timeLabel?: string
  actorLabel?: string
  title?: string
}

export interface CompensationDecisionView {
  type: string
  amount: string
  reason: string
  sentAt: string
  /** pending (sent for payment), paid or failed. */
  status: 'pending' | 'paid' | 'failed'
  /** Why the payment failed, for staff. */
  failureReason: string | null
}

export interface ComplaintView {
  id: string
  caseNumber: string
  type: ComplaintType
  status: CaseStatus
  passengerName: string
  contactEmail: string | null
  ownerName: string | null
  ownerStaffId?: string | null
  /** Employee complaints. */
  location: string | null
  staffName: string | null
  /** The staff record linked to an employee complaint. Staff only. */
  linkedStaffId?: string | null
  linkedStaffName?: string | null
  /** Flight and food complaints. */
  flightNumber: string | null
  serviceDate: string | null
  issue: string | null
  description: string
  openedAt: string
  resolvedAt: string | null
  closedAt: string | null
  updatedAt: string
  /** Figma Staff & Customer display metadata */
  summary?: string
  fromSource?: 'Customer' | 'Feature 10'
  age?: string
  unread?: boolean
  bookingRef?: string | null
  /** Another account made that booking: a cash refund pays them, and the page warns about it. */
  bookedByOther?: boolean
  flightRoute?: string
  mealDetail?: string | null
  openedLabel?: string
  compensation?: CompensationDecisionView | null
  /** The case this one is a duplicate of. Staff only. */
  duplicateOfCaseNumber?: string | null
  events?: CaseEventView[]
}

const fullName = (n: { first_name: string; last_name: string } | null) => (n ? `${n.first_name} ${n.last_name}`.trim() : null)
const iso = (d: Date | null) => (d ? d.toISOString() : null)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** A flight's service date, a calendar date stored at UTC midnight, so read in UTC. */
function formatDayMonth(d: Date): string {
  const dow = DAYS[d.getUTCDay()]
  const day = d.getUTCDate()
  const mon = MONTHS[d.getUTCMonth()]
  return `${dow} ${day} ${mon}`
}

/** How long the case has been open, measured against the simulation clock's `now`. */
function computeAgeLabel(openedAt: Date, now: Date): string {
  const diffMin = Math.max(1, Math.floor((now.getTime() - openedAt.getTime()) / 60_000))
  if (diffMin < 60) return `${diffMin} min`
  const diffHours = Math.floor(diffMin / 60)
  if (diffHours < 24) return `${diffHours} h`
  const diffDays = Math.floor(diffHours / 24)
  return `${diffDays} d`
}

function deriveSummary(row: CaseRow): string {
  const desc = row.employee_complaint?.description ?? row.flight_complaint?.details ?? row.food_complaint?.details ?? ''
  if (desc.length <= 44) return desc
  const firstSentence = desc.split(/[.!?]/)[0]?.trim() ?? desc
  if (firstSentence.length <= 44) return firstSentence
  return `${firstSentence.slice(0, 41)}...`
}

/** `voucher: 1000` and a reason -> `Compensation offered: travel voucher of 1,000 THB. <reason>`. */
function compensationTitle(toValue: string | null, reason: string | null): string {
  const [type, amount] = (toValue ?? '').split(':').map((s) => s.trim())
  const what = type === 'refund' ? 'cash refund' : 'travel voucher'
  const value = Number(amount)
  const offer = Number.isFinite(value) && value > 0 ? `${what} of ${value.toLocaleString('en-US')} THB` : what
  return `Compensation offered: ${offer}.${reason ? ` ${reason}` : ''}`
}

function mapEventView(e: CaseRow['case_event'][number], audience: 'staff' | 'customer', contactEmail: string | null): CaseEventView {
  const staffFullName = fullName(e.staff)
  const timeLabel = shortDateTime(e.occurred_at)
  let actorLabel = e.actor_type === 'staff' ? (staffFullName ?? 'Staff') : e.actor_type === 'complainant' ? 'Customer' : 'System'
  let title = e.note || e.event_type

  if (e.event_type === 'created') {
    actorLabel = 'System'
    title = `Created by customer (${contactEmail ?? 'account'})`
  } else if (e.event_type === 'routed_to_supervisor') {
    actorLabel = 'System'
    title = 'Routed to Customer Service supervisor'
  } else if (e.event_type === 'assigned') {
    actorLabel = staffFullName ?? 'Supervisor'
    // The note names the new owner ("Assigned to <name>"); to_value is only the status, so it is not used here.
    title = audience === 'staff' ? (e.note ?? 'Assigned') : 'Assigned to a Customer Service agent'
  } else if (e.event_type === 'status_changed') {
    actorLabel = staffFullName ?? 'Staff'
    title = e.to_value === 'resolved' ? `Resolved (${e.note || 'Not a duplicate'})` : `Status changed to ${e.to_value}`
  } else if (e.event_type === 'marked_duplicate') {
    actorLabel = staffFullName ?? 'Staff'
    title = e.note ?? 'Marked as a duplicate'
  } else if (e.event_type === 'note_added') {
    actorLabel = `${staffFullName ?? 'Staff'} · Internal note`
    title = e.note ?? 'Internal note added'
  } else if (e.event_type === 'compensation_decided') {
    actorLabel = `${staffFullName ?? 'Staff'} · Compensation sent for payment`
    title = compensationTitle(e.to_value, e.note)
  } else if (e.event_type === 'closed') {
    actorLabel = staffFullName ?? 'Staff'
    title = 'Closed case'
  } else if (e.event_type === 'reopened') {
    // Only the complainant reopens a case today, but keep a staff name if one ever does.
    actorLabel = e.actor_type === 'complainant' ? 'Customer' : (staffFullName ?? 'Staff')
    title = 'Reopened case'
  }

  return {
    id: e.id,
    type: e.event_type,
    actor: e.actor_type as CaseEventView['actor'],
    actorName: audience === 'staff' ? staffFullName : null,
    fromValue: e.from_value,
    toValue: e.to_value,
    // The assignment note names the staff member, which the customer does not see.
    note: audience === 'customer' && e.event_type === 'assigned' ? null : e.note,
    isInternal: e.is_internal,
    occurredAt: e.occurred_at.toISOString(),
    timeLabel,
    actorLabel: audience === 'staff' ? actorLabel : 'Flython Customer Service',
    title,
  }
}

/** `now` is the simulation clock's time, used for the age label. */
export function toComplaintView(row: CaseRow, now: Date): ComplaintView {
  const details = row.flight_complaint ?? row.food_complaint
  // Complaints are account-only: a case comes from a signed-in customer or from Feature 10 (lost bag).
  const fromSource: ComplaintView['fromSource'] = row.source === 'feature_10' ? 'Feature 10' : 'Customer'

  const bookingRef = caseBookingReference(row)

  // An employee complaint has no flight: its location and the staff member named are in `location` and `staffName`.
  const flightRoute = details?.flight
    ? `${details.flight.flight_number} · ${details.flight.route.origin} → ${details.flight.route.destination} · ${formatDayMonth(details.flight.service_date)}`
    : undefined

  const mealDetail = row.type === 'food' ? (row.food_complaint?.product?.name ?? null) : null

  const openedLabel =
    fromSource === 'Feature 10'
      ? `Opened ${shortDateTime(row.opened_at)} from a lost bag report`
      : `Opened ${shortDateTime(row.opened_at)} by the customer`

  const latestComp = row.case_compensation?.[0]
  const compensation: CompensationDecisionView | null = latestComp
    ? {
        type: latestComp.type === 'voucher' ? 'Travel voucher' : 'Cash refund',
        amount: `${Number(latestComp.amount).toLocaleString('en-US')} THB`,
        reason: latestComp.reason,
        sentAt: latestComp.decided_at.toISOString(),
        status: latestComp.status as CompensationDecisionView['status'],
        failureReason: latestComp.failure_reason,
      }
    : null

  const events = (row.case_event ?? []).map((e) => mapEventView(e, 'staff', row.contact_email))

  return {
    id: row.id,
    caseNumber: row.case_number,
    type: row.type as ComplaintType,
    status: row.status as CaseStatus,
    passengerName: fullName(row.passenger) ?? '',
    contactEmail: row.contact_email,
    ownerName: fullName(row.staff),
    ownerStaffId: row.owner_staff_id,
    location: row.employee_complaint?.location ?? null,
    staffName: row.employee_complaint?.staff_name ?? null,
    linkedStaffId: row.employee_complaint?.linked_staff_id ?? null,
    linkedStaffName: fullName(row.employee_complaint?.staff ?? null),
    flightNumber: details?.flight.flight_number ?? null,
    serviceDate: details ? details.flight.service_date.toISOString().slice(0, 10) : null,
    issue: details?.issue ?? null,
    description: row.employee_complaint?.description ?? details?.details ?? '',
    openedAt: row.opened_at.toISOString(),
    resolvedAt: iso(row.resolved_at),
    closedAt: iso(row.closed_at),
    updatedAt: row.updated_at.toISOString(),
    summary: deriveSummary(row),
    fromSource,
    age: computeAgeLabel(row.opened_at, now),
    unread: row.status === 'with_supervisor',
    bookingRef,
    bookedByOther: bookedByOther(row),
    flightRoute,
    mealDetail,
    openedLabel,
    compensation,
    duplicateOfCaseNumber: row.complaint_case?.case_number ?? null,
    events,
  }
}

/**
 * The full case. The customer's view drops internal events (staff notes are always internal) and staff names, as the
 * migration says the complainant only sees the events that are not internal.
 */
export function toComplaintDetail(row: CaseRow, audience: 'staff' | 'customer', now: Date): ComplaintView {
  const events = row.case_event
    .filter((e) => audience === 'staff' || !e.is_internal)
    .map((e) => mapEventView(e, audience, row.contact_email))
  const view = toComplaintView(row, now)
  return audience === 'staff' ? { ...view, events } : { ...withoutStaff(view), events }
}

/** The customer's copy of a case: no staff name or staff id, and no internal payment failure reason. */
function withoutStaff(view: ComplaintView): ComplaintView {
  const compensation = view.compensation ? { ...view.compensation, failureReason: null } : view.compensation
  const hidden = { ownerStaffId: undefined, linkedStaffId: undefined, linkedStaffName: undefined, duplicateOfCaseNumber: undefined }
  return { ...view, ...hidden, ownerName: null, compensation }
}
