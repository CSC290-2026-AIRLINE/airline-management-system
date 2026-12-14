import { Link } from '@tanstack/react-router'
import { useEffect, useRef, useState } from 'react'
import { useAppAuth } from '@staff-web/auth/AuthProvider'
import { Callout } from '../components/Callout'
import { FormField } from '../components/FormField'
import { TIME_RE, TimeField } from '../components/TimeField'
import { DateField } from '../components/DateField'
import { ListState } from '../components/ListState'
import { PageHeader } from '../components/PageHeader'
import { SelectField } from '../components/SelectField'
import { StaffShell } from '../components/StaffShell'
import { StatusPill } from '../components/StatusPill'
import { Toast } from '../components/Toast'
import { Card } from '../components/Card'
import { TableWrap } from '../components/TableWrap'
import { clockOf, formatServiceDate, localParts, localToIso } from '../format'
import {
  approvalBody,
  approvalOutcome,
  checkOutcome,
  chunks,
  confirmBody,
  confirmOutcome,
  gateCheckBody,
  moveTo,
  type ConfirmResult,
  type GateCheckResult,
  type PlanFlight,
  type Slot,
} from '../generate-flights'
import { useAircraft } from '../hooks/useAircraft'
import { useNotice } from '../hooks/useNotice'
import { listRequests, useRequestLookup } from '../hooks/useRequestLookup'
import { useResource } from '../hooks/useResource'
import { BASE, errorMessage, usePagedList } from '../hooks/usePagedList'
import { CONNECTED } from '../connected'
import { type AircraftRequestRow, aircraftGateReasons, fillable, previewOfRequest } from '../aircraft-requests'
import { RequestAircraft } from '../components/RequestAircraft'
import type { AirportRow, Approval, ApprovalRow, RouteRow, TimetableRow } from '../types'
import '../flight-scheduling.css'
import { Button } from '@staff-web/components/ui/button'
import { cn } from '@staff-web/lib/utils'
import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from '@staff-web/components/ui/table'
import { Checkbox } from '@staff-web/components/ui/checkbox'

interface PlannedFlight {
  service_date: string
  flight_number: string
  scheduled_dep_at: string
  scheduled_arr_at: string
  departure_local: string // 2026-10-04T07:00, origin time
  arrival_local: string // destination time
  overnight: boolean
  already_exists: boolean
  warnings: string[]
}

// POST /flights/generate for one pattern (real).
interface Preview {
  timetable_id: string
  flight_number: string
  route: { id: string; origin: string; destination: string }
  period: { from: string; to: string }
  summary: { total: number; new: number; already_exists: number }
  warnings: string[]
  flights: PlannedFlight[]
}

// One line of the unsaved preview. Its aircraft, gate check, approval and confirm are the real POST /flights/check, POST /approvals,
// POST /approvals/:id/revise and POST /flights/confirm.
interface Row {
  key: string
  flight: string
  date: string // YYYY-MM-DD
  origin: string
  destination: string
  departs: string
  arrives: string
  overnight: boolean
  skipped: boolean
  note: string
  aircraft: string
  routeId: string
  patternId: string | null
  depAt: string // UTC instants, what the API takes
  arrAt: string
  approvalId: string | null
  check: 'none' | 'passed' | 'failed'
  checkText: string
  requestReasons?: string[] // failed aircraft gates; with any, "Request aircraft" is offered
  approval: Approval
  answer: string
  slots: Slot[] // departures the approver offered
}

const STEPS = ['Assign aircraft', 'Check gates', 'Request approval', 'Confirm approved']
const sentence = (text: string) => (text === '' || /[.!?]$/.test(text.trim()) ? text : `${text.trim()}.`)
const time = (local: string) => local.slice(11, 16)
const APPROVAL_PILL: Record<Approval, { status: string; label: string }> = {
  none: { status: 'scheduled', label: 'Not requested' },
  not_requested: { status: 'scheduled', label: 'Not requested' },
  pending: { status: 'departed', label: 'Pending' },
  approved: { status: 'active', label: 'Approved' },
  offered: { status: 'delayed', label: 'Other times offered' },
  rejected: { status: 'cancelled', label: 'Rejected' },
}

