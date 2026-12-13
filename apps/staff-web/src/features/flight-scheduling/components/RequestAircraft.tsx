import { useState } from 'react'
import { useAppAuth } from '@staff-web/auth/AuthProvider'
import { Button } from '@staff-web/components/ui/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@staff-web/components/ui/dialog'
import { type AircraftRequestRow, openRequestOf } from '../aircraft-requests'
import { BASE, errorMessage } from '../hooks/usePagedList'
import { useResource } from '../hooks/useResource'
import { FormField } from './FormField'

interface Props {
  title: string
  flightNumber: string
  serviceDate: string
  body: object
  reasons: string[]
}

// The "Request aircraft" button and its dialog. It is disabled while another request blocks a new one. `body` is the flight (a flight_id, or a new flight's data); `reasons` are the failed gates.
export function RequestAircraft({ title, flightNumber, serviceDate, body, reasons }: Props) {
  const { fetchWithAuth } = useAppAuth()
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const query = new URLSearchParams({ flight_number: flightNumber, service_date: serviceDate.slice(0, 10), limit: '100' })
  const requests = useResource<{ data: AircraftRequestRow[] }>(`/aircraft-requests?${query}`, fetchWithAuth)
  const sent = openRequestOf(requests.data?.data ?? [])

  async function submit() {
    setBusy(true)
    setError(null)
    try {
      const res = await fetchWithAuth(`${BASE}/aircraft-requests`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...body, reason: reasons.slice(0, 20), ...(note.trim() && { note: note.trim() }) }),
      })
      if (!res.ok) throw new Error(await errorMessage(res))
      setOpen(false)
      requests.reload()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      // Someone else may have sent one since the page loaded.
      requests.reload()
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" disabled={requests.loading || !!sent} onClick={() => setOpen(true)}>
        {sent ? (sent.status === 'accepted' ? 'Request accepted' : 'Request sent') : 'Request aircraft'}
      </Button>
      {sent && (
        <div className="fs-sub">
          {sent.status === 'accepted'
            ? 'Accepted. Continue or cancel it in Aircraft requests.'
            : `${sent.status === 'offered' ? 'An aircraft is offered.' : 'Waiting for an answer.'} See Aircraft requests.`}
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Request aircraft · {title}</DialogTitle>
          </DialogHeader>
          <p>Why: {reasons.join('; ')}</p>
          <FormField label="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          {error && (
            <p role="alert" className="fs-sub fs-sub-crit">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={busy} onClick={() => void submit()}>
              Send request
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
