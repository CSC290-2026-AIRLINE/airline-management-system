import type { Cancellation } from '../types/types'
import { NoticeStrip } from './notice-strip'
import { Button } from '../../shared/ui'

/**
 * Flights Flight Scheduling cancelled after this roster was built. A cancelled flight is no longer work, so it came off its pairing;
 * a pairing that could then no longer return to base was taken out, and its other flights wait in Build pairings to be paired and
 * crewed again. That is the one thing left to do, so the strip offers it.
 */
export function CancellationsNote({
  cancellations,
  onOpenBuildPairings,
}: {
  cancellations: readonly Cancellation[]
  onOpenBuildPairings: () => void
}) {
  if (cancellations.length === 0) return null
  const repair = cancellations.some((item) => item.pairingRemoved)
  const button = (
    <Button variant="outline" className="h-9 px-4" onClick={onOpenBuildPairings}>
      Open Build pairings
    </Button>
  )
  return (
    <div className="flex flex-col gap-2">
      <NoticeStrip tone="warning" action={repair ? button : undefined}>
        Cancelled by Flight Scheduling: {cancellations.map((item) => item.summary).join('. ')}.
        {repair ? ' Pair those flights again in Build pairings, then crew them in Assign crew.' : ''}
      </NoticeStrip>
      {repair && <div className="lg:hidden">{button}</div>}
    </div>
  )
}
