import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { useAppAuth } from '@staff-web/auth/AuthProvider'
import { SegmentedControl } from '../components/SegmentedControl'
import { Callout } from '../components/Callout'
import { DateField } from '../components/DateField'
import { FormField } from '../components/FormField'
import { TIME_RE, TimeField } from '../components/TimeField'
import { PageHeader } from '../components/PageHeader'
import { SelectField } from '../components/SelectField'
import { StaffShell } from '../components/StaffShell'
import { StatusPill } from '../components/StatusPill'
import { Toast } from '../components/Toast'
import { Card } from '../components/Card'
import { TableWrap } from '../components/TableWrap'
import { STATUS_LABEL } from '../approval-labels'
import { availabilityChecks } from '../availability'
import { CONNECTED } from '../connected'
import { flightActions } from '../flight-actions'
import { aircraftGateReasons } from '../aircraft-requests'
import { RequestAircraft } from '../components/RequestAircraft'
import { useRequestLookup } from '../hooks/useRequestLookup'
import { usePartners } from '../hooks/usePartners'
import { capitalize, formatDateTime, localParts, localToIso, WEEKDAYS } from '../format'
import { useAircraft } from '../hooks/useAircraft'
import { useDisruptionReasons } from '../hooks/useDisruptionReasons'
import { emitChange } from '../hooks/fsChange'
import { useNotice } from '../hooks/useNotice'
import { BASE, errorMessage, usePagedList } from '../hooks/usePagedList'
import { useResource } from '../hooks/useResource'
import type {
  AirportFeeRow,
  ApprovalRow,
  Availability,
  ConflictRow,
  AirportRow,
  CostEstimate,
  FlightDetail,
  FlightEventRow,
  RescheduleCheck,
  TimetableRow,
} from '../types'
import '../flight-scheduling.css'
import { Button } from '@staff-web/components/ui/button'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@staff-web/components/ui/table'
import { Badge } from '@staff-web/components/ui/badge'
import { Skeleton } from '@staff-web/components/ui/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@staff-web/components/ui/tabs'

const thb = (n: number) => `${Math.round(n).toLocaleString('en-US')} THB`
const UNIT: Record<string, string> = { per_flight: 'per flight', per_hour: 'per hour on the ground', per_tonne: 'per tonne' }

// "delayed 45 min · WX · note" from one flight_event row.
function eventText(e: FlightEventRow) {
  return [e.type.replace(/_/g, ' '), e.delay_minutes ? `${e.delay_minutes} min` : null, e.disruption_reason_code, e.note]
    .filter(Boolean)
    .join(' · ')
}

type GateError = { error?: { details?: { violations?: { kind?: string; detail: string }[] } } }