export function GenerateFlightsPage({ pattern, request }: { pattern?: string; request?: string }) {
  const { fetchWithAuth } = useAppAuth()
  // ponytail: first 100 of each; page through them when there are more.
  const timetables = usePagedList<TimetableRow>('/patterns?limit=100', fetchWithAuth)
  const routes = usePagedList<RouteRow>('/routes?is_active=true&limit=100', fetchWithAuth)
  const routeById = new Map(routes.rows.map((r) => [r.id, r]))
  const airports = usePagedList<AirportRow>('/airports?limit=100', fetchWithAuth)
  const { aircraft: fleet } = useAircraft(fetchWithAuth)
  const tailOf = (id: string) => fleet.find((a) => a.id === id)?.label.split(' · ')[0] ?? id.slice(0, 8)
  const zoneOf = (code: string) => airports.rows.find((a) => a.iata_code === code)?.timezone ?? 'UTC'

  const [selected, setSelected] = useState<Set<string>>(new Set(pattern ? [pattern] : []))
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [previews, setPreviews] = useState<Preview[] | null>(null)
  const [rows, setRows] = useState<Row[]>([])
  // The rows as they are now, for work that finishes after the user has had a chance to change them.
  const rowsRef = useRef(rows)
  useEffect(() => {
    rowsRef.current = rows
  }, [rows])
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [assigning, setAssigning] = useState(false)
  const [assignTo, setAssignTo] = useState('')
  const [confirmed, setConfirmed] = useState<Row[] | null>(null)
  const [oneOff, setOneOff] = useState<{ route_id: string; flight: string; date: string; time: string } | null>(null)
  // Flight numbers are the airline code from Settings plus 1 to 4 digits, the same rule a pattern follows.
  const airlineCode = useResource<{ airline_code: string | null }>('/flight-settings', fetchWithAuth).data?.airline_code ?? null
  // `wrong` only when what is typed can no longer become a valid number, so typing "XX" does not show an error yet.
  const flightNumberCheck = (flight: string) => {
    const f = flight.trim().toUpperCase()
    const code = airlineCode ?? f.slice(0, 2)
    const digits = f.slice(code.length)
    const prefixOk =
      /^[A-Z0-9]*$/.test(code) && (f.length <= code.length ? code.startsWith(f) : f.startsWith(code) && /^\d{0,4}$/.test(digits))
    const complete = f.length > code.length && prefixOk && /^[A-Z0-9]{2}$/.test(code)
    const hint = `Use ${airlineCode ?? 'the airline code'} followed by 1 to 4 digits, for example ${airlineCode ?? 'XX'}901.`
    return { complete, error: f !== '' && !prefixOk ? hint : undefined }
  }
  const [notice, say] = useNotice()
  // One lookup for every "Request aircraft" button, and only once a row needs one.
  const openRequests = useRequestLookup(
    fetchWithAuth,
    CONNECTED.aircraftRequests && rows.some((r) => r.check === 'failed' && r.requestReasons?.length)
      ? ['status=pending', 'status=offered', 'status=accepted&purpose=new_flight']
      : null,
  )

  function toggle(id: string) {
    const next = new Set(selected)
    if (!next.delete(id)) next.add(id)
    setSelected(next)
  }

  async function preview(id: string): Promise<Preview> {
    const res = await fetchWithAuth(`${BASE}/flights/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ timetable_id: id, ...(from && { from }), ...(to && { to }) }),
    })
    if (!res.ok) throw new Error(await errorMessage(res))
    return (await res.json()) as Preview
  }

  async function generate() {
    setBusy(true)
    setError(null)
    try {
      const result = await Promise.all([...selected].map(preview))
      setPreviews(result)
      setPicked(new Set())
      setConfirmed(null)
      const generated = result
        .flatMap((p) =>
          p.flights.map<Row>((f) => ({
            key: `${f.flight_number}-${f.service_date}`,
            flight: f.flight_number,
            date: f.service_date,
            origin: p.route.origin,
            destination: p.route.destination,
            departs: time(f.departure_local),
            arrives: time(f.arrival_local),
            overnight: f.overnight,
            skipped: f.already_exists,
            note: f.warnings.join('; '),
            aircraft: '',
            routeId: p.route.id,
            patternId: p.timetable_id,
            depAt: f.scheduled_dep_at,
            arrAt: f.scheduled_arr_at,
            approvalId: null,
            check: 'none',
            checkText: '',
            approval: 'none',
            answer: '',
            slots: [],
          })),
        )
        .sort((a, b) => a.date.localeCompare(b.date) || a.departs.localeCompare(b.departs))
      setRows(generated)
      await fillAccepted(generated)
    } catch (e) {
      setPreviews(null)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const update = (keys: Set<string>, change: (r: Row) => Partial<Row>) =>
    setRows((all) => all.map((r) => (keys.has(r.key) ? { ...r, ...change(r) } : r)))
  const togglePicked = (key: string) => {
    const next = new Set(picked)
    if (!next.delete(key)) next.add(key)
    setPicked(next)
  }
  const selectable = rows.filter((r) => !r.skipped)
  // Actions apply to the ticked flights, or to every flight when none are ticked.
  const chosen = picked.size > 0 ? selectable.filter((r) => picked.has(r.key)) : selectable

  const planOf = (r: Row): PlanFlight => ({
    routeId: r.routeId,
    patternId: r.patternId,
    flight: r.flight,
    date: r.date,
    aircraft: r.aircraft,
    depAt: r.depAt,
    arrAt: r.arrAt,
  })

  // Posts JSON to the flight-scheduling API and returns the parsed body, or throws the API's own message.
  async function post<T>(path: string, body: object): Promise<T> {
    const res = await fetchWithAuth(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!res.ok) throw new Error(await errorMessage(res))
    return (await res.json()) as T
  }

  // An accepted request outlives the preview: put its aircraft on the same flight again and rerun the gates.
  async function fillAccepted(previewed: Row[]) {
    if (!CONNECTED.aircraftRequests) return
    let data: AircraftRequestRow[]
    // A failure here is only reported: it must not throw away the preview.
    try {
      data = await listRequests(fetchWithAuth, 'status=accepted&purpose=new_flight')
    } catch (e) {
      return say(e instanceof Error ? e.message : String(e))
    }
    const filled = fillable(previewed, rowsRef.current, data)
    if (filled.length === 0) return
    const byKey = new Map(filled.map((r) => [r.key, r.aircraft]))
    update(new Set(byKey.keys()), (r) => (r.aircraft ? {} : { aircraft: byKey.get(r.key)! }))
    await checkGates(filled)
  }

  // The gates of each flight with an aircraft, in calls of at most 50. The answer names the exact rule a flight breaks.
  async function checkGates(targets: Row[] = chosen) {
    const without = targets.filter((r) => !r.aircraft)
    update(new Set(without.map((r) => r.key)), () => ({ check: 'none', checkText: 'Assign an aircraft first' }))
    try {
      for (const group of chunks(targets.filter((r) => r.aircraft))) {
        const { results } = await post<{ results: GateCheckResult[] }>('/flights/check', gateCheckBody(group.map(planOf)))
        for (const result of results) {
          const outcome = checkOutcome(result)
          const checked = group[result.index]
          // Staff may have picked another aircraft while the check ran; this answer is not about that one.
          update(new Set([checked.key]), (r) =>
            r.aircraft !== checked.aircraft
              ? {}
              : {
                  check: outcome.check,
                  checkText: outcome.text,
                  requestReasons: aircraftGateReasons(result.violations),
                  approval: outcome.check === 'passed' ? 'not_requested' : 'none',
                  approvalId: null,
                  answer: '',
                  slots: [],
                },
          )
        }
      }
      say('Gates checked.')
    } catch (e) {
      say(e instanceof Error ? e.message : String(e))
    }
  }

  // One request per flight that passed its gates; the simulated approver of the origin airport answers each.
  async function requestApproval() {
    const ready = chosen.filter((r) => r.check === 'passed')
    const answers: Approval[] = []
    for (const r of ready) {
      try {
        const a = await post<ApprovalRow>('/approvals', approvalBody(planOf(r)))
        const outcome = approvalOutcome(a, zoneOf(r.origin))
        answers.push(outcome.approval)
        update(new Set([r.key]), () => ({ ...outcome, approvalId: a.id }))
      } catch (e) {
        answers.push('none')
        update(new Set([r.key]), () => ({
          approval: 'none',
          approvalId: null,
          answer: '',
          check: 'failed',
          checkText: e instanceof Error ? e.message : String(e),
        }))
      }
    }
    const count = (a: Approval) => answers.filter((x) => x === a).length
    say(
      `${ready.length} ${ready.length === 1 ? 'request' : 'requests'} sent: ${count('approved')} approved, ${count('offered')} other times offered, ${count('pending')} pending, ${count('rejected')} rejected.`,
    )
  }

  // An offered time is a revision of the request: the approver already offered it, so it is approved at once.
  async function pickSlot(r: Row, slot: Slot) {
    if (!r.approvalId) return
    const zone = zoneOf(r.origin)
    const moved = moveTo(r, slot.at, zone)
    try {
      const a = await post<ApprovalRow>(`/approvals/${r.approvalId}/revise`, { dep_at: moved.depAt, arr_at: moved.arrAt })
      update(new Set([r.key]), () => ({
        ...moved,
        ...approvalOutcome(a, zone),
        approvalId: a.id,
        departs: localParts(moved.depAt, zone).time,
        arrives: localParts(moved.arrAt, zoneOf(r.destination)).time,
      }))
      say(`${r.flight} on ${r.date} moved to ${slot.label}: ${approvalOutcome(a, zone).approval}.`)
    } catch (e) {
      say(e instanceof Error ? e.message : String(e))
    }
  }

  // Saves the approved flights, in calls of at most 50. A flight that fails stays in the table with the reason.
  async function confirmApproved() {
    const ok = chosen.filter((r) => r.approval === 'approved' && r.approvalId)
    const saved: Row[] = []
    try {
      for (const group of chunks(ok)) {
        const { results } = await post<{ results: ConfirmResult[] }>(
          '/flights/confirm',
          confirmBody(group.map((r) => ({ ...planOf(r), approvalId: r.approvalId as string }))),
        )
        for (const result of results) {
          const row = group[result.index]
          const outcome = confirmOutcome(result)
          if (outcome.saved) saved.push(row)
          else
            update(new Set([row.key]), () => ({
              check: 'failed',
              checkText: outcome.text,
              approval: 'none',
              approvalId: null,
              answer: '',
              slots: [],
            }))
        }
      }
    } catch (e) {
      say(e instanceof Error ? e.message : String(e))
    }
    if (saved.length > 0) {
      setConfirmed((done) => [...(done ?? []), ...saved])
      setRows((all) => all.filter((r) => !saved.some((o) => o.key === r.key)))
      setPicked(new Set())
    }
    say(`${saved.length} of ${ok.length} flights confirmed.`)
  }

  function assign() {
    update(new Set(chosen.map((r) => r.key)), () => ({
      aircraft: assignTo,
      check: 'none',
      checkText: '',
      approval: 'none',
      approvalId: null,
      answer: '',
      slots: [],
    }))
    setAssigning(false)
  }

  function discard(keys: Set<string>) {
    setRows((all) => all.filter((r) => !keys.has(r.key)))
    setPicked(new Set())
  }

  function addOneOff() {
    if (!oneOff) return
    const route = routeById.get(oneOff.route_id)
    if (!route) return
    const [h, m] = oneOff.time.split(':').map(Number)
    const arr = h * 60 + m + route.block_time_min
    // The time is local at the origin, which is also where the service date counts.
    const depAt = localToIso(oneOff.date, oneOff.time, zoneOf(route.origin))
    const row: Row = {
      key: `${oneOff.flight}-${oneOff.date}`,
      flight: oneOff.flight.toUpperCase(),
      date: oneOff.date,
      origin: route.origin,
      destination: route.destination,
      departs: oneOff.time,
      arrives: clockOf(arr),
      overnight: arr >= 24 * 60,
      skipped: false,
      note: 'one-off flight',
      aircraft: '',
      routeId: route.id,
      patternId: null,
      depAt,
      arrAt: new Date(Date.parse(depAt) + route.block_time_min * 60000).toISOString(),
      approvalId: null,
      check: 'none',
      checkText: '',
      approval: 'none',
      answer: '',
      slots: [],
    }
    addRow(row)
    setOneOff(null)
  }

  function addRow(row: Row) {
    setRows((all) => [...all.filter((r) => r.key !== row.key), row])
    void fillAccepted([row])
    setPreviews((p) => p ?? [])
  }

  const requested = useResource<AircraftRequestRow>(
    request && CONNECTED.aircraftRequests ? `/aircraft-requests/${request}` : null,
    fetchWithAuth,
  )
  const continued = useRef(false)
  // A list that failed to load says nothing about the request's route, so it is reported on its own and nothing is marked handled.
  const listError = timetables.error ?? routes.error ?? airports.error
  const continueError = requested.data && listError ? `Cannot continue ${requested.data.flight_number}: ${listError}` : null
  // Once the request and the lists it needs have loaded, put its flight in the preview. Only once: the user may discard it.
  useEffect(() => {
    const r = requested.data
    if (continued.current || !r || timetables.loading || routes.loading || airports.loading) return
    if (listError) return
    continued.current = true
    const route = routeById.get(r.route_id)
    const from = airports.rows.find((a) => a.iata_code === route?.origin)
    const to = airports.rows.find((a) => a.iata_code === route?.destination)
    // ponytail: the page lists the first 100 active routes and airports; load these by id when the network grows past that.
    if (!route || !from || !to)
      return say(`Cannot continue ${r.flight_number}: its route or airports are not available. The route may be deactivated.`)
    if (r.status !== 'accepted') return say(`This aircraft request is ${r.status}, so there is nothing to continue.`)
    const flight = previewOfRequest(r, from.timezone, to.timezone)
    addRow({
      ...flight,
      key: `${flight.flight}-${flight.date}`,
      origin: route.origin,
      destination: route.destination,
      // Two seasons can share a route and number, so the pattern's period has to cover the date.
      patternId:
        timetables.rows.find(
          (t) =>
            t.route_id === r.route_id &&
            t.flight_number === r.flight_number &&
            t.valid_from.slice(0, 10) <= flight.date &&
            flight.date <= t.valid_to.slice(0, 10),
        )?.id ?? null,
      skipped: false,
      note: 'from an aircraft request',
      aircraft: '',
      approvalId: null,
      check: 'none',
      checkText: '',
      approval: 'none',
      answer: '',
      slots: [],
    })
  })

  const names = (previews ?? []).map((p) => p.flight_number).join(' and ')
  const periodFrom = (previews ?? []).map((p) => p.period.from).sort()[0]
  const periodTo = (previews ?? [])
    .map((p) => p.period.to)
    .sort()
    .at(-1)
  const skipped = rows.filter((r) => r.skipped).length
  const warnings = (previews ?? []).flatMap((p) => p.warnings)
  const failedGates = rows.filter((r) => r.check === 'failed').length
  const approvedCount = chosen.filter((r) => r.approval === 'approved').length
  const passedCount = chosen.filter((r) => r.check === 'passed').length
  // The next step of the workflow for the flights the actions apply to.
  const step = chosen.some((r) => !r.aircraft) ? 1 : chosen.some((r) => r.check !== 'passed') ? 2 : approvedCount < chosen.length ? 3 : 4

  return (
    <StaffShell>
      <main className="fs-page">
        <PageHeader
          title="Generate flights"
          action={
            <Button asChild variant="outline" size="lg">
              <Link to="/schedule-board">Back to Schedule flight</Link>
            </Button>
          }
        />

        <Card first>
          <h2>Choose patterns and dates</h2>

          <p className="fs-field-label">Patterns (tick one or more)</p>
          <ListState
            loading={timetables.loading}
            error={timetables.error}
            empty={timetables.rows.length === 0}
            noun="patterns"
            emptyText="No patterns yet. Create a pattern first."
          />
          <div className="fs-patterns">
            {timetables.rows.map((t) => {
              const route = routeById.get(t.route_id)
              return (
                <label key={t.id} className={`fs-pattern${selected.has(t.id) ? ' fs-pattern-on' : ''}`}>
                  <Checkbox checked={selected.has(t.id)} onCheckedChange={() => (() => toggle(t.id))()} />
                  {t.flight_number}
                  {route && ` · ${route.origin} to ${route.destination}`} · {t.dep_time_local}
                </label>
              )
            })}
            <Button variant="outline" size="lg" type="button" onClick={() => setOneOff({ route_id: '', flight: '', date: '', time: '' })}>
              + Add a one-off flight
            </Button>
          </div>
          <Link to="/routes" search={{ tab: 'patterns' }}>
            Manage patterns
          </Link>

          {oneOff && (
            <div className="fs-oneoff">
              <h3>One-off flight</h3>
              <div className="fs-form-grid fs-form-grid-top">
                <SelectField label="Route" value={oneOff.route_id} onChange={(e) => setOneOff({ ...oneOff, route_id: e.target.value })}>
                  <option value="">Choose a route</option>
                  {routes.rows.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.origin} to {r.destination}
                    </option>
                  ))}
                </SelectField>
                <FormField
                  label="Flight number"
                  value={oneOff.flight}
                  placeholder="XX901"
                  error={flightNumberCheck(oneOff.flight).error}
                  onChange={(e) => setOneOff({ ...oneOff, flight: e.target.value })}
                />
                <DateField
                  label="Departure date"

                  value={oneOff.date}
                  onChange={(value) => setOneOff({ ...oneOff, date: value })}
                />
                <TimeField
                  label="Departure time (local)"
                  value={oneOff.time}
                  onChange={(e) => setOneOff({ ...oneOff, time: e.target.value })}
                />
              </div>
              <div className="fs-form-actions">
                <Button
                  type="button"
                  disabled={
                    !oneOff.route_id ||
                    !oneOff.flight ||
                    !flightNumberCheck(oneOff.flight).complete ||
                    !oneOff.date ||
                    !TIME_RE.test(oneOff.time)
                  }
                  onClick={addOneOff}
                >
                  Add to preview
                </Button>
                <Button variant="ghost" type="button" onClick={() => setOneOff(null)}>
                  Cancel
                </Button>
              </div>
            </div>
          )}

          <div className="fs-filters">
            <DateField label="From" value={from} onChange={setFrom} />
            <DateField label="To" value={to} onChange={setTo} />
            <Button type="button" className="fs-align-end" disabled={busy || selected.size === 0} onClick={() => void generate()}>
              {busy ? 'Generating…' : 'Generate'}
            </Button>
          </div>
          {requested.error && (
            <p className="fs-error" role="alert">
              {requested.error}
            </p>
          )}
          {continueError && (
            <p className="fs-error" role="alert">
              {continueError} Reload the page to try again.
            </p>
          )}
          {error && (
            <p className="fs-error" role="alert">
              {error}
            </p>
          )}
        </Card>

        {previews && (
          <>
            {previews.length > 0 && (
              <Card>
                <h2>Preview report</h2>
                <Callout tone="info">
                  Previewing {rows.length + (confirmed?.length ?? 0)} flights for {names} between {periodFrom} and {periodTo}.
                </Callout>
                {skipped > 0 && <p className="fs-sub">{skipped} of them already exist and would be skipped.</p>}
                {warnings.map((w) => (
                  <p key={w} className="fs-sub">
                    {w}
                  </p>
                ))}
              </Card>
            )}

            {rows.length > 0 && (
              <Callout tone="warn">
                <b>Not saved yet.</b> Flights you do not confirm are lost when you leave this page or generate again. Their approval
                requests stay on the Approvals page.
              </Callout>
            )}
            {failedGates > 0 && (
              <Callout tone="crit">
                <b>
                  {failedGates} {failedGates === 1 ? 'flight' : 'flights'} failed a gate.
                </b>{' '}
                {sentence(rows.find((r) => r.check === 'failed')?.checkText ?? '')} Change its aircraft, then check again.
              </Callout>
            )}

            <div className="fs-title-row fs-mt-lg">
              <h2 className="fs-section-title">
                Unsaved preview · {rows.length} {rows.length === 1 ? 'flight' : 'flights'}
              </h2>
              <Button
                variant="outline"
                size="sm"
                type="button"
                disabled={rows.length === 0}
                onClick={() => discard(new Set(rows.map((r) => r.key)))}
              >
                Discard all
              </Button>
            </div>

            {confirmed && (
              <Card>
                <div className="fs-result-head">
                  <h2>Confirm result</h2>
                  <StatusPill status="ok" label={`${confirmed.length} saved, 0 failed`} />
                </div>
                <TableWrap>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Flight</TableHead>
                        <TableHead>Result</TableHead>
                        <TableHead>Detail</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {confirmed.map((r) => (
                        <TableRow key={r.key}>
                          <TableCell>
                            <b>{r.flight}</b> <span className="fs-to">{formatServiceDate(r.date)}</span>
                          </TableCell>
                          <TableCell>
                            <StatusPill status="ok" label="OK" />
                          </TableCell>
                          <TableCell>Saved as scheduled on {tailOf(r.aircraft)}. The approval is used up.</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableWrap>
              </Card>
            )}

            {rows.length > 0 && (
              <section
                className="sticky top-2 z-10 mb-3 grid gap-3 rounded-lg border bg-card p-4 shadow-sm"
                aria-label="Actions for the preview"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm">
                    <b>{picked.size > 0 ? `${picked.size} selected` : `All ${selectable.length} flights`}</b>{' '}
                    <span className="text-muted-foreground">
                      {picked.size > 0
                        ? 'Actions apply to the selected flights.'
                        : 'Actions apply to every flight. Tick rows to choose some.'}
                    </span>
                  </p>
                  {picked.size > 0 && (
                    <Button variant="ghost" size="sm" type="button" onClick={() => setPicked(new Set())}>
                      Clear selection
                    </Button>
                  )}
                </div>
                <ol className="flex flex-wrap items-center gap-x-5 gap-y-1 text-sm text-muted-foreground" aria-label="Steps">
                  {STEPS.map((label, i) => (
                    <li key={label} className={cn('flex items-center gap-2', step === i + 1 && 'font-semibold text-foreground')}>
                      <span
                        className={cn(
                          'flex size-5 items-center justify-center rounded-full border text-xs',
                          step === i + 1 && 'border-primary bg-primary text-primary-foreground',
                        )}
                      >
                        {i + 1}
                      </span>
                      {label}
                    </li>
                  ))}
                </ol>
                <div className="flex flex-wrap items-center gap-2">
                  {CONNECTED.aircraft && (
                    <Button variant="outline" type="button" disabled={chosen.length === 0} onClick={() => setAssigning(!assigning)}>
                      Assign aircraft…
                    </Button>
                  )}
                  {CONNECTED.gates && (
                    <Button variant="outline" type="button" disabled={chosen.length === 0} onClick={() => void checkGates()}>
                      Check gates ({chosen.length})
                    </Button>
                  )}
                  {CONNECTED.approvals && (
                    <Button variant="outline" type="button" disabled={passedCount === 0} onClick={() => void requestApproval()}>
                      Request approval ({passedCount})
                    </Button>
                  )}
                  {CONNECTED.approvals && (
                    <Button type="button" disabled={approvedCount === 0} onClick={() => void confirmApproved()}>
                      Confirm approved ({approvedCount})
                    </Button>
                  )}
                  {picked.size > 0 && (
                    <Button variant="ghost" type="button" className="ml-auto text-destructive" onClick={() => discard(picked)}>
                      Discard selected
                    </Button>
                  )}
                </div>
                {assigning && (
                  <div className="flex flex-wrap items-end gap-3">
                    <SelectField
                      label={`Aircraft for ${chosen.length} ${chosen.length === 1 ? 'flight' : 'flights'}`}
                      value={assignTo}
                      onChange={(e) => setAssignTo(e.target.value)}
                    >
                      <option value="">Choose an aircraft</option>
                      {fleet.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.label}
                        </option>
                      ))}
                    </SelectField>
                    <Button type="button" disabled={!assignTo} onClick={assign}>
                      Apply
                    </Button>
                  </div>
                )}
              </section>
            )}

            {rows.length > 0 && (
              <TableWrap>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="fs-check">
                        <Checkbox
                          aria-label="Select all preview flights"
                          checked={selectable.length > 0 && picked.size === selectable.length}
                          onCheckedChange={() =>
                            (() => setPicked(picked.size === selectable.length ? new Set() : new Set(selectable.map((r) => r.key))))()
                          }
                        />
                      </TableHead>
                      <TableHead>Flight</TableHead>
                      <TableHead>Route</TableHead>
                      <TableHead>Date</TableHead>
                      <TableHead>Departs</TableHead>
                      <TableHead>Arrives</TableHead>
                      {CONNECTED.aircraft && <TableHead>Aircraft</TableHead>}
                      {CONNECTED.gates && <TableHead>Check result</TableHead>}
                      {CONNECTED.approvals && <TableHead>Approval</TableHead>}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((r) => (
                      <TableRow key={r.key} className={picked.has(r.key) ? 'fs-row-picked' : undefined}>
                        <TableCell className="fs-check">
                          <Checkbox
                            aria-label={`Select ${r.flight} on ${r.date}`}
                            disabled={r.skipped}
                            checked={picked.has(r.key)}
                            onCheckedChange={() => (() => togglePicked(r.key))()}
                          />
                        </TableCell>
                        <TableCell className="fs-flight fs-plain">{r.flight}</TableCell>
                        <TableCell>
                          <b>{r.origin}</b> <span className="fs-to">to</span> <b>{r.destination}</b>
                        </TableCell>
                        <TableCell>{formatServiceDate(r.date)}</TableCell>
                        <TableCell>{r.departs}</TableCell>
                        <TableCell>
                          {r.arrives}
                          {r.overnight && ' +1'}
                        </TableCell>
                        {CONNECTED.aircraft && (
                          <TableCell>
                            {r.aircraft ? (
                              fleet
                                .find((a) => a.id === r.aircraft)
                                ?.label.split(' · ')
                                .slice(0, 2)
                                .join(' · ')
                            ) : (
                              <span className="fs-to">No aircraft</span>
                            )}
                          </TableCell>
                        )}
                        {CONNECTED.gates && (
                          <TableCell>
                            {r.skipped ? (
                              <span className="fs-to">Already exists, skipped</span>
                            ) : r.check === 'none' ? (
                              <span className="fs-to">{r.checkText || 'Not checked'}</span>
                            ) : (
                              <>
                                <StatusPill
                                  status={r.check === 'passed' ? 'ok' : 'failed'}
                                  label={r.check === 'passed' ? 'Passed' : 'Failed'}
                                />
                                {r.check === 'failed' && <div className="fs-sub fs-sub-crit">{r.checkText}</div>}
                                {CONNECTED.aircraftRequests && r.check === 'failed' && !!r.requestReasons?.length && (
                                  <RequestAircraft
                                    key={`${r.key}-${r.aircraft}`}
                                    title={`${r.flight} · ${r.origin} to ${r.destination}`}
                                    flightNumber={r.flight}
                                    serviceDate={r.date}
                                    body={{
                                      route_id: r.routeId,
                                      flight_number: r.flight,
                                      service_date: r.date,
                                      dep_at: r.depAt,
                                      arr_at: r.arrAt,
                                      pattern_id: r.patternId,
                                    }}
                                    reasons={r.requestReasons}
                                    requests={openRequests}
                                  />
                                )}
                              </>
                            )}
                          </TableCell>
                        )}
                        {CONNECTED.approvals && (
                          <TableCell>
                            {r.approval === 'none' ? (
                              <span className="fs-to">
                                {r.check === 'failed'
                                  ? 'Not requested: fix the failing gate first'
                                  : r.aircraft
                                    ? '—'
                                    : 'Assign an aircraft first'}
                              </span>
                            ) : (
                              <>
                                <StatusPill status={APPROVAL_PILL[r.approval].status} label={APPROVAL_PILL[r.approval].label} />
                                <div className="fs-sub">{r.approval === 'not_requested' ? 'Gates passed' : r.answer}</div>
                                {r.approval === 'offered' && (
                                  <span className="fs-actions fs-start">
                                    {r.slots.map((slot) => (
                                      <Button
                                        variant="outline"
                                        size="sm"
                                        key={slot.at}
                                        type="button"
                                        onClick={() => void pickSlot(r, slot)}
                                      >
                                        {slot.label}
                                      </Button>
                                    ))}
                                  </span>
                                )}
                              </>
                            )}
                          </TableCell>
                        )}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableWrap>
            )}
          </>
        )}
        <Toast message={notice} />
      </main>
    </StaffShell>
  )
}
