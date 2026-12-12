import { Card } from '@staff-web/components/ui/card'
import { SessionLogTable } from './components/SessionLogTable'
import { formatCount } from './format'
import { CARD, CARD_NOTE, CARD_TITLE, EMPTY_TEXT } from './lib-styles'
import type { ReportSession } from './types'

interface SessionLogsTableProps {
  sessions: ReportSession[]
  /** How many sessions exist in total, not just the rows on screen. */
  total: number
  /** Called with the session whose chat transcript the user wants to read. */
  onSelect: (session: ReportSession) => void
}

/** "Session Logs" card (Figma node 4:277): the latest sessions of the period; a row opens the chat transcript. */
export function SessionLogsTable({ sessions, total, onSelect }: SessionLogsTableProps) {
  return (
    <Card className={CARD}>
      <div className="flex flex-col gap-1 sm:flex-row sm:items-center sm:justify-between sm:gap-3">
        <h2 className={CARD_TITLE}>Session Logs</h2>
        <span className={CARD_NOTE}>
          {sessions.length > 0
            ? `Latest ${sessions.length} of ${formatCount(total)} · Select a row to read the chat`
            : 'No sessions recorded yet'}
        </span>
      </div>

      {sessions.length === 0 ? (
        <p className={EMPTY_TEXT}>No sessions in this reporting period yet.</p>
      ) : (
        <SessionLogTable sessions={sessions} onSelect={onSelect} />
      )}
    </Card>
  )
}
