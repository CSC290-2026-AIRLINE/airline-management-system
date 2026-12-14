import { MessageSquare } from 'lucide-react'
import { Button } from '@staff-web/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@staff-web/components/ui/table'
import { formatDateTime, formatDuration, formatTime } from '../format'
import { TD, TH } from '../lib-styles'
import type { ReportSession } from '../types'
import { StatusBadge } from './SessionStatus'

interface SessionLogTableProps {
  sessions: ReportSession[]
  /** Called with the session whose chat transcript the user wants to read. */
  onSelect: (session: ReportSession) => void
}

/**
 * The session table of the design (Figma node 6:257). Rows are clickable; each also carries a real button in its last
 * cell for keyboard users. The Overview's Session Logs card and the Session History screen both use it.
 */
export function SessionLogTable({ sessions, onSelect }: SessionLogTableProps) {
  return (
    <Table className="min-w-[640px]">
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          <TableHead className={TH}>Session</TableHead>
          <TableHead className={TH}>Start time</TableHead>
          <TableHead className={TH}>End time</TableHead>
          <TableHead className={TH}>Duration</TableHead>
          <TableHead className={TH}>Questions</TableHead>
          <TableHead className={TH}>Status</TableHead>
          <TableHead className={TH}>
            <span className="sr-only">Open chat</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {sessions.map((session) => {
          const isCompleted = session.status === 'completed'
          return (
            <TableRow key={session.id} className="cursor-pointer" onClick={() => onSelect(session)}>
              <TableCell className={`${TD} font-semibold`}>#{session.session_no}</TableCell>
              <TableCell className={TD}>{formatDateTime(session.started_at)}</TableCell>
              <TableCell className={TD}>{session.ended_at ? formatTime(session.ended_at) : '—'}</TableCell>
              <TableCell className={TD}>{formatDuration(session.duration_seconds)}</TableCell>
              <TableCell className={TD}>{session.questions}</TableCell>
              <TableCell className={TD}>
                <StatusBadge done={isCompleted} label={isCompleted ? 'Completed' : 'In progress'} />
              </TableCell>
              <TableCell className={`${TD} text-right`}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={`Open chat transcript for session ${session.session_no}`}
                  onClick={(event) => {
                    event.stopPropagation()
                    onSelect(session)
                  }}
                >
                  <MessageSquare aria-hidden="true" />
                </Button>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
