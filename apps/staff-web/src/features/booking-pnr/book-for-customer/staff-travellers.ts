import type { TravellerDraft } from '@customer-web/features/booking-pnr/flow/draft'
import { sameSavedPerson, type SavedTraveller } from '@customer-web/features/booking-pnr/passengers/saved-travellers'
import { maskedPassportMatchesTyped, passportMatchesSaved } from './passport-match'

/** A traveller from the staff booking draft, with whether staff saved it from typed details. */
export interface StaffTravellerDraft extends TravellerDraft {
  /** Set when staff typed a traveller and saved them to the account; lets a refresh reuse that saved id. */
  savedFromTypedDetails?: boolean
}

function isSameSavedPerson(profile: SavedTraveller, traveller: TravellerDraft): boolean {
  return (
    sameSavedPerson(profile, traveller) &&
    traveller.gender === profile.gender &&
    traveller.nationality.trim().toUpperCase() === profile.nationality.trim().toUpperCase()
  )
}

/** Whether a picked saved traveller can be booked as-is. */
export function isUnchangedSavedTraveller(profile: SavedTraveller, traveller: TravellerDraft): boolean {
  return isSameSavedPerson(profile, traveller) && passportMatchesSaved(profile.passportNumber, traveller.passportNumber)
}

/**
 * Whether a traveller staff typed and already saved is still unchanged after a refresh. The account list masks the
 * passport, so the full passport in the draft only has to agree on its last four characters.
 */
export function isUnchangedTypedTraveller(profile: SavedTraveller, traveller: TravellerDraft): boolean {
  return (
    isSameSavedPerson(profile, traveller) &&
    (passportMatchesSaved(profile.passportNumber, traveller.passportNumber) ||
      maskedPassportMatchesTyped(profile.passportNumber, traveller.passportNumber))
  )
}
