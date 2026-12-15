import type { TravellerDraft } from '@customer-web/features/booking-pnr/flow/draft'
import { sameSavedPerson, type SavedTraveller } from '@customer-web/features/booking-pnr/passengers/saved-travellers'
import { passportMatchesSaved } from './passport-match'

/** Whether a picked saved traveller can be booked as-is. */
export function isUnchangedSavedTraveller(profile: SavedTraveller, traveller: TravellerDraft): boolean {
  return (
    sameSavedPerson(profile, traveller) &&
    passportMatchesSaved(profile.passportNumber, traveller.passportNumber) &&
    traveller.gender === profile.gender &&
    traveller.nationality.trim().toUpperCase() === profile.nationality.trim().toUpperCase()
  )
}
