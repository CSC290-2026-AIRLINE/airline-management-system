import type { Certification, CertificationErrors, CertificationInput, CrewFormErrors, CrewMember, CrewProfileInput } from './types'
import { SIMULATION_TODAY } from './format.ts'

/** Seed values for the create modal. `role` and `base` have to be real options. */
export const EMPTY_CREW_FORM: CrewProfileInput = {
  firstName: '',
  lastName: '',
  employeeNo: '',
  role: 'Captain',
  base: 'BKK',
  // Not on the form: a new pilot picks the type with the type rating; anyone else new is held against this one.
  fleet: 'A320',
  languages: [],
  licenceNumber: '',
  licenceExpiresOn: '',
  dateOfBirth: null,
  email: null,
  phone: null,
  typeRatingExpiresOn: null,
}

export const EMPTY_CERTIFICATION_FORM: CertificationInput = {
  name: '',
  aircraftType: null,
  expiresOn: '',
}

/** Seeds the edit modal from a stored profile. An older profile may have no email or phone yet; the form then asks for them. */
export function toCrewForm(crew: CrewMember): CrewProfileInput {
  return {
    firstName: crew.firstName,
    lastName: crew.lastName,
    employeeNo: crew.employeeNo,
    role: crew.role,
    base: crew.base,
    fleet: crew.fleet,
    languages: [...crew.languages],
    licenceNumber: crew.licenceNumber,
    licenceExpiresOn: crew.licenceExpiresOn,
    dateOfBirth: crew.dateOfBirth,
    email: crew.email,
    phone: crew.phone,
  }
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
/** The same rule the backend applies: 6 to 20 characters with at least 6 digits; digits with an optional leading +, spaces, dashes or brackets. */
const PHONE_PATTERN = /^(?=(?:\D*\d){6})\+?[0-9(][0-9 ()-]{5,19}$/

/**
 * Client-side checks for the crew form.
 *
 * These are UX, not security: the backend re-validates everything. `takenNumbers`
 * is the set of employee numbers already in use, so the edit modal can reject a
 * number that has been moved to another profile without the caller diffing.
 */
export function validateCrewForm(
  form: CrewProfileInput,
  takenNumbers: readonly string[] = [],
  /** `requireTypeRating`: the create form, where a new pilot's type rating is asked for with the profile. */
  options: { requireTypeRating?: boolean } = {},
): CrewFormErrors {
  const errors: CrewFormErrors = {}

  if (!form.firstName.trim()) errors.firstName = 'Required.'
  if (!form.lastName.trim()) errors.lastName = 'Required.'

  const employeeNo = form.employeeNo.trim()
  if (!employeeNo) errors.employeeNo = 'Required.'
  else if (takenNumbers.some((taken) => taken.toLowerCase() === employeeNo.toLowerCase())) errors.employeeNo = 'Already in use.'

  if (!form.licenceNumber.trim()) errors.licenceNumber = 'Required.'
  if (!form.licenceExpiresOn) errors.licenceExpiresOn = 'Required.'
  else if (form.licenceExpiresOn < SIMULATION_TODAY) errors.licenceExpiresOn = 'Already expired.'

  if (form.dateOfBirth && form.dateOfBirth >= SIMULATION_TODAY) errors.dateOfBirth = 'Must be in the past.'
  // Required: roster emails (Feature 13) are sent here. An older profile without one has to get one on its next edit.
  const email = form.email?.trim() ?? ''
  if (!email) errors.email = 'Required.'
  else if (!EMAIL_PATTERN.test(email)) errors.email = 'Enter a valid email address.'
  // Required too, so Ops can call the crew member directly.
  const phone = form.phone?.trim() ?? ''
  if (!phone) errors.phone = 'Required.'
  else if (!PHONE_PATTERN.test(phone)) errors.phone = 'Enter a phone number.'

  // A new pilot without a type rating could not be rostered, so creating one asks for it.
  if (options.requireTypeRating && isPilotRole(form.role)) {
    if (!form.typeRatingExpiresOn) errors.typeRatingExpiresOn = 'Required for a pilot.'
    else if (form.typeRatingExpiresOn < SIMULATION_TODAY) errors.typeRatingExpiresOn = 'Already expired.'
  }

  return errors
}

/** Captains and first officers fly the aircraft, so they hold a type rating for it. */
export function isPilotRole(role: CrewProfileInput['role']): boolean {
  return role === 'Captain' || role === 'First Officer'
}

/** True when nothing is wrong. Kept next to the validator so the two agree. */
export function hasErrors(errors: CrewFormErrors | CertificationErrors): boolean {
  return Object.keys(errors).length > 0
}

/** Checks the compact certification overlay. */
export function validateCertification(form: CertificationInput): CertificationErrors {
  const errors: CertificationErrors = {}
  if (!form.name.trim()) errors.name = 'Required.'
  if (!form.expiresOn) errors.expiresOn = 'Required.'
  else if (form.expiresOn < SIMULATION_TODAY) errors.expiresOn = 'Already expired.'
  return errors
}

/**
 * Turns the form into a `Certification`. The id is derived from the crew member
 * and the name so re-adding a removed rating does not collide in the list.
 */
export function toCertification(crewId: string, input: CertificationInput, existing: readonly Certification[]): Certification {
  const slug = input.name.trim().replace(/\s+/g, '-').toUpperCase()
  return {
    id: `${crewId}-${slug}-${existing.length + 1}`,
    name: input.name.trim(),
    aircraftType: input.aircraftType,
    expiresOn: input.expiresOn,
  }
}
