import { Link } from '@tanstack/react-router'
import { useRef, useState } from 'react'
import { useAppAuth } from '@staff-web/auth/AuthProvider'
import { Button } from '@staff-web/components/ui/button'
import { STATUS_LABEL } from '../approval-labels'
import { availabilityChecks } from '../availability'
import { CONNECTED } from '../connected'
import { localParts, localToIso } from '../format'
import { emitChange } from '../hooks/fsChange'
import { BASE, errorMessage } from '../hooks/usePagedList'
import type { ApprovalRow, Availability, FlightDetail, RescheduleCheck } from '../types'
import { Callout } from './Callout'
import { DateField } from './DateField'
import { FormField } from './FormField'
import { StatusPill } from './StatusPill'
import { TIME_RE, TimeField } from './TimeField'

export type Slot = { dep_at: string; arr_at: string }

interface RescheduleProps {
  flight: FlightDetail
  canChange: boolean
  busy: boolean
  onBusy: (busy: boolean) => void
  onNotice: (message: string) => void
  onError: (message: string | null) => void // null clears the last one
  onReschedule: (approvalId: string, slot: Slot) => Promise<boolean> // true once the flight has moved
}

// Check a new departure time, request the origin airport's approval, then move the flight. The page decides how the move is sent.
export function Reschedule({ flight, canChange, busy, onBusy, onNotice, onError, onReschedule }: RescheduleProps) {
  const { fetchWithAuth } = useAppAuth()
  const [proposed, setProposed] = useState('') // YYYY-MM-DDTHH:mm, local at the origin; either part can still be empty
  const proposedComplete = /^\d{4}-\d{2}-\d{2}T/.test(proposed) && TIME_RE.test(proposed.slice(11))
  const [checks, setChecks] = useState<RescheduleCheck[] | null>(null)
  const [slot, setSlot] = useState<Slot | null>(null)
  const [approval, setApproval] = useState<ApprovalRow | null>(null)

  // The proposed time is typed as local time at the origin airport, which is how the approver and the timetable read it.
  const originZone = flight.route.origin?.timezone ?? 'UTC'
  const destZone = flight.route.destination?.timezone ?? 'UTC'
  const asInstant = (local: string) => localToIso(local.slice(0, 10), local.slice(11, 16), originZone)
  const fail = (e: unknown) => onError(e instanceof Error ? e.message : String(e))

  // Bumped on every check and every edit, so a slow availability response for an older time is ignored.
  const checkRun = useRef(0)

  function forgetCheck() {
    checkRun.current += 1
    setChecks(null)
    setSlot(null)
    setApproval(null)
  }

  function setProposedParts(date: string, time: string) {
    setProposed(date || time ? `${date}T${time}` : '')
    forgetCheck()
  }

  // Read-only: the same gates a reschedule runs, for the flight at the proposed departure.
  async function check() {
    forgetCheck()
    const run = checkRun.current
    const stale = () => run !== checkRun.current
    onError(null)
    try {
      const res = await fetchWithAuth(`${BASE}/flights/${flight.id}/availability?dep_at=${encodeURIComponent(asInstant(proposed))}`)
      if (!res.ok) throw new Error(await errorMessage(res))
      const a = (await res.json()) as Availability
      if (stale()) return
      setChecks(availabilityChecks(a))
      setSlot({ dep_at: a.dep_at, arr_at: a.arr_at })
      // A request for exactly this time may already be approved, for example after picking an offered time on the Approvals page.
      if (CONNECTED.approvalQueue && a.feasible) {
        const list = await fetchWithAuth(`${BASE}/approvals?status=approved&limit=100`)
        if (list.ok) {
          const rows = (await list.json()) as ApprovalRow[]
          if (stale()) return
          const found = rows.find(
            (r) => r.purpose === 'reschedule' && r.flight_id === flight.id && Date.parse(r.proposed_dep_at) === Date.parse(a.dep_at),
          )
          setApproval(found ?? null)
        }
      }
    } catch (e) {
      if (!stale()) fail(e)
    }
  }

  // A reschedule changes the published timetable, so it is a request to the origin airport's (simulated) approver first.
  async function request() {
    if (!slot) return
    onBusy(true)
    onError(null)
    try {
      const res = await fetchWithAuth(`${BASE}/approvals`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          purpose: 'reschedule',
          flight_id: flight.id,
          route_id: flight.route.id,
          flight_number: flight.flight_number,
          service_date: flight.service_date.slice(0, 10),
          aircraft_id: flight.aircraft_id,
          ...slot,
        }),
      })
      if (!res.ok) throw new Error(await errorMessage(res))
      const next = (await res.json()) as ApprovalRow
      emitChange('conflicts')
      setApproval(next)
      onNotice(`Request sent: ${STATUS_LABEL[next.status].toLowerCase()}.`)
    } catch (e) {
      fail(e)
    } finally {
      onBusy(false)
    }
  }

  // With the request approved, moves the flight to the approved times.
  async function move() {
    if (!slot || !approval) return
    onBusy(true)
    onError(null)
    try {
      if (await onReschedule(approval.id, slot)) {
        forgetCheck()
        setProposed('')
      }
    } catch (e) {
      fail(e)
    } finally {
      onBusy(false)
    }
  }

  return (
    <>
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
        <FormField label="Arrival (same flight length)" value={slot ? localParts(slot.arr_at, destZone).time : '—'} readOnly />
        <Button
          variant="outline"
          size="lg"
          type="button"
          className="fs-align-end"
          disabled={!canChange || !proposedComplete}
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
                disabled={busy || !canChange || checks.some((c) => c.label !== 'Passed')}
                onClick={() => void request()}
              >
                Request approval for {proposed.slice(11, 16)}
              </Button>
            </div>
          )}
          {approval?.status === 'approved' && (
            <div className="fs-form-actions">
              <Button type="button" disabled={busy || !canChange} onClick={() => void move()}>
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
              <b>{STATUS_LABEL[approval.status]}.</b> {approval.response_note ?? 'Waiting for the approver.'} Pick a time that was offered
              on the Approvals page, then check that time here again to reschedule.
            </Callout>
          )}
        </>
      )}
    </>
  )
}
