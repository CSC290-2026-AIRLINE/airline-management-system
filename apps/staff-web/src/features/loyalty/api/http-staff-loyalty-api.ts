import type {
  AwardFlight,
  AwardFlightPage,
  EarnRuleRow,
  LoungeResult,
  LoungeVisit,
  LoyaltySettings,
  MemberDetail,
  MemberListItem,
  StaffLoyaltyApi,
  TierBenefits,
  TierCode,
  TierRule,
} from './types'

type FetchWithAuth = (path: string, init?: RequestInit) => Promise<Response>

// The backend's tier benefit shape (GET /api/staff/loyalty/tier-benefits). The pages name two fields differently.
interface ApiBenefits {
  loungeGuests: number | null
  extraBaggageKg: number
  priorityCheckIn: boolean
  priorityBoarding: boolean
  upgradeEligible: boolean
  insurance: TierBenefits['insurance']
}

interface ApiTier extends TierRule {
  benefits: ApiBenefits
}

const SETTING_KEYS: Record<keyof LoyaltySettings, string> = {
  milesRetentionMonths: 'miles_retention_months',
  expiryReminderDays: 'expiry_reminder_days',
  awardCutoffHours: 'award_cutoff_hours',
}

const fromApi = (b: ApiBenefits): TierBenefits => ({
  loungeGuests: b.loungeGuests,
  bonusBaggageKg: b.extraBaggageKg,
  priorityCheckIn: b.priorityCheckIn,
  priorityBoarding: b.priorityBoarding,
  complimentaryUpgrade: b.upgradeEligible,
  insurance: b.insurance,
})

const toApi = (b: TierBenefits): ApiBenefits => ({
  loungeGuests: b.loungeGuests,
  extraBaggageKg: b.bonusBaggageKg,
  priorityCheckIn: b.priorityCheckIn,
  priorityBoarding: b.priorityBoarding,
  upgradeEligible: b.complimentaryUpgrade,
  insurance: b.insurance,
})

// Every route answers errors as { error: { code, message, details? } }. A validation error carries the message per
// field in details.fields; the first one is more useful to staff than the generic summary.
async function readError(res: Response): Promise<Error> {
  try {
    const body = (await res.json()) as { error?: { message?: string; details?: { fields?: Record<string, string[]> } } }
    const field = Object.values(body.error?.details?.fields ?? {})[0]?.[0]
    if (field) return new Error(field)
    if (body.error?.message) return new Error(body.error.message)
  } catch {
    // Not JSON; fall through to the status text.
  }
  return new Error(`Request failed (${res.status}).`)
}

async function json<T>(res: Response): Promise<T> {
  if (!res.ok) throw await readError(res)
  return (await res.json()) as T
}

const send = (method: 'POST' | 'PUT', body: unknown): RequestInit => ({
  method,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

const base = '/api/staff/loyalty'

/**
 * Member Lookup, Loyalty Rules, Award Release and the Lounge Desk over the Feature 11 staff routes.
 */
export function createHttpStaffLoyaltyApi(fetchWithAuth: FetchWithAuth): StaffLoyaltyApi {
  const get = async <T>(path: string) => json<T>(await fetchWithAuth(`${base}${path}`))

  return {
    async getRules() {
      const [tiers, benefits, earnRules, settings] = await Promise.all([
        get<TierRule[]>('/tier-rules'),
        get<ApiTier[]>('/tier-benefits'),
        get<EarnRuleRow[]>('/earn-rules'),
        get<LoyaltySettings>('/settings'),
      ])
      const byCode = Object.fromEntries(benefits.map((t) => [t.code, fromApi(t.benefits)])) as Record<TierCode, TierBenefits>
      return { tiers, benefits: byCode, earnRules, settings }
    },

    updateTier: async (code, patch) => json<TierRule>(await fetchWithAuth(`${base}/tier-rules/${code}`, send('PUT', patch))),

    updateTierBenefits: async (code, benefits) =>
      fromApi(await json<ApiBenefits>(await fetchWithAuth(`${base}/tier-benefits/${code}`, send('PUT', toApi(benefits))))),

    setEarnMultiplier: async (fareClassId, multiplier) =>
      json<EarnRuleRow>(await fetchWithAuth(`${base}/earn-rules/${encodeURIComponent(fareClassId)}`, send('PUT', { multiplier }))),

    // One PUT per changed key, so the audit log shows only what was changed.
    async updateSettings(next) {
      let current = await get<LoyaltySettings>('/settings')
      for (const field of Object.keys(SETTING_KEYS) as (keyof LoyaltySettings)[]) {
        if (next[field] === current[field]) continue
        current = await json<LoyaltySettings>(
          await fetchWithAuth(`${base}/settings/${SETTING_KEYS[field]}`, send('PUT', { value: next[field] })),
        )
      }
      return current
    },

    searchMembers: (query) => get<MemberListItem[]>(`/members?q=${encodeURIComponent(query.trim())}`),

    getMember: (id) => get<MemberDetail>(`/members/${encodeURIComponent(id)}`),

    adjustMiles: async (id, miles, reason) =>
      json<MemberDetail>(await fetchWithAuth(`${base}/members/${encodeURIComponent(id)}/adjustments`, send('POST', { miles, reason }))),

    // Whole days in UTC, the same days the page prints (formatDate).
    getAwardFlights: (from, to, page) =>
      get<AwardFlightPage>(
        `/awards?from=${encodeURIComponent(`${from}T00:00:00.000Z`)}&to=${encodeURIComponent(`${to}T23:59:59.999Z`)}&page=${page}`,
      ),

    // Changing a release is a PUT; a cabin with no release yet answers 404 AWARD_NOT_RELEASED, and then the first
    // release is a POST. Both answer the updated flight.
    async saveRelease(flightId, cabin, released, milesCost) {
      const body = { seats: released, milesCost }
      const res = await fetchWithAuth(`${base}/awards/${encodeURIComponent(flightId)}/${encodeURIComponent(cabin)}`, send('PUT', body))
      if (res.status === 404) {
        const code = (
          (await res
            .clone()
            .json()
            .catch(() => null)) as { error?: { code?: string } } | null
        )?.error?.code
        if (code === 'AWARD_NOT_RELEASED')
          return json<AwardFlight>(await fetchWithAuth(`${base}/awards`, send('POST', { flightId, cabin, ...body })))
      }
      return json<AwardFlight>(res)
    },

    // A refusal (tier, ticket, guests, already visited) is a 200 with the reason; only "nothing matches" is an error.
    checkInLounge: async (query, guests) =>
      json<LoungeResult>(await fetchWithAuth(`${base}/lounge-visits`, send('POST', { query: query.trim(), guests }))),

    getLoungeVisits: () => get<LoungeVisit[]>('/lounge-visits'),
  }
}