export function FlightDetailPage({ flightId }: { flightId: string }) {
  const { reasons } = useDisruptionReasons()
  const { fetchWithAuth } = useAppAuth()
  const { partnersFor } = usePartners(fetchWithAuth)
  const { aircraft: fleet } = useAircraft(fetchWithAuth)
  const airports = usePagedList<AirportRow>('/airports?is_active=true&limit=100', fetchWithAuth)
  const flight = useResource<FlightDetail>(`/flights/${flightId}`, fetchWithAuth)
  const events = useResource<FlightEventRow[]>(`/flights/${flightId}/events`, fetchWithAuth)
  const conflicts = useResource<ConflictRow[]>(`/conflicts?flight_id=${flightId}`, fetchWithAuth)
  const pattern = useResource<TimetableRow>(flight.data?.pattern_id ? `/patterns/${flight.data.pattern_id}` : null, fetchWithAuth)

  const estimate = useResource<CostEstimate>(CONNECTED.costEstimate ? `/flights/${flightId}/cost-estimate` : null, fetchWithAuth)

  const originFees = useResource<{ data: AirportFeeRow[] }>(
    flight.data?.route.origin ? `/airports/${flight.data.route.origin.iata_code}/fees` : null,
    fetchWithAuth,
  )
  const destinationFees = useResource<{ data: AirportFeeRow[] }>(
    flight.data ? `/airports/${flight.data.effective_destination}/fees` : null,
    fetchWithAuth,
  )

  const [notice, say] = useNotice()
  const [warn, setWarn] = useState(false)
  const [busy, setBusy] = useState(false)
  const [costOpen, setCostOpen] = useState(false)
  const [tab, setTab] = useState('overview')

  const [mode, setMode] = useState<'delay' | 'divert' | 'hold' | 'cancel'>('delay')
  const [divertTo, setDivertTo] = useState('')
  const [holdMinutes, setHoldMinutes] = useState('15')
  const [reason, setReason] = useState('')
  const [minutes, setMinutes] = useState('45')
  const [resolution, setResolution] = useState<'refund' | 'rebook_partner'>('refund')
  // Cancelling a flight cannot be undone, so the button asks once before it sends anything.
  const [confirmingCancel, setConfirmingCancel] = useState(false)
  const [partner, setPartner] = useState('')
  const [note, setNote] = useState('')
  const [aircraft, setAircraft] = useState('')
  const [requestReasons, setRequestReasons] = useState<string[]>([]) // aircraft gates the last change failed
  const openRequests = useRequestLookup(
    fetchWithAuth,
    flight.data && requestReasons.length > 0
      ? [`${new URLSearchParams({ flight_number: flight.data.flight_number, service_date: flight.data.service_date.slice(0, 10) })}`]
      : null,
  )
  const [proposed, setProposed] = useState('') // YYYY-MM-DDTHH:mm, local at the origin; either part can still be empty
  const proposedComplete = /^\d{4}-\d{2}-\d{2}T/.test(proposed) && TIME_RE.test(proposed.slice(11))
  const [checks, setChecks] = useState<RescheduleCheck[] | null>(null)
  const [slot, setSlot] = useState<{ dep_at: string; arr_at: string } | null>(null)
  const [approval, setApproval] = useState<ApprovalRow | null>(null)

  // Sends one disruption to the backend, then reloads the flight, its events and its conflicts.
  async function send(path: string, method: 'POST' | 'PUT', body: object, success: string) {
    setBusy(true)
    try {
      const res = await fetchWithAuth(`${BASE}/flights/${flightId}/${path}`, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(note.trim() && { note: note.trim() }), ...body }),
      })
      if (path === 'aircraft') {
        const failed = res.ok
          ? null
          : ((await res
              .clone()
              .json()
              .catch(() => null)) as GateError | null)
        setRequestReasons(aircraftGateReasons(failed?.error?.details?.violations))
      }
      setWarn(!res.ok)
      say(res.ok ? success : await errorMessage(res))
      if (res.ok) {
        setNote('')
        flight.reload()
        events.reload()
        conflicts.reload()
      }
    } catch (e) {
      setWarn(true)
      say(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const record = (action: 'delay' | 'divert' | 'hold' | 'cancel', body: object, success: string) =>
    send(action, 'POST', { reason_code: reason, ...body }, success)

  // The proposed time is typed as local time at the origin airport, which is how the approver and the timetable read it.
  const originZone = flight.data?.route.origin?.timezone ?? 'UTC'
  const asInstant = (local: string) => localToIso(local.slice(0, 10), local.slice(11, 16), originZone)

  function setProposedParts(date: string, time: string) {
    setProposed(date || time ? `${date}T${time}` : '')
    forgetCheck()
  }

  function forgetCheck() {
    setChecks(null)
    setSlot(null)
    setApproval(null)
  }

  // Posts JSON to the flight-scheduling API and returns the parsed body, or throws the API's own message.
  async function post<T>(path: string, body: object): Promise<T> {
    const res = await fetchWithAuth(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(await errorMessage(res))
    emitChange('conflicts') // a delay, a cancel or an aircraft change can raise or clear conflicts
    return (await res.json()) as T
  }

  const fail = (e: unknown) => {
    setWarn(true)
    say(e instanceof Error ? e.message : String(e))
  }

  // Read-only: the same gates a reschedule runs, for the flight at the proposed departure.
  async function check() {
    forgetCheck()
    try {
      const res = await fetchWithAuth(`${BASE}/flights/${flightId}/availability?dep_at=${encodeURIComponent(asInstant(proposed))}`)
      if (!res.ok) throw new Error(await errorMessage(res))
      const a = (await res.json()) as Availability
      setChecks(availabilityChecks(a))
      setSlot({ dep_at: a.dep_at, arr_at: a.arr_at })
      // A request for exactly this time may already be approved, for example after picking an offered time on the Approvals page.
      if (CONNECTED.approvalQueue && a.feasible) {
        const list = await fetchWithAuth(`${BASE}/approvals?status=approved&limit=100`)
        if (list.ok) {
          const rows = (await list.json()) as ApprovalRow[]
          const found = rows.find(
            (r) => r.purpose === 'reschedule' && r.flight_id === flightId && Date.parse(r.proposed_dep_at) === Date.parse(a.dep_at),
          )
          setApproval(found ?? null)
        }
      }
    } catch (e) {
      fail(e)
    }
  }

  // A reschedule changes the published timetable, so it is a request to the origin airport's (simulated) approver first.
  async function request(f: FlightDetail) {
    if (!slot) return
    setBusy(true)
    try {
      const next = await post<ApprovalRow>('/approvals', {
        purpose: 'reschedule',
        flight_id: f.id,
        route_id: f.route.id,
        flight_number: f.flight_number,
        service_date: f.service_date.slice(0, 10),
        aircraft_id: f.aircraft_id,
        ...slot,
      })
      setApproval(next)
      setWarn(false)
      say(`Request sent: ${STATUS_LABEL[next.status].toLowerCase()}.`)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  // With the request approved, moves the flight to the approved times.
  async function reschedule() {
    if (!slot || !approval) return
    setBusy(true)
    try {
      await post(`/flights/${flightId}/reschedule`, { approval_id: approval.id, ...slot })
      setWarn(false)
      say('Flight rescheduled.')
      forgetCheck()
      setProposed('')
      flight.reload()
      events.reload()
      conflicts.reload()
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }

  let body
  if (flight.loading)
    body = (
      <div className="grid gap-4" role="status" aria-label="Loading flight">
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-9 w-72" />
        <Skeleton className="h-48 w-full" />
      </div>
    )
  else if (flight.error || !flight.data)
    body = (
      <Callout
        tone="crit"
        action={
          <Button variant="outline" size="sm" onClick={() => flight.reload()}>
            Try again
          </Button>
        }
      >
        <b>Could not load the flight.</b> {flight.error}
      </Callout>
    )
  else {
    const f = flight.data
    // A hold needs a flight that has left and not yet arrived (the server judges this on its clock), or one that is already holding.
    const clockNow = new Date().getTime()
    const can = flightActions(f.status, f.dep_at, f.arr_at, clockNow)
    const inAir = f.status === 'holding' || can.hold
    const destZone = f.route.destination?.timezone ?? 'UTC'
    const origin = f.route.origin?.iata_code ?? '—'
    const destination = f.effective_destination
    // The fees in force on the service date at each end: departure fees at the origin, arrival fees at the destination.
    const day = f.service_date.slice(0, 10)
    const inForce = (fee: AirportFeeRow) => fee.effective_from <= day && (fee.effective_to === null || fee.effective_to >= day)
    const fees = [
      ...(originFees.data?.data ?? []).filter((x) => x.applies_on === 'departure' && inForce(x)),
      ...(destinationFees.data?.data ?? []).filter((x) => x.applies_on === 'arrival' && inForce(x)),
    ]
    const open = conflicts.data ?? []
    const partners = partnersFor(origin, destination)
    const cost = estimate.data
    const money = (n: number, currency: string) => `${Math.round(n).toLocaleString('en-US')} ${currency}`

    body = (
      <>
        <Card first>
          <div className="fs-flight-head">
            <span className="fs-flight-no">{f.flight_number}</span>
            <span className="fs-flight-route">
              {origin} to {destination}
            </span>
            <StatusPill status={f.status} />
          </div>
          <dl className="fs-kv fs-kv-pairs">
            <div>
              <dt>Departure</dt>
              <dd>{formatDateTime(f.dep_at, originZone)}</dd>
            </div>
            <div>
              <dt>Arrival</dt>
              <dd>{formatDateTime(f.arr_at, destZone)}</dd>
            </div>
            <div>
              <dt>Service date</dt>
              <dd>
                {f.service_date.slice(0, 10)}
                <span className="fs-wide-only"> · local date at {origin} of the original departure; never changes</span>
              </dd>
            </div>
            <div>
              <dt>Block time</dt>
              <dd>
                {f.route.block_time_min} min, {f.route.distance_km} km
              </dd>
            </div>
            <div>
              <dt>Aircraft</dt>
              <dd>
                <b>{f.aircraft.tail_number}</b>
              </dd>
            </div>
            {pattern.data && (
              <div>
                <dt>Pattern</dt>
                <dd>
                  {pattern.data.flight_number} · {pattern.data.dep_time_local} on{' '}
                  {pattern.data.days_of_week.map((d) => WEEKDAYS[d - 1]).join(', ')}
                </dd>
              </div>
            )}
          </dl>
        </Card>

        <Tabs value={tab} onValueChange={setTab} className="mt-6 gap-4">
          <TabsList aria-label="Flight detail sections">
            <TabsTrigger value="overview">
              Overview
              {open.length > 0 && (
                <Badge variant="destructive" aria-label={`${open.length} open ${open.length === 1 ? 'conflict' : 'conflicts'}`}>
                  {open.length}
                </Badge>
              )}
            </TabsTrigger>
            <TabsTrigger value="operations">Operations</TabsTrigger>
            <TabsTrigger value="history">History</TabsTrigger>
          </TabsList>

          <TabsContent value="overview" className="[&>:first-child]:mt-0">
            <>
              <Card>
                <div className={costOpen ? 'fs-fold is-open' : 'fs-fold'}>
                  <div className="fs-fold-head">
                    <h2>Cost estimate</h2>
                    <button type="button" className="fs-fold-toggle" aria-expanded={costOpen} onClick={() => setCostOpen(!costOpen)}>
                      {cost?.total ? money(cost.total.amount, cost.total.currency) : `${fees.length} ${fees.length === 1 ? 'fee' : 'fees'}`}
                    </button>
                  </div>
                  <div className="fs-fold-body">
                    {cost && (
                      <>
                        <TableWrap>
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead>Item</TableHead>
                                <TableHead>Basis</TableHead>
                                <TableHead className="fs-num">Amount</TableHead>
                                <TableHead className="fs-num">In {cost.base_currency}</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {cost.lines.map((c) => (
                                <TableRow key={c.item}>
                                  <TableCell>{c.item}</TableCell>
                                  <TableCell className="fs-to">{c.basis}</TableCell>
                                  <TableCell className="fs-num">{money(c.amount, c.currency)}</TableCell>
                                  <TableCell className="fs-num">
                                    {c.amount_in_base === null ? (
                                      <span className="fs-to">No exchange rate</span>
                                    ) : (
                                      money(c.amount_in_base, cost.base_currency)
                                    )}
                                  </TableCell>
                                </TableRow>
                              ))}
                              <TableRow>
                                <TableCell>
                                  <b>Estimated cost</b>
                                </TableCell>
                                <TableCell></TableCell>
                                <TableCell></TableCell>
                                <TableCell className="fs-num">
                                  <b>{cost.total ? money(cost.total.amount, cost.total.currency) : 'Not available'}</b>
                                </TableCell>
                              </TableRow>
                            </TableBody>
                          </Table>
                        </TableWrap>
                        {cost.pending.length > 0 && (
                          <Callout tone="info">
                            <b>Not included.</b> {cost.pending.join('; ')}.
                          </Callout>
                        )}
                      </>
                    )}
                    {cost ? null : estimate.loading ? (
                      <p className="fs-sub">Loading the estimate…</p>
                    ) : fees.length === 0 ? (
                      <p className="fs-sub">
                        No departure fees at {origin} or arrival fees at {destination} are in force on {day}.
                      </p>
                    ) : (
                      <TableWrap>
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead>Item</TableHead>
                              <TableHead>Basis</TableHead>
                              <TableHead className="fs-num">Amount</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {fees.map((fee) => (
                              <TableRow key={fee.id}>
                                <TableCell>
                                  {fee.airport} {fee.fee_type} fee · {fee.applies_on}
                                </TableCell>
                                <TableCell className="fs-to">{UNIT[fee.unit] ?? fee.unit}</TableCell>
                                <TableCell className="fs-num">{thb(fee.amount)}</TableCell>
                              </TableRow>
                            ))}
                          </TableBody>
                        </Table>
                      </TableWrap>
                    )}
                  </div>
                </div>
              </Card>

              <Card>
                <h2>Open conflicts</h2>
                {conflicts.error && <p role="alert">Could not load conflicts: {conflicts.error}</p>}
                {conflicts.loading && <p>Loading conflicts…</p>}
                {!conflicts.loading && !conflicts.error && open.length === 0 && (
                  <p className="fs-sub">No open conflicts for this flight.</p>
                )}
                {open.map((c) => (
                  <Callout
                    key={c.id}
                    tone="crit"
                    action={
                      <Link to="/schedule-board" search={{ tab: 'conflicts' }}>
                        Resolve
                      </Link>
                    }
                  >
                    <b>{capitalize(c.kind.replace(/_/g, ' '))}.</b> {c.detail}
                  </Callout>
                ))}
              </Card>
            </>
          </TabsContent>

          <TabsContent value="operations" className="[&>:first-child]:mt-0">
            <>
              {f.status === 'cancelled' ? (
                <Callout tone="crit">
                  <b>This flight is cancelled.</b> A cancelled flight cannot be changed, delayed, diverted or rescheduled. Its history stays
                  below.
                </Callout>
              ) : (
                <>
                  {!can.change && (
                    <Callout tone="warn">
                      <b>This flight {can.reason}.</b> It can no longer be delayed, cancelled, rescheduled{!can.divert && ', diverted'} or
                      given another aircraft.
                    </Callout>
                  )}
                  <div className="fs-two">
                    {CONNECTED.aircraft && (
                      <Card>
                        <h2>Aircraft</h2>
                        <SelectField label="Aircraft" value={aircraft} onChange={(e) => setAircraft(e.target.value)}>
                          <option value="">Choose an aircraft</option>
                          {fleet.map((a) => (
                            <option key={a.id} value={a.id} disabled={!a.usable}>
                              {a.label}
                            </option>
                          ))}
                        </SelectField>
                        <Button
                          type="button"
                          className="fs-mt"
                          disabled={busy || !can.change || !aircraft}
                          onClick={() => void send('aircraft', 'PUT', { aircraft_id: aircraft }, 'Aircraft changed.')}
                        >
                          Change aircraft
                        </Button>
                        {CONNECTED.aircraftRequests && requestReasons.length > 0 && (
                          <RequestAircraft
                            title={flight.data.flight_number}
                            flightNumber={flight.data.flight_number}
                            serviceDate={flight.data.service_date}
                            body={{ flight_id: flightId }}
                            reasons={requestReasons}
                            requests={openRequests}
                          />
                        )}
                      </Card>
                    )}

                    <Card>
                      <h2>Record a disruption</h2>
                      <SegmentedControl
                        options={inAir ? (['delay', 'divert', 'hold', 'cancel'] as const) : (['delay', 'divert', 'cancel'] as const)}
                        labels={{
                          delay: 'Delay',
                          divert: 'Divert',
                          hold: f.status === 'holding' ? 'Holding' : 'Hold',
                          cancel: 'Cancel flight',
                        }}
                        value={mode}
                        onChange={(m) => {
                          setMode(m)
                          setConfirmingCancel(false)
                        }}
                      />
                      <div className="fs-form-grid fs-form-grid-2">
                        {!(mode === 'hold' && f.status === 'holding') && (
                          <SelectField label="Disruption reason" value={reason} onChange={(e) => setReason(e.target.value)}>
                            <option value="">Choose a disruption reason</option>
                            {reasons.map((r) => (
                              <option key={r.code} value={r.code}>
                                {r.label}
                              </option>
                            ))}
                          </SelectField>
                        )}
                        {mode === 'divert' ? (
                          <SelectField label="Divert to" value={divertTo} onChange={(e) => setDivertTo(e.target.value)}>
                            <option value="">Choose an airport</option>
                            {airports.rows
                              .filter((a) => a.iata_code !== f.effective_destination)
                              .map((a) => (
                                <option key={a.iata_code} value={a.iata_code}>
                                  {a.iata_code} · {a.city}
                                </option>
                              ))}
                          </SelectField>
                        ) : mode === 'hold' ? (
                          f.status === 'holding' ? null : (
                            <FormField
                              label="Hold (minutes)"
                              type="number"
                              min={1}
                              value={holdMinutes}
                              onChange={(e) => setHoldMinutes(e.target.value)}
                            />
                          )
                        ) : mode === 'delay' ? (
                          <FormField
                            label="Delay (minutes)"
                            type="number"
                            min={1}
                            value={minutes}
                            onChange={(e) => setMinutes(e.target.value)}
                          />
                        ) : (
                          <SelectField
                            label="Resolution"
                            value={resolution}
                            onChange={(e) => {
                              setResolution(e.target.value as 'refund' | 'rebook_partner')
                              setPartner('')
                            }}
                          >
                            <option value="refund">Refund</option>
                            {CONNECTED.partnerRoutes && <option value="rebook_partner">Rebook with partner</option>}
                          </SelectField>
                        )}
                      </div>
                      {mode === 'cancel' && resolution === 'rebook_partner' && (
                        <SelectField label="Partner airline" value={partner} onChange={(e) => setPartner(e.target.value)}>
                          <option value="">Choose a partner airline</option>
                          {partners.map((p) => (
                            <option key={p}>{p}</option>
                          ))}
                        </SelectField>
                      )}
                      <FormField label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
                      {mode === 'divert' ? (
                        <Button
                          variant="destructive"
                          type="button"
                          disabled={busy || !can.divert || !reason || !divertTo}
                          onClick={() => void record('divert', { airport_code: divertTo }, `Flight diverted to ${divertTo}.`)}
                        >
                          Divert this flight
                        </Button>
                      ) : mode === 'hold' ? (
                        f.status === 'holding' ? (
                          <Button type="button" disabled={busy} onClick={() => void send('hold/end', 'POST', {}, 'Hold ended.')}>
                            End the hold
                          </Button>
                        ) : (
                          <Button
                            type="button"
                            disabled={busy || !can.hold || !reason || !(Number.isInteger(Number(holdMinutes)) && Number(holdMinutes) > 0)}
                            onClick={() =>
                              void record('hold', { hold_minutes: Number(holdMinutes) }, `Holding for ${holdMinutes} min recorded.`)
                            }
                          >
                            Record hold
                          </Button>
                        )
                      ) : mode === 'delay' ? (
                        <Button
                          type="button"
                          disabled={busy || !can.change || !reason || !(Number.isInteger(Number(minutes)) && Number(minutes) > 0)}
                          onClick={() => void record('delay', { delay_minutes: Number(minutes) }, `Delay of ${minutes} min recorded.`)}
                        >
                          Record delay
                        </Button>
                      ) : !confirmingCancel ? (
                        <Button
                          variant="destructive"
                          type="button"
                          disabled={busy || !can.change || !reason || (resolution === 'rebook_partner' && !partner)}
                          onClick={() => setConfirmingCancel(true)}
                        >
                          Cancel this flight
                        </Button>
                      ) : (
                        <div role="alert" className="flex flex-wrap items-center gap-2">
                          <span className="text-sm">Cancel this flight? This cannot be undone.</span>
                          <Button
                            variant="destructive"
                            type="button"
                            disabled={busy || !can.change}
                            onClick={() => {
                              setConfirmingCancel(false)
                              void record(
                                'cancel',
                                { resolution, ...(resolution === 'rebook_partner' && { partner_airline: partner }) },
                                'Flight cancelled.',
                              )
                            }}
                          >
                            Yes, cancel the flight
                          </Button>
                          <Button variant="outline" type="button" disabled={busy} onClick={() => setConfirmingCancel(false)}>
                            Keep the flight
                          </Button>
                        </div>
                      )}
                    </Card>
                  </div>

                  {CONNECTED.availability && (
                    <Card>
                      <h2>Check another time or reschedule</h2>
                      <div className="fs-filters">
                        <DateField
                          label="Proposed departure date"
                          value={proposed.slice(0, 10)}
                          onChange={(date) => setProposedParts(date, proposed.slice(11, 16))}
                        />
                        <TimeField
                          label="Proposed departure time"
                          value={proposed.slice(11, 16)}
                          onChange={(e) => setProposedParts(proposed.slice(0, 10), e.target.value)}
                        />
                        <FormField
                          label="Arrival (same flight length)"
                          value={slot ? localParts(slot.arr_at, destZone).time : '—'}
                          readOnly
                        />
                        <Button
                          variant="outline"
                          size="lg"
                          type="button"
                          className="fs-align-end"
                          disabled={!can.change || !proposedComplete}
                          onClick={() => void check()}
                        >
                          Check availability
                        </Button>
                      </div>
                      {checks && (
                        <>
                          <ul className="fs-checks">
                            {checks.map((c) => (
                              <li key={c.text}>
                                <StatusPill status={c.label === 'Passed' ? 'ok' : 'failed'} label={c.label} /> {c.text}
                              </li>
                            ))}
                          </ul>
                          {CONNECTED.approvalQueue && !approval && (
                            <div className="fs-form-actions">
                              <Button
                                type="button"
                                disabled={busy || !can.change || checks.some((c) => c.label !== 'Passed')}
                                onClick={() => void request(f)}
                              >
                                Request approval for {proposed.slice(11, 16)}
                              </Button>
                            </div>
                          )}
                          {approval?.status === 'approved' && (
                            <div className="fs-form-actions">
                              <Button type="button" disabled={busy || !can.change} onClick={() => void reschedule()}>
                                Reschedule to {proposed.slice(11, 16)}
                              </Button>
                              <span className="fs-sub">Approved by {approval.approver_airport}.</span>
                            </div>
                          )}
                          {approval && approval.status !== 'approved' && (
                            <Callout
                              tone="info"
                              action={
                                <Link to="/schedule-board" search={{ tab: 'approvals' }}>
                                  Open Approvals
                                </Link>
                              }
                            >
                              <b>{STATUS_LABEL[approval.status]}.</b> {approval.response_note ?? 'Waiting for the approver.'} Pick a time
                              that was offered on the Approvals page, then check that time here again to reschedule.
                            </Callout>
                          )}
                        </>
                      )}
                    </Card>
                  )}
                </>
              )}
            </>
          </TabsContent>

          <TabsContent value="history" className="[&>:first-child]:mt-0">
            <Card>
              <h2>Event history</h2>
              {events.error && <p role="alert">Could not load events: {events.error}</p>}
              {events.loading && <p>Loading events…</p>}
              <ul className="fs-events">
                {[...(events.data ?? [])].reverse().map((e) => (
                  <li key={e.id}>
                    <span className="fs-to">{formatDateTime(e.occurred_at, originZone)}</span> {eventText(e)}
                  </li>
                ))}
                <li>
                  <span className="fs-to">{formatDateTime(f.created_at, originZone)}</span> confirmed and published to other features
                </li>
              </ul>
            </Card>
          </TabsContent>
        </Tabs>
      </>
    )
  }

  return (
    <StaffShell>
      <main className="fs-page">
        <PageHeader title="Flight detail" />
        {body}
        <Toast message={notice} tone={warn ? 'warn' : 'default'} />
      </main>
    </StaffShell>
  )
}
