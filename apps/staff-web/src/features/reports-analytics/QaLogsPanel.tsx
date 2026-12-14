import { useEffect, useState } from 'react'
import { Card } from '@staff-web/components/ui/card'
import { Input } from '@staff-web/components/ui/input'
import { Skeleton } from '@staff-web/components/ui/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import { FilterBar } from './components/FilterBar'
import { FilterSelect } from './components/FilterSelect'
import { Pagination } from './components/Pagination'
import { ReportsStatusPill } from './components/OverviewStates'
import { StatusBadge } from './components/SessionStatus'
import { formatCount } from './format'
import { CARD, CARD_NOTE, CARD_TITLE, EMPTY_TEXT, TD, TH } from './lib-styles'
import { useQaLogs } from './hooks/useQaLogs'
import type { QaLogEntry } from './types'

const ANSWER_OPTIONS = [
  { value: 'all', label: 'All answers' },
  { value: 'answered', label: 'Answered' },
  { value: 'unanswered', label: 'Unanswered' },
]

/**
 * All Q&A Logs (Figma node 7:702) — every question passengers asked and what the robot answered.
 *
 * The rows come from `/api/reports/qa-logs` (see `contracts/README.md`).
 */
export function QaLogsPanel() {
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [session, setSession] = useState('')
  const [debouncedSession, setDebouncedSession] = useState('')
  const [answer, setAnswer] = useState<'all' | 'answered' | 'unanswered'>('all')

  // The list is read one page at a time, so the search waits for a pause in typing.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedSearch(search)
      setDebouncedSession(session)
    }, 250)
    return () => window.clearTimeout(timer)
  }, [search, session])

  const { loading, error, items, total, raw, page, limit, canGoBack, canGoForward, next, back, reload } = useQaLogs({
    search: debouncedSearch.trim() || undefined,
    session_no: /^[1-9]\d*$/.test(debouncedSession) ? Number(debouncedSession) : undefined,
    answer,
  })

  const firstRow = items.length > 0 ? page * limit + 1 : 0
  const lastRow = page * limit + items.length

  return (
    <>
      <FilterBar
        search={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search questions or answers…"
        onClear={() => {
          setSearch('')
          setSession('')
          setAnswer('all')
        }}
        after={<ReportsStatusPill error={error} isEmpty={false} onRetry={reload} />}
      >
        <Input
          type="text"
          inputMode="numeric"
          className="w-full sm:w-36"
          value={session}
          placeholder="Session #"
          aria-label="Session number"
          onChange={(event) => setSession(event.target.value.replace(/\D/g, '').slice(0, 9))}
        />
        <FilterSelect
          label="Answer"
          value={answer}
          options={ANSWER_OPTIONS}
          onChange={(value) => setAnswer(value as 'all' | 'answered' | 'unanswered')}
        />
      </FilterBar>

      <Card className={CARD}>
        <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
          <h2 className={CARD_TITLE}>All Q&amp;A logs</h2>
          <span className={CARD_NOTE}>
            {formatCount(total)} questions · {formatCount(raw?.unanswered ?? 0)} unanswered · Newest session first, then by order
          </span>
        </div>

        {loading && items.length === 0 ? (
          <Skeleton className="h-64 w-full" aria-hidden="true" />
        ) : error ? (
          <p className={EMPTY_TEXT} role="alert">
            Could not load the questions ({error}).
          </p>
        ) : items.length === 0 ? (
          <p className={EMPTY_TEXT}>No questions match these filters.</p>
        ) : (
          <QaLogTable rows={items} />
        )}

        <Pagination
          from={firstRow}
          to={lastRow}
          total={total}
          noun="questions"
          canGoBack={canGoBack}
          canGoForward={canGoForward}
          onBack={back}
          onNext={next}
        />
      </Card>
    </>
  )
}

/** The table of the design (Figma node 7:694) — one row per question. */
function QaLogTable({ rows }: { rows: QaLogEntry[] }) {
  return (
    <Table className="min-w-[720px]">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={TH}>Session</TableHead>
          <TableHead className={TH}>Order</TableHead>
          <TableHead className={TH}>Question</TableHead>
          <TableHead className={TH}>Answer</TableHead>
          <TableHead className={TH}>Status</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={`${row.session_no}-${row.order}`}>
            <TableCell className={`${TD} font-semibold`}>#{row.session_no}</TableCell>
            <TableCell className={TD}>{row.order}</TableCell>
            <TableCell className={`${TD} max-w-64 whitespace-normal`}>{row.question}</TableCell>
            <TableCell className={`${TD} max-w-80 whitespace-normal ${row.answered ? '' : 'text-muted-foreground italic'}`}>
              {row.answer ?? 'No answer recorded'}
            </TableCell>
            <TableCell className={TD}>
              <StatusBadge done={row.answered} label={row.answered ? 'Answered' : 'Unanswered'} />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  )
}
