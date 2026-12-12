import type { BADGE_TONES } from './badgeTones'
import type { AircraftRequestStatus } from '../types'

export interface RequestStatusDescriptor {
  label: string
  symbol: string
  tone: keyof typeof BADGE_TONES | 'neutral'
}

/** Colour is never the only signal: every status has its own word and symbol. The `never` default breaks the build on a new status. */
export function describeRequestStatus(status: AircraftRequestStatus): RequestStatusDescriptor {
  switch (status) {
    case 'pending':
      return { label: 'Pending', symbol: '…', tone: 'amber' }
    case 'offered':
      return { label: 'Offered', symbol: '→', tone: 'amber' }
    case 'accepted':
      return { label: 'Accepted', symbol: '✓', tone: 'green' }
    case 'rejected':
      return { label: 'Rejected', symbol: '✕', tone: 'red' }
    case 'cancelled':
      return { label: 'Cancelled', symbol: '–', tone: 'neutral' }
    case 'expired':
      return { label: 'Expired', symbol: '⏲', tone: 'neutral' }
    default: {
      const exhaustive: never = status
      return { label: exhaustive, symbol: '?', tone: 'neutral' }
    }
  }
}

export const requestStatusLabel = (status: AircraftRequestStatus): string => describeRequestStatus(status).label
