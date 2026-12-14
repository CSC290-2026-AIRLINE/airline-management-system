import { Link } from '@tanstack/react-router'
import { useState } from 'react'
import { useAppAuth } from '@staff-web/auth/AuthProvider'
import { Button } from '@staff-web/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@staff-web/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import type { AircraftRequestRow, AircraftRequestStatus } from '../aircraft-requests'
import { FormField } from '../components/FormField'
import { ListState } from '../components/ListState'
import { NotConnected } from '../components/NotConnected'
import { SelectField } from '../components/SelectField'
import { StatusPill } from '../components/StatusPill'
import { TableWrap } from '../components/TableWrap'
import { Toast } from '../components/Toast'
import { CONNECTED } from '../connected'
import { formatDateTime, formatServiceDate } from '../format'
import { useAircraft } from '../hooks/useAircraft'
import { useNotice } from '../hooks/useNotice'
import { BASE, errorMessage, usePagedList } from '../hooks/usePagedList'
import '../flight-scheduling.css'

const PILL: Record<AircraftRequestStatus, { status: string; label: string }> = {
  pending: { status: 'delayed', label: 'Pending' },
  offered: { status: 'holding', label: 'Offered' },
  accepted: { status: 'ok', label: 'Accepted' },
  rejected: { status: 'failed', label: 'Rejected' },
  cancelled: { status: 'cancelled', label: 'Cancelled' },
  expired: { status: 'cancelled', label: 'Expired' },
  consumed: { status: 'ok', label: 'Confirmed' },
}

// Both sides of "Request aircraft": the scheduler accepts or cancels, the fleet controller offers or rejects. One screen, because roles
// are not enforced yet.
export function AircraftRequestsPage() {
  const { fetchWithAuth } = useAppAuth()
  const { aircraft: fleet, error: fleetError } = useAircraft(fetchWithAuth)
  const [status, setStatus] = useState('')
  const list = usePagedList<AircraftRequestRow>(`/aircraft-requests?limit=100${status && `&status=${status}`}`, fetchWithAuth)
  const [answering, setAnswering] = useState<AircraftRequestRow | null>(null)
  const [aircraft, setAircraft] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, say] = useNotice()

  if (!CONNECTED.aircraftRequests) return <NotConnected>Aircraft requests are hidden until the aircraft_request table exists.</NotConnected>

  const tailOf = (id: string | null) => (id ? (fleet.find((a) => a.id === id)?.label.split(' · ')[0] ?? id.slice(0, 8)) : '—')

  async function act(id: string, action: 'respond' | 'accept' | 'cancel', body: object, done: string) {
    // An answer is refused inside its dialog: a toast does not show the same message twice in a row.
    const refuse = action === 'respond' ? setError : say
    setBusy(true)
    setError(null)
    try {
      const res = await fetchWithAuth(`${BASE}/aircraft-requests/${id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (res.ok) {
        say(done)
        setAnswering(null)
      } else refuse(await errorMessage(res))
      // Also after a refusal: the status on screen may be what is out of date.
      list.reload()
    } catch (e) {
      refuse(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div className="fs-filters">
        <SelectField label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All statuses</option>
          {Object.entries(PILL).map(([value, p]) => (
            <option key={value} value={value}>
              {p.label}
            </option>
          ))}
        </SelectField>
      </div>

      <ListState
        loading={list.loading}
        error={list.error}
        empty={list.rows.length === 0 && !list.hasMore}
        noun="aircraft requests"
        emptyText="No requests match this filter."
      />
      {list.rows.length > 0 && (
        <TableWrap>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Flight</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Departs</TableHead>
                <TableHead>Why</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Offered</TableHead>
                <TableHead>Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {list.rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="fs-flight">{r.flight_number}</TableCell>
                  <TableCell>{formatServiceDate(r.service_date.slice(0, 10))}</TableCell>
                  <TableCell>{formatDateTime(r.dep_at, 'UTC')} UTC</TableCell>
                  <TableCell className="min-w-56 whitespace-normal">
                    {r.reason.join('; ') || '—'}
                    {r.note && <div className="fs-sub">{r.note}</div>}
                    {r.response_note && <div className="fs-sub">Answer: {r.response_note}</div>}
                  </TableCell>
                  <TableCell>
                    <StatusPill status={PILL[r.status].status} label={PILL[r.status].label} />
                  </TableCell>
                  <TableCell>{tailOf(r.offered_aircraft_id)}</TableCell>
                  <TableCell>
                    <span className="fs-actions fs-start">
                      {r.status === 'pending' && (
                        <Button
                          type="button"
                          size="sm"
                          onClick={() => {
                            setAnswering(r)
                            setAircraft('')
                            setNote('')
                            setError(null)
                          }}
                        >
                          Answer
                        </Button>
                      )}
                      {r.status === 'accepted' && r.purpose === 'new_flight' && (
                        <Button asChild size="sm">
                          <Link to="/generate-flights" search={{ request: r.id }} aria-label={`Continue ${r.flight_number}`}>
                            Continue
                          </Link>
                        </Button>
                      )}
                      {r.status === 'offered' && (
                        <Button type="button" size="sm" disabled={busy} onClick={() => void act(r.id, 'accept', {}, 'Offer accepted.')}>
                          Accept
                        </Button>
                      )}
                      {(r.status === 'pending' || r.status === 'offered' || (r.status === 'accepted' && r.purpose === 'new_flight')) && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => void act(r.id, 'cancel', {}, 'Request cancelled.')}
                        >
                          Cancel
                        </Button>
                      )}
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableWrap>
      )}

      {list.hasMore && (
        <Button type="button" variant="outline" className="mt-4" onClick={() => void list.loadMore()} disabled={list.loadingMore}>
          {list.loadingMore ? 'Loading…' : 'Load more'}
        </Button>
      )}

      {answering && (
        <Dialog open onOpenChange={(open) => !open && !busy && setAnswering(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Answer the request for {answering.flight_number}</DialogTitle>
              <DialogDescription>An offer does not reserve the aircraft, so accepting it can still fail.</DialogDescription>
            </DialogHeader>
            <SelectField label="Aircraft to offer" value={aircraft} onChange={(e) => setAircraft(e.target.value)}>
              <option value="">Choose an aircraft</option>
              {fleet.map((a) => (
                <option key={a.id} value={a.id} disabled={!a.usable}>
                  {a.label}
                </option>
              ))}
            </SelectField>
            <FormField label="Note (required to reject)" value={note} onChange={(e) => setNote(e.target.value)} />
            {(error ?? fleetError) && (
              <p role="alert" className="text-sm text-destructive">
                {error ?? fleetError}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="ghost" disabled={busy} onClick={() => setAnswering(null)}>
                Close
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={busy || !note.trim()}
                onClick={() => void act(answering.id, 'respond', { answer: 'reject', note }, 'Request rejected.')}
              >
                Reject
              </Button>
              <Button
                type="button"
                disabled={busy || !aircraft}
                onClick={() =>
                  void act(
                    answering.id,
                    'respond',
                    { answer: 'offer', aircraft_id: aircraft, ...(note.trim() && { note }) },
                    'Aircraft offered.',
                  )
                }
              >
                Offer
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      <Toast message={notice} />
    </>
  )
}
