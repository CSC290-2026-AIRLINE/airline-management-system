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

/**
 * Whether a full passport typed by staff belongs to the same identity as a masked saved value. Only used when the
 * traveller was already saved from those typed details, so a refresh can reuse that saved passenger instead of saving
 * it again.
 */
export function maskedPassportMatchesTyped(savedPassport: string, typedPassport: string): boolean {
  const saved = normalizePassport(savedPassport)
  const typed = normalizePassport(typedPassport)
  if (!saved.startsWith('••••') || typed.startsWith('••••')) return false
  return saved.length > 4 && typed.endsWith(saved.slice(-4))
}
