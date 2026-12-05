// Parts of the Feature 2 screens that wait for another feature, or for an API that does not exist yet. Their UI stays in the pages but is
// hidden while the flag is false, and nothing here is demo data: lists are empty. When a part's endpoint exists: set its flag to true, use the
// real call in the page, and drop the page's <NotConnected>.
export const CONNECTED: Record<
  | 'simClock'
  | 'aircraft'
  | 'gates'
  | 'availability'
  | 'approvals'
  | 'approvalMode'
  | 'approvalQueue'
  | 'approvalPolicy'
  | 'costEstimate'
  | 'impact'
  | 'partnerRoutes'
  | 'aircraftRequests',
  boolean
> = {
  simClock: false, // F1 simulation clock
  aircraft: true, // GET /aircraft (read from Feature 9's tables until F9 has an API): change and assign aircraft
  gates: true, // Generate flights: the Check gates button and the result column (POST /flights/check)
  availability: true, // flight detail: check another time and reschedule (GET /flights/:id/availability, POST /approvals, POST /flights/:id/reschedule)
  approvals: true, // Generate flights: Request approval and Confirm (POST /approvals, POST /flights/confirm)
  approvalMode: true, // the approval mode card in Settings (GET/PUT /settings carries approval_mode and approval_response_delay_minutes)
  approvalQueue: true, // Approvals and Approver console: GET /approvals, POST /approvals/:id/respond and /revise
  approvalPolicy: true, // GET/PUT /airports/:iata/approval-policy
  costEstimate: true, // flight detail: GET /flights/:id/cost-estimate (operating cost and fees; revenue from F4 and F3b is listed as pending)
  impact: false, // GET /flights/:id/impact (bookings, crew, bags, cargo)
  partnerRoutes: true, // GET /partner-airlines with the routes each partner flies: Routes column, cancel and rebook with a partner
  aircraftRequests: false, // /aircraft-requests answers 502 until the aircraft_request table exists
}

// F1: the current simulation time, or null while there is no clock.
export const simClockNow = (): string | null => null
