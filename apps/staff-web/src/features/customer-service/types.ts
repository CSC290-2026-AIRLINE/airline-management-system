// Mirrors ComplaintView in apps/backend/src/modules/customer-service/complaint.view.ts.

export type ComplaintType = 'employee' | 'flight' | 'food'

/** with_supervisor (no owner) → assigned → resolved → closed. A reopened case goes back to with_supervisor. */
export type CaseStatus = 'with_supervisor' | 'assigned' | 'resolved' | 'closed'

export interface CaseEvent {
  id: string
  type: string
  actor: 'staff' | 'complainant' | 'system'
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

export interface CompensationDecision {
  type: string
  amount: number | string
  reason: string
  sentAt: string
  /** pending = sent for payment. */
  status: 'pending' | 'paid' | 'failed'
  failureReason: string | null
}

export interface Complaint {
  id: string
  caseNumber: string
  type: ComplaintType
  status: CaseStatus
  passengerName: string
  contactEmail: string | null
  ownerName: string | null
  ownerStaffId?: string | null
  location: string | null
  staffName: string | null
  /** The staff record linked to an employee complaint. */
  linkedStaffId?: string | null
  linkedStaffName?: string | null
  flightNumber: string | null
  serviceDate: string | null
  issue: string | null
  description: string
  openedAt: string
  resolvedAt: string | null
  closedAt: string | null
  updatedAt: string
  /** Figma display fields */
  summary?: string
  fromSource?: 'Customer' | 'Feature 10'
  age?: string
  unread?: boolean
  bookingRef?: string | null
  /** Another account made that booking, so a card refund pays them: warn before sending one. */
  bookedByOther?: boolean
  flightRoute?: string
  mealDetail?: string | null
  openedLabel?: string
  compensation?: CompensationDecision | null
  /** The case this one is a duplicate of. */
  duplicateOfCaseNumber?: string | null
  /** Only on the single-case response. */
  events?: CaseEvent[]
}

export const STATUS_LABEL: Record<CaseStatus, string> = {
  with_supervisor: 'With supervisor',
  assigned: 'Assigned',
  resolved: 'Resolved',
  closed: 'Closed',
}

export const TYPE_LABEL: Record<ComplaintType, string> = { employee: 'Employee', flight: 'Flight', food: 'Food' }

/** API codes such as `call_centre` or `wrong_meal`, as words. */
export function humanize(code: string): string {
  const words = code.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** One page of `GET /staff/complaints`. */
export interface ComplaintPage {
  rows: Complaint[]
  /** Cases matching the filters, over every page. */
  total: number
  page: number
  pageSize: number
}

/** Queue filters, applied by the backend. */
export interface ComplaintFilters {
  search?: string
  type?: ComplaintType
  status?: 'open' | 'resolved' | 'closed' | 'all'
  /** A staff id, or `unassigned`. */
  owner?: string
  page?: number
}

/** `GET /staff/complaints/counts`: cases per status over every case. */
export interface StaffComplaintCounts {
  withSupervisor: number
  assigned: number
  resolved: number
  closed: number
}

export interface StaffChartsResponse {
  /** The month the numbers cover (`2026-11`), or null for all time. */
  month: string | null
  /** The months with complaints, newest first. */
  months: string[]
  totalComplaints: number
  openNow: number
  withSupervisorCount: number
  assignedCount: number
  resolvedCount: number
  closedCount: number
  avgDaysToClose: string
  compensationTotalThb: number
  compensationDecisions: number
  compensationFailed: number
  byType: {
    employee: number
    flight: number
    food: number
  }
  topFlights: {
    flight: string
    date: string
    route: string
    type: 'Employee' | 'Flight' | 'Food'
    cases: number
  }[]
  weeklyData: {
    week: string
    count: number
    latest: boolean
  }[]
}

export interface DeliveryLogRowView {
  id: string
  eventId: string
  time: string
  dateLabel: string
  occurredAt: string
  event: string
  typeCode: string
  feature: string
  recipient: string
  channel: 'Email' | 'SMS' | 'Push'
  status: 'Sent' | 'Sent on retry' | 'Failed' | 'Queued'
  linkedTo: string
  linkedIsCase: boolean
  tries: number
  subject: string | null
  body: string | null
  error: string | null
}

export interface StaffDeliveryLogResponse {
  kpis: {
    eventsReceived: number
    messagesSent: number
    failedRetrying: number
  }
  /** Every notification type, for the event filter. */
  eventTypes: { code: string; name: string }[]
  /** Messages matching the filters, over every page. */
  total: number
  page: number
  pageSize: number
  rows: DeliveryLogRowView[]
}

/** Delivery log filters, applied by the backend. */
export interface DeliveryLogFilters {
  search?: string
  status?: 'sent' | 'failed' | 'queued'
  channel?: 'email' | 'sms' | 'push'
  /** A notification type code. */
  type?: string
  page?: number
}

export interface StaffTemplateItemView {
  code: string
  name: string
  feature: string
  group: 'ALWAYS SENT' | 'OPTIONAL'
  /** The {{names}} templates of this type may use; the sender fills the same names. */
  placeholders: string[]
  emailState: '✓' | '–' | '!' | ' '
  smsState: '✓' | '–' | '!' | ' '
  pushState: '✓' | '–' | '!' | ' '
  emailTitle?: string
  emailBody?: string
  smsBody?: string
  pushTitle?: string
  pushBody?: string
}

export interface UpdateTemplatePayload {
  channel: 'email' | 'sms' | 'push'
  isActive?: boolean
  subjectTemplate?: string | null
  bodyTemplate?: string
}
