import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Button } from '@staff-web/components/ui/button'
import { Card, CardContent } from '@staff-web/components/ui/card'
import { NativeSelect } from '@staff-web/components/ui/native-select'
import { Separator } from '@staff-web/components/ui/separator'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import { Textarea } from '@staff-web/components/ui/textarea'
import { listAircraft } from './api/aircraft'
import { getAircraftRequest, listAircraftRequests, respondToAircraftRequest } from './api/aircraftRequests'
import { ApiError, errorMessage } from './api/http'
import { Field } from './components/Field'
import { FeatureErrorBoundary } from './components/FeatureErrorBoundary'
import { RequestStatusBadge } from './components/RequestStatusBadge'
import { requestStatusLabel } from './components/requestStatus'
import { StaffShell } from './components/StaffShell'
import { EmptyMessage, ErrorMessage, LoadingMessage } from './components/StateMessage'
import { formatDate, formatUtcDateTime } from './format'
import { useApiFetcher, useAuthReady } from './hooks/useApiFetcher'
import {
  AIRCRAFT_REQUEST_STATUSES,
  type Aircraft,
  type AircraftRequest,
  type AircraftRequestReason,
  type AircraftRequestStatus,
} from './types'

type LoadState = 'loading' | 'ready' | 'error'

function reasonText(reason: AircraftRequestReason): string {
  if (typeof reason === 'string') {
    return reason
  }
  return reason.message ?? reason.rule ?? 'Unknown reason'
}

/** The aircraft the fleet controller can offer: in service and not retired. The gates run again on the backend. */
function isOfferable(aircraft: Aircraft): boolean {
  return aircraft.current_status === 'in_service' && !aircraft.retired_on
}

function offeredLabel(request: AircraftRequest): string {
  return request.offered_tail_number ?? (request.offered_aircraft_id ? 'Assigned' : '—')
}

