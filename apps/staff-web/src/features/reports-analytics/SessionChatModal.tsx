import { Button } from '@staff-web/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@staff-web/components/ui/dialog'
import { Skeleton } from '@staff-web/components/ui/skeleton'
import { cn } from '@staff-web/lib/utils'
import { formatCount, formatDayMonthYear, formatDuration, formatTime } from './format'
import type { ReportSession, ReportSessionTranscript } from './types'

interface SessionChatModalProps {
  session: ReportSession
  /** The transcript, `null` while it is still loading. */
  transcript: ReportSessionTranscript | null
  loading: boolean
  /** Set when the transcript request failed. */
  error: string | null
  onClose: () => void
}

/**
 * "Modal / Session chat history" (Figma node 8:767). Opened from a row in Session Logs, showing the passenger
 * questions on the right and the robot's answers on the left.
 */
export function SessionChatModal({ session, transcript, loading, error, onClose }: SessionChatModalProps) {
  const facts = [
    formatDayMonthYear(session.started_at),
    session.ended_at ? `${formatTime(session.started_at)} – ${formatTime(session.ended_at)}` : formatTime(session.started_at),
    formatDuration(session.duration_seconds),
    `${formatCount(session.questions)} questions`,
    `${formatCount(session.unanswered)} unanswered`,
  ]

  let questionNumber = 0

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_minmax(0,1fr)_auto] sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Session #{session.session_no}</DialogTitle>
          <DialogDescription>{facts.join(' · ')}</DialogDescription>
        </DialogHeader>

        <div className="flex min-h-0 flex-col gap-4 overflow-y-auto pr-1">
          {loading && !transcript ? (
            <div className="flex flex-col gap-3" aria-busy="true">
              <span className="sr-only">Loading chat history…</span>
              <Skeleton className="h-12 w-3/4 self-end" />
              <Skeleton className="h-12 w-3/4" />
              <Skeleton className="h-12 w-2/3 self-end" />
            </div>
          ) : !transcript ? (
            <p className="text-sm text-destructive" role="alert">
              Could not load this chat history{error ? ` (${error})` : ''}. Close this window and open the session again to retry.
            </p>
          ) : (
            transcript.turns.map((turn) => {
              const isPassenger = turn.role === 'passenger'
              const label = isPassenger ? `Passenger · Q${(questionNumber += 1)}` : turn.text === null ? 'Robot · Unanswered' : 'Robot'
              return (
                <div key={turn.order} className={cn('flex max-w-[85%] flex-col gap-1', isPassenger ? 'items-end self-end' : 'items-start')}>
                  <p className="text-xs font-medium text-muted-foreground">{label}</p>
                  <div
                    className={cn(
                      'rounded-xl px-3.5 py-2.5 text-sm leading-relaxed',
                      isPassenger
                        ? 'bg-primary text-primary-foreground'
                        : turn.text === null
                          ? 'border border-dashed text-muted-foreground italic'
                          : 'bg-muted text-foreground',
                    )}
                  >
                    <p>{turn.text ?? 'No answer recorded'}</p>
                  </div>
                </div>
              )
            })
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
