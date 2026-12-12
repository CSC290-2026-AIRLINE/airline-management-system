import { Badge } from '@staff-web/components/ui/badge'
import { BADGE_TONES } from './badgeTones'
import { describeRequestStatus } from './requestStatus'
import type { AircraftRequestStatus } from '../types'

export function RequestStatusBadge({ status }: { status: AircraftRequestStatus }) {
  const { label, symbol, tone } = describeRequestStatus(status)
  return (
    <Badge variant={tone === 'neutral' ? 'outline' : 'default'} className={tone === 'neutral' ? undefined : BADGE_TONES[tone]}>
      <span aria-hidden="true">{symbol}</span> {label}
    </Badge>
  )
}
