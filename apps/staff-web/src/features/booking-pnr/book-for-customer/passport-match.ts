const normalizePassport = (value: string) => value.replace(/[\s-]/g, '').toUpperCase()

/**
 * Whether the typed passport matches the saved record.
 *
 * A masked saved value only matches the same masked text: it must never match a full passport that happens to share
 * its last four characters, because booking the old saved identity would then use a different passport.
 */
export function passportMatchesSaved(savedPassport: string, typedPassport: string): boolean {
  return normalizePassport(savedPassport) === normalizePassport(typedPassport)
}
