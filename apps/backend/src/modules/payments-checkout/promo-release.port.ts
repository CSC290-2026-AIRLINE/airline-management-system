/** The DI token for giving back a booking's promo code uses. */
export const PROMO_RELEASE_PORT = 'PROMO_RELEASE_PORT'

/**
 * What Feature 5a needs from Feature 4 to give back a promo code use when a booking's payment is fully refunded or
 * voided: `PromoCodeService` provides it. Releasing a use that is already released does nothing, and a booking paid
 * again takes its use back at confirm.
 *
 * It is a port so the unit tests need no pricing module. Without it no use is released.
 */
export interface PromoReleasePort {
  release: (promoCodeId: string, bookingRef: string) => Promise<unknown>
}

/** One promo code a booking was priced with, and the booking reference its use is counted under. */
export interface PromoUse {
  promo_code_id: string
  booking_ref: string
}
