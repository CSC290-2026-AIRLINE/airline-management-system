import { Fragment, useEffect, useEffectEvent, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Search } from 'lucide-react'
import { Button } from '@staff-web/components/ui/button'
import { Card } from '@staff-web/components/ui/card'
import { Input } from '@staff-web/components/ui/input'
import { Label } from '@staff-web/components/ui/label'
import { NativeSelect } from '@staff-web/components/ui/native-select'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import { cn } from '@staff-web/lib/utils'
import { useComplaintsApi, errorMessage } from './api'
import { ToneBadge, type Tone } from './ComplaintBadges'
import { PageFrame } from './components/PageFrame'
import { Pager } from './components/Pager'
import { StatCard } from './components/StatCard'
import type { DeliveryLogFilters, DeliveryLogRowView, StaffDeliveryLogResponse } from './types'

/* 09 / Staff / Delivery log (Figma 4032:16523). Shown until the database answers, and kept if it fails. */
const EMPTY_DELIVERY_LOG: StaffDeliveryLogResponse = {
  kpis: {
    eventsReceived: 0,
    messagesSent: 0,
    failedRetrying: 0,
  },
  eventTypes: [],
  total: 0,
  page: 1,
  pageSize: 25,
  rows: [],
}

const ALL_EVENTS = 'All event types'
const ALL_CHANNELS = 'All channels'
const ALL_STATUSES = 'All statuses'
const CHANNEL_OPTIONS = [
  { value: 'email', label: 'Email' },
  { value: 'sms', label: 'SMS' },
  { value: 'push', label: 'Push' },
] as const
const STATUS_OPTIONS = [
  { value: 'sent', label: 'Sent' },
  { value: 'failed', label: 'Failed' },
  { value: 'queued', label: 'Queued' },
] as const
type ChannelFilter = (typeof CHANNEL_OPTIONS)[number]['value'] | ''
type StatusFilter = (typeof STATUS_OPTIONS)[number]['value'] | ''
const SEARCH_DEBOUNCE_MS = 300
const COLUMNS = 7

function statusTone(status: DeliveryLogRowView['status']): Tone {
  switch (status) {
    case 'Sent':
    case 'Sent on retry':
      return 'success'
    case 'Failed · retrying':
      return 'danger'
    case 'Queued':
      return 'warning'
    default: {
      const unknown: never = status
      return unknown
    }
  }
}

/** The retry endpoint's error codes, as a sentence a staff member can act on. Anything else is shown as the backend sent it. */
function retryErrorMessage(code: string): string {
  switch (code) {
    case 'NOT_FAILED':
      return 'This message was not failed, so there is nothing to retry.'
    case 'TEMPLATE_DISABLED':
      return 'The template for this channel is switched off. Switch it on in Templates, then retry.'
    case 'TEMPLATE_STILL_MISSING':
      return 'There is still no template for this message type and channel. Add one in Templates, then retry.'
    default:
      return code
  }
}

function FilterField({ label, id, children }: { label: string; id: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id} className="text-xs font-medium text-muted-foreground">
        {label}
      </Label>
      {children}
    </div>
  )
}