export function AircraftRequestsPage() {
  const fetcher = useApiFetcher()
  const ready = useAuthReady()

  const [statusFilter, setStatusFilter] = useState<AircraftRequestStatus | ''>('pending')
  const [requests, setRequests] = useState<AircraftRequest[]>([])
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [listState, setListState] = useState<LoadState>('loading')
  const [listError, setListError] = useState<string | null>(null)
  const [isLoadingMore, setIsLoadingMore] = useState(false)
  const [reloadToken, setReloadToken] = useState(0)

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<AircraftRequest | null>(null)
  const [detailState, setDetailState] = useState<LoadState>('loading')
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailToken, setDetailToken] = useState(0)

  const [aircraft, setAircraft] = useState<Aircraft[]>([])
  const [aircraftError, setAircraftError] = useState<string | null>(null)

  const [aircraftId, setAircraftId] = useState('')
  const [rejectReason, setRejectReason] = useState('')
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)

  const reload = useCallback(() => {
    setListState('loading')
    setListError(null)
    setReloadToken((token) => token + 1)
  }, [])

  useEffect(() => {
    if (!ready) {
      return
    }

    let cancelled = false

    async function load() {
      try {
        const page = await listAircraftRequests(fetcher.current, { status: statusFilter || undefined })
        if (cancelled) {
          return
        }
        setRequests(page.items)
        setNextCursor(page.next_cursor)
        setSelectedId((current) => (current && page.items.some((item) => item.id === current) ? current : (page.items[0]?.id ?? null)))
        setListState('ready')
      } catch (err) {
        if (cancelled) {
          return
        }
        setRequests([])
        setNextCursor(null)
        setListError(errorMessage(err, 'Failed to load the aircraft requests'))
        setListState('error')
      }
    }

    void load()
    return () => {
      cancelled = true
    }
  }, [ready, fetcher, statusFilter, reloadToken])

  // The fleet is only the list of aircraft to pick from; a failure here must not hide the requests.
  useEffect(() => {
    if (!ready) {
      return
    }

    let cancelled = false
    listAircraft(fetcher.current)
      .then((fleet) => {
        if (!cancelled) {
          setAircraft(fleet.filter(isOfferable))
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setAircraftError(errorMessage(err, 'Failed to load the fleet'))
        }
      })
    return () => {
      cancelled = true
    }
  }, [ready, fetcher])

  // The detail comes from its own route, so the panel shows the request as it is now, not as it was when the list loaded.
  useEffect(() => {
    if (!ready || !selectedId) {
      return
    }

    const id = selectedId
    let cancelled = false

    async function loadDetail() {
      try {
        const data = await getAircraftRequest(fetcher.current, id)
        if (cancelled) {
          return
        }
        setDetail(data)
        setDetailState('ready')
      } catch (err) {
        if (cancelled) {
          return
        }
        setDetail(null)
        setDetailError(errorMessage(err, 'Failed to load the request'))
        setDetailState('error')
      }
    }

    void loadDetail()
    return () => {
      cancelled = true
    }
  }, [ready, fetcher, selectedId, detailToken])

  const selectRequest = (id: string) => {
    if (id === selectedId) {
      return
    }
    setDetailState('loading')
    setDetailError(null)
    setActionError(null)
    setAircraftId('')
    setRejectReason('')
    setSelectedId(id)
  }

  const retryDetail = () => {
    setDetailState('loading')
    setDetailError(null)
    setDetailToken((token) => token + 1)
  }

  const loadMore = async () => {
    if (!nextCursor) {
      return
    }
    setIsLoadingMore(true)
    try {
      const page = await listAircraftRequests(fetcher.current, { status: statusFilter || undefined, cursor: nextCursor })
      setRequests((current) => [...current, ...page.items])
      setNextCursor(page.next_cursor)
    } catch (err) {
      setListError(errorMessage(err, 'Failed to load more requests'))
    } finally {
      setIsLoadingMore(false)
    }
  }

  const respond = async (payload: Parameters<typeof respondToAircraftRequest>[2]) => {
    if (!detail) {
      return
    }
    setActionError(null)
    setIsSubmitting(true)
    try {
      const updated = await respondToAircraftRequest(fetcher.current, detail.id, payload)
      setDetail(updated)
      setRequests((current) => current.map((item) => (item.id === updated.id ? updated : item)))
      setAircraftId('')
      setRejectReason('')
    } catch (err) {
      // 409 means the request or the aircraft changed under us, 422 means a gate failed; the message names the rule.
      setActionError(errorMessage(err, 'Failed to answer the request'))
      if (err instanceof ApiError && err.status === 409) {
        // Show what the request looks like now instead of leaving a stale form open.
        retryDetail()
        reload()
      }
    } finally {
      setIsSubmitting(false)
    }
  }

  const handleOffer = (event: FormEvent) => {
    event.preventDefault()
    if (!aircraftId) {
      return
    }
    void respond({ decision: 'offer', aircraft_id: aircraftId })
  }

  const handleReject = () => {
    const response_note = rejectReason.trim()
    if (!response_note) {
      return
    }
    void respond({ decision: 'reject', response_note })
  }

  const waitingCount = useMemo(() => requests.filter((item) => item.status === 'pending').length, [requests])
  const canAnswer = detail?.status === 'pending'
  const offerDisabledReason = !aircraftId ? 'Pick an aircraft to offer.' : null
  const rejectDisabledReason = !rejectReason.trim() ? 'Write a reason to reject.' : null

  return (
    <FeatureErrorBoundary>
      <StaffShell
        title="Aircraft requests"
        description="Answer the aircraft requests from flight scheduling: offer one aircraft, or reject with a reason."
      >
        <div className="f9-fleet">
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Status" htmlFor="request-status">
                <NativeSelect
                  id="request-status"
                  className="w-full"
                  value={statusFilter}
                  onChange={(event) => {
                    setListState('loading')
                    setStatusFilter(event.target.value as AircraftRequestStatus | '')
                  }}
                >
                  <option value="">All</option>
                  {AIRCRAFT_REQUEST_STATUSES.map((status) => (
                    <option key={status} value={status}>
                      {requestStatusLabel(status)}
                    </option>
                  ))}
                </NativeSelect>
              </Field>
              {listState === 'ready' && statusFilter === '' && (
                <p className="f9-note f9-note--small" role="status">
                  {waitingCount} waiting for an answer
                </p>
              )}
            </div>

            <Card className="py-0">
              {listState === 'loading' ? (
                <LoadingMessage>Loading aircraft requests...</LoadingMessage>
              ) : listState === 'error' ? (
                <ErrorMessage message={listError ?? 'Failed to load the aircraft requests'} onRetry={reload} />
              ) : requests.length === 0 ? (
                <EmptyMessage>
                  {statusFilter ? `No ${requestStatusLabel(statusFilter).toLowerCase()} requests.` : 'No aircraft requests yet.'}
                </EmptyMessage>
              ) : (
                <>
                  <Table className="f9-reqtable">
                    <TableHeader>
                      <TableRow>
                        <TableHead>FLIGHT</TableHead>
                        <TableHead>ROUTE</TableHead>
                        <TableHead>DATE</TableHead>
                        <TableHead>STATUS</TableHead>
                        <TableHead>OFFERED</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {requests.map((item) => (
                        <TableRow key={item.id} data-state={selectedId === item.id ? 'selected' : undefined}>
                          <TableCell data-label="Flight">
                            <Button
                              type="button"
                              variant="link"
                              className="h-auto p-0 font-semibold text-[var(--f9-ink)] no-underline hover:underline"
                              aria-current={selectedId === item.id ? 'true' : undefined}
                              onClick={() => selectRequest(item.id)}
                            >
                              {item.flight_number}
                            </Button>
                          </TableCell>
                          <TableCell data-label="Route">
                            {item.origin_code} to {item.destination_code}
                          </TableCell>
                          <TableCell data-label="Date">{formatDate(item.service_date)}</TableCell>
                          <TableCell data-label="Status">
                            <RequestStatusBadge status={item.status} />
                          </TableCell>
                          <TableCell data-label="Offered">{offeredLabel(item)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                  {nextCursor && (
                    <div className="flex justify-center p-3">
                      <Button type="button" variant="outline" disabled={isLoadingMore} onClick={() => void loadMore()}>
                        {isLoadingMore ? 'Loading...' : 'Load more'}
                      </Button>
                    </div>
                  )}
                </>
              )}
            </Card>
          </div>

          <Card aria-label="Request details">
            <CardContent className="flex flex-col gap-4">
              {!selectedId ? (
                <EmptyMessage>Select a request to read it and answer.</EmptyMessage>
              ) : detailState === 'loading' ? (
                <LoadingMessage>Loading the request...</LoadingMessage>
              ) : detailState === 'error' || !detail ? (
                <ErrorMessage message={detailError ?? 'Failed to load the request'} onRetry={retryDetail} />
              ) : (
                <>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h2 className="font-sans text-xl font-semibold text-[var(--f9-ink)]">{detail.flight_number}</h2>
                      <p className="text-sm text-muted-foreground">
                        {detail.origin_code} to {detail.destination_code} · {formatDate(detail.service_date)}
                      </p>
                    </div>
                    <RequestStatusBadge status={detail.status} />
                  </div>

                  <dl className="flex flex-col gap-2 text-sm">
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Departs</dt>
                      <dd>{formatUtcDateTime(detail.dep_at)}</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Arrives</dt>
                      <dd>{formatUtcDateTime(detail.arr_at)}</dd>
                    </div>
                    <div className="flex justify-between gap-4">
                      <dt className="text-muted-foreground">Request for</dt>
                      <dd>{detail.purpose === 'new_flight' ? 'A new flight' : 'A saved flight'}</dd>
                    </div>
                  </dl>

                  <section className="flex flex-col gap-2">
                    <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">WHY NO AIRCRAFT FITS</h3>
                    {detail.reason.length > 0 ? (
                      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">
                        {detail.reason.map((reason, index) => (
                          <li key={index}>{reasonText(reason)}</li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-sm text-muted-foreground">No failed gate was recorded.</p>
                    )}
                    {detail.note && <p className="text-sm">Note from the requester: {detail.note}</p>}
                  </section>

                  <Separator />

                  <section className="flex flex-col gap-2">
                    <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">HISTORY</h3>
                    <ol className="flex flex-col gap-3 text-sm">
                      <li className="flex flex-col gap-1">
                        <strong>Requested</strong>
                        <span className="text-muted-foreground">
                          {formatUtcDateTime(detail.requested_at)}
                          {detail.requested_by_name ? ` · ${detail.requested_by_name}` : ''}
                        </span>
                      </li>
                      {detail.responded_at && (
                        <li className="flex flex-col gap-1">
                          <strong>
                            {requestStatusLabel(detail.status)}
                            {detail.offered_tail_number ? ` · ${detail.offered_tail_number}` : ''}
                          </strong>
                          <span className="text-muted-foreground">
                            {formatUtcDateTime(detail.responded_at)}
                            {detail.responded_by_name ? ` · ${detail.responded_by_name}` : ''}
                          </span>
                          {detail.response_note && <span>{detail.response_note}</span>}
                        </li>
                      )}
                    </ol>
                  </section>

                  <Separator />

                  <section className="flex flex-col gap-3" aria-label="Answer the request">
                    <h3 className="text-xs font-semibold tracking-wide text-muted-foreground">ANSWER</h3>
                    {actionError && <ErrorMessage message={actionError} />}
                    {!canAnswer ? (
                      <p className="text-sm text-muted-foreground">
                        Only a pending request can be answered. This one is {requestStatusLabel(detail.status).toLowerCase()}.
                      </p>
                    ) : (
                      <>
                        <form className="flex flex-col gap-2" onSubmit={handleOffer}>
                          <Field label="Aircraft to offer" htmlFor="offer-aircraft">
                            <NativeSelect
                              id="offer-aircraft"
                              className="w-full"
                              value={aircraftId}
                              disabled={isSubmitting}
                              onChange={(event) => setAircraftId(event.target.value)}
                            >
                              <option value="">Select an aircraft</option>
                              {aircraft.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.tail_number}
                                  {item.aircraft_type ? ` · ${item.aircraft_type.model}` : ''} · base {item.base_airport_code}
                                </option>
                              ))}
                            </NativeSelect>
                          </Field>
                          {aircraftError && <ErrorMessage message={aircraftError} />}
                          <p className="text-sm text-muted-foreground">
                            Availability, range, position, turnaround and congestion are checked when you offer. A failed rule is shown
                            here.
                          </p>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button type="submit" disabled={isSubmitting || offerDisabledReason !== null} aria-describedby="offer-hint">
                              {isSubmitting ? 'Sending...' : 'Offer aircraft'}
                            </Button>
                            {offerDisabledReason && (
                              <span id="offer-hint" className="text-sm text-muted-foreground">
                                {offerDisabledReason}
                              </span>
                            )}
                          </div>
                        </form>

                        <Separator />

                        <div className="flex flex-col gap-2">
                          <Field label="Reason to reject" htmlFor="reject-reason">
                            <Textarea
                              id="reject-reason"
                              rows={3}
                              value={rejectReason}
                              disabled={isSubmitting}
                              onChange={(event) => setRejectReason(event.target.value)}
                            />
                          </Field>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={isSubmitting || rejectDisabledReason !== null}
                              aria-describedby="reject-hint"
                              onClick={handleReject}
                            >
                              Reject request
                            </Button>
                            {rejectDisabledReason && (
                              <span id="reject-hint" className="text-sm text-muted-foreground">
                                {rejectDisabledReason}
                              </span>
                            )}
                          </div>
                        </div>
                      </>
                    )}
                  </section>
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </StaffShell>
    </FeatureErrorBoundary>
  )
}
