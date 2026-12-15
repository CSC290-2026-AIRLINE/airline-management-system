import type { TravellerDraft } from '@customer-web/features/booking-pnr/flow/draft'
import { sameSavedPerson, type SavedTraveller } from '@customer-web/features/booking-pnr/passengers/saved-travellers'

const normalizePassport = (value: string) => value.replace(/[\s-]/g, '').toUpperCase()

/** Whether the typed passport still matches the saved record, allowing for a masked saved value. */
export function passportMatchesSaved(profile: SavedTraveller, traveller: TravellerDraft): boolean {
  const typed = normalizePassport(traveller.passportNumber)
  const saved = normalizePassport(profile.passportNumber)
  if (!saved) return typed === ''
  if (saved.startsWith('••••')) return typed === saved || typed.endsWith(saved.slice(-4))
  return typed === saved
}

/** Whether a picked saved traveller can be booked as-is. */
export function isUnchangedSavedTraveller(profile: SavedTraveller, traveller: TravellerDraft): boolean {
  return (
    sameSavedPerson(profile, traveller) &&
    passportMatchesSaved(profile, traveller) &&
    traveller.gender === profile.gender &&
    traveller.nationality.trim().toUpperCase() === profile.nationality.trim().toUpperCase()
  )
}