export function DeliveryLogPage() {
  const api = useComplaintsApi()
  const [data, setData] = useState<StaffDeliveryLogResponse>(EMPTY_DELIVERY_LOG)
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [eventFilter, setEventFilter] = useState('') // a type code; '' is every type
  const [channelFilter, setChannelFilter] = useState<ChannelFilter>('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('')
  const [expandedRowId, setExpandedRowId] = useState<string | null>(null)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  // A failed retry shows under its own row instead of a blocking browser alert.
  const [retryError, setRetryError] = useState<{ id: string; message: string } | null>(null)
  const [page, setPage] = useState(1)
  const [loadError, setLoadError] = useState<unknown>(null)
  // The filters the shown rows were loaded for; the page is loading while they differ from the current ones.
  const [loadedKey, setLoadedKey] = useState<string | null>(null)

  // The backend filters and pages, so every message can be found and retried.
  const filters: DeliveryLogFilters = {
    search: debouncedSearch.trim() || undefined,
    status: statusFilter || undefined,
    channel: channelFilter || undefined,
    type: eventFilter || undefined,
    page,
  }
  const filtersKey = JSON.stringify(filters)
  const loading = loadedKey !== filtersKey

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [search])

  const reloadData = async () => {
    try {
      const res = await api.getDeliveryLog(filters)
      if (res) setData(res)
    } catch {
      // non-fatal for background reload
    }
  }

  const fetchDeliveryLog = useEffectEvent(() => api.getDeliveryLog(filters))

  useEffect(() => {
    let active = true
    fetchDeliveryLog()
      .then((res) => {
        if (active && res) {
          setData(res)
          setLoadedKey(filtersKey)
        }
      })
      .catch((e: unknown) => {
        if (active) setLoadError(e)
      })
    return () => {
      active = false
    }
  }, [filtersKey])

  // Rethrown during render so the route's PageError shows it; "Try again" remounts and refetches.
  if (loadError) throw loadError

  // The backend answers the last page when the asked one is past the end, so its page number wins once loaded.
  const currentPage = loading ? page : data.page

  /** Any filter change goes back to page 1, so the list never opens on an empty page. */
  function filterBy<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value)
      setPage(1)
    }
  }

  function clearFilters() {
    setSearch('')
    setDebouncedSearch('')
    setEventFilter('')
    setChannelFilter('')
    setStatusFilter('')
    setPage(1)
  }

  return (
    <PageFrame
      title="Delivery log"
      description="Every message the notification service sent or failed to send. Providers are mocked; nothing real is sent."
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Events received" value={data.kpis.eventsReceived} />
        <StatCard label="Messages sent" value={data.kpis.messagesSent} />
        <StatCard label="Failed, retrying" value={data.kpis.failedRetrying} />
      </div>

      <Card className="gap-3 px-4 py-3.5 shadow-none">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            aria-label="Search the delivery log"
            value={search}
            onChange={(e) => filterBy(setSearch)(e.target.value)}
            placeholder="Search recipient, case number, flight or event ID"
            className="h-10 pl-9"
          />
        </div>
        <div className="flex flex-wrap items-end gap-3.5">
          <FilterField label="Event type" id="dl-event">
            <NativeSelect
              id="dl-event"
              value={eventFilter}
              onChange={(e) => filterBy(setEventFilter)(e.target.value)}
              className="h-10 w-52"
            >
              <option value="">{ALL_EVENTS}</option>
              {data.eventTypes.map((t) => (
                <option key={t.code} value={t.code}>
                  {t.name}
                </option>
              ))}
            </NativeSelect>
          </FilterField>
          <FilterField label="Channel" id="dl-channel">
            <NativeSelect
              id="dl-channel"
              value={channelFilter}
              onChange={(e) => filterBy(setChannelFilter)(CHANNEL_OPTIONS.find((o) => o.value === e.target.value)?.value ?? '')}
              className="h-10 w-36"
            >
              <option value="">{ALL_CHANNELS}</option>
              {CHANNEL_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </FilterField>
          <FilterField label="Status" id="dl-status">
            <NativeSelect
              id="dl-status"
              value={statusFilter}
              onChange={(e) => filterBy(setStatusFilter)(STATUS_OPTIONS.find((o) => o.value === e.target.value)?.value ?? '')}
              className="h-10 w-40"
            >
              <option value="">{ALL_STATUSES}</option>
              {STATUS_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </FilterField>
          <Button variant="link" className="h-10 px-1" onClick={clearFilters}>
            Clear filters
          </Button>
        </div>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-foreground">
          {loading ? 'Loading delivery log from database…' : `${data.total} matching messages · newest first`}
        </span>
        <span className="text-xs text-muted-foreground">
          Read only. A sent message is never edited or deleted; only its status, tries and error change.
        </span>
      </div>

      <Card className="gap-0 overflow-hidden py-0 shadow-none">
        <Table>
          <TableHeader>
            <TableRow className="bg-page hover:bg-page">
              {['Time', 'Event', 'Recipient', 'Channel', 'Status', 'Linked to', 'Tries'].map((h, i) => (
                <TableHead
                  key={h}
                  className={cn(
                    'text-[11px] tracking-wide text-muted-foreground uppercase',
                    i === 0 && 'pl-5',
                    i === COLUMNS - 1 && 'pr-5',
                  )}
                >
                  {h}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.length === 0 && (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={COLUMNS} className="py-8 text-center text-muted-foreground">
                  {loading ? 'Loading…' : 'No messages match the current filters.'}
                </TableCell>
              </TableRow>
            )}
            {data.rows.map((r) => {
              const isExpanded = expandedRowId === r.id
              return (
                <Fragment key={r.id}>
                  <TableRow data-state={isExpanded ? 'selected' : undefined} className="text-[13px]">
                    <TableCell className="pl-5 text-muted-foreground">
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedRowId(isExpanded ? null : r.id)}
                        className="inline-flex items-center gap-1 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
                      >
                        {isExpanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                        {r.time}
                      </button>
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="font-semibold">{r.event}</span>
                        <span className="text-[11px] text-muted-foreground">{r.feature}</span>
                      </div>
                    </TableCell>
                    <TableCell className="max-w-56 truncate">{r.recipient}</TableCell>
                    <TableCell>{r.channel}</TableCell>
                    <TableCell>
                      <ToneBadge tone={statusTone(r.status)}>{r.status}</ToneBadge>
                    </TableCell>
                    <TableCell className={cn('font-semibold', r.linkedIsCase && 'text-blue-800')}>{r.linkedTo}</TableCell>
                    <TableCell className="pr-5">{r.tries}</TableCell>
                  </TableRow>
                  {isExpanded && (
                    <TableRow data-state="selected" className="hover:bg-muted">
                      <TableCell colSpan={COLUMNS} className="border-t border-dashed px-11 py-3 whitespace-normal">
                        <div className="flex flex-col gap-1.5 text-[12.5px]">
                          <div className="flex flex-wrap gap-5 text-xs text-muted-foreground">
                            <span>
                              <strong className="text-foreground">Event ID:</strong> {r.eventId}
                            </span>
                            <span>
                              <strong className="text-foreground">Type code:</strong> {r.typeCode}
                            </span>
                            <span>
                              <strong className="text-foreground">Timestamp:</strong> {r.dateLabel} ({r.time})
                            </span>
                          </div>
                          {r.subject && (
                            <div>
                              <strong>Subject:</strong> {r.subject}
                            </div>
                          )}
                          {r.body && <div className="rounded-md border bg-card px-3 py-2">{r.body}</div>}
                          {r.error && <div className="font-semibold text-danger">Provider error: {r.error}</div>}
                          {(r.status.toLowerCase().includes('failed') || r.error) && (
                            <div className="pt-2">
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={retryingId === r.id}
                                onClick={async () => {
                                  try {
                                    setRetryingId(r.id)
                                    setRetryError(null)
                                    const result = await api.retryNotification(r.id)
                                    await reloadData()
                                    // A retry that ran but still could not send comes back as a failed row, not an HTTP error.
                                    if (result.status === 'failed' && result.error) {
                                      setRetryError({ id: r.id, message: retryErrorMessage(result.error) })
                                    }
                                  } catch (e) {
                                    setRetryError({ id: r.id, message: retryErrorMessage(errorMessage(e)) })
                                  } finally {
                                    setRetryingId(null)
                                  }
                                }}
                              >
                                {retryingId === r.id ? 'Retrying…' : 'Retry send'}
                              </Button>
                              {retryError?.id === r.id && (
                                <div role="alert" className="mt-2 text-xs font-medium text-danger">
                                  {retryError.message}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              )
            })}
          </TableBody>
        </Table>

        <Pager label="Delivery log pages" page={currentPage} pageSize={data.pageSize} total={data.total} onPage={setPage} />
      </Card>
    </PageFrame>
  )
}
