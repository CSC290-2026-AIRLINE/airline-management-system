/** Who is calling: a customer (staffId null) or a staff member. */
export interface Actor {
  userId: string
  staffId: string | null
}

/** Feature 6 acting on its own, for example when feature 5 reports a fee paid: the audit says `system`. */
export const SYSTEM_ACTOR: Actor = { userId: 'system', staffId: null }
