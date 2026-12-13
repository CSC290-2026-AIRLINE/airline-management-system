export interface EnvConfig {
  DATABASE_URL: string
  PORT: number
  NODE_ENV: string
  ACCESS_TOKEN_SECRET: string
  ACCESS_TOKEN_TTL_SECONDS: number
  REFRESH_TOKEN_TTL_DAYS: number
  CLERK_SECRET_KEY_CUSTOMER: string
  CLERK_SECRET_KEY_STAFF: string
  /** Feature 5's payment provider. `fake` (the default) needs no Stripe account or webhook tunnel. */
  PAYMENT_PROVIDER: 'fake' | 'stripe'
  /** Stripe test-mode secret key (`sk_test_...`); required only when PAYMENT_PROVIDER is `stripe`. */
  STRIPE_SECRET_KEY: string
  /** Stripe webhook signing secret (`whsec_...`); required only when PAYMENT_PROVIDER is `stripe`. */
  STRIPE_WEBHOOK_SECRET: string
  /**
   * Feature 5's development test tools: a payment sandbox and sample crew data (`modules/payments-dev-tools`). Off by
   * default, and refused when NODE_ENV is `production`.
   * TODO(F5-dev): delete this setting with the dev tools before the PR merges.
   */
  PAYMENT_DEV_TOOLS: boolean
  /** Lets a browser GET run `src/db/seed.ts` through `GET /api/dev/seed` (`modules/dev-seed`). Off by default. */
  DEV_SEED_ENABLED: boolean
  /** Optional secret `?token=` for the seed route. When set, requests without it get 404. */
  DEV_SEED_TOKEN: string
  S3_ENDPOINT?: string
  S3_ACCESS_KEY?: string
  S3_SECRET_KEY?: string
  // Optional. When set, every F12 timestamp uses this fixed point in
  // time so the seed data (relative to "now") is deterministic across
  // runs. The /api/staff routes read this via SystemClock.
  SIMULATION_NOW_ISO?: string
  // Optional. The F12 scheduled job (catering order generation, order
  // expiry, batch write-off). Set F12_SCHEDULER_ENABLED to "false" to
  // switch it off; the interval is in seconds.
  F12_SCHEDULER_ENABLED?: boolean
  F12_SCHEDULER_INTERVAL_SECONDS?: number
  // Optional. The shared key of the read-only integration routes (`/api/integrations/*`, `modules/integrations`),
  // sent as the X-API-Key header. Unset means those routes refuse every request.
  INTEGRATION_API_KEY?: string
  // Optional. Express's `trust proxy` setting, for when the backend runs behind a reverse proxy: a hop count ("1") or
  // the proxy addresses ("loopback", "10.0.0.0/8"). The integration rate limit then counts each client on its own.
  // Unset means no proxy is trusted. "true" is refused: it trusts any X-Forwarded-For, which a caller can make up.
  TRUST_PROXY?: number | string
}

const PAYMENT_PROVIDERS = ['fake', 'stripe'] as const

const REQUIRED_KEYS = [
  'DATABASE_URL',
  'PORT',
  'NODE_ENV',
  'ACCESS_TOKEN_SECRET',
  'ACCESS_TOKEN_TTL_SECONDS',
  'REFRESH_TOKEN_TTL_DAYS',
  'CLERK_SECRET_KEY_CUSTOMER',
  'CLERK_SECRET_KEY_STAFF',
] as const

export function validateEnv(rawConfig: Record<string, string | undefined>): EnvConfig {
  const missing = REQUIRED_KEYS.filter((key) => !rawConfig[key])
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}`)
  }

  const paymentProvider = rawConfig.PAYMENT_PROVIDER || 'fake'
  if (!(PAYMENT_PROVIDERS as readonly string[]).includes(paymentProvider)) {
    throw new Error(`PAYMENT_PROVIDER must be one of: ${PAYMENT_PROVIDERS.join(', ')}`)
  }
  if (paymentProvider === 'stripe') {
    const missingStripe = (['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET'] as const).filter((key) => !rawConfig[key])
    if (missingStripe.length > 0) {
      throw new Error(`PAYMENT_PROVIDER=stripe needs: ${missingStripe.join(', ')}`)
    }
    // Test mode only: a live key must never reach this app.
    if (!String(rawConfig.STRIPE_SECRET_KEY).startsWith('sk_test_')) {
      throw new Error('STRIPE_SECRET_KEY must be a test-mode key (sk_test_...)')
    }
  }

  const devTools = String(rawConfig.PAYMENT_DEV_TOOLS ?? '').toLowerCase() === 'true'
  if (devTools && rawConfig.NODE_ENV === 'production') {
    throw new Error('PAYMENT_DEV_TOOLS must not be on when NODE_ENV is production')
  }

  const devSeed = String(rawConfig.DEV_SEED_ENABLED ?? '').toLowerCase() === 'true'
  const devSeedToken = String(rawConfig.DEV_SEED_TOKEN ?? '')

  const trustProxy = parseTrustProxy(rawConfig.TRUST_PROXY)

  const storageValues = [rawConfig.S3_ENDPOINT, rawConfig.S3_ACCESS_KEY, rawConfig.S3_SECRET_KEY]
  const hasPartialStorageConfig = storageValues.some(Boolean) && !storageValues.every(Boolean)
  if (hasPartialStorageConfig) {
    throw new Error('S3_ENDPOINT, S3_ACCESS_KEY, and S3_SECRET_KEY must be configured together')
  }
  if (rawConfig.S3_ENDPOINT) {
    let endpoint: URL
    try {
      endpoint = new URL(rawConfig.S3_ENDPOINT)
    } catch {
      throw new Error('S3_ENDPOINT must be a valid HTTP or HTTPS URL')
    }
    if (!['http:', 'https:'].includes(endpoint.protocol)) {
      throw new Error('S3_ENDPOINT must be a valid HTTP or HTTPS URL')
    }
  }

  return {
    DATABASE_URL: String(rawConfig.DATABASE_URL),
    PORT: Number(rawConfig.PORT),
    NODE_ENV: String(rawConfig.NODE_ENV),
    ACCESS_TOKEN_SECRET: String(rawConfig.ACCESS_TOKEN_SECRET),
    ACCESS_TOKEN_TTL_SECONDS: Number(rawConfig.ACCESS_TOKEN_TTL_SECONDS),
    REFRESH_TOKEN_TTL_DAYS: Number(rawConfig.REFRESH_TOKEN_TTL_DAYS),
    CLERK_SECRET_KEY_CUSTOMER: String(rawConfig.CLERK_SECRET_KEY_CUSTOMER),
    CLERK_SECRET_KEY_STAFF: String(rawConfig.CLERK_SECRET_KEY_STAFF),
    PAYMENT_PROVIDER: paymentProvider as EnvConfig['PAYMENT_PROVIDER'],
    STRIPE_SECRET_KEY: rawConfig.STRIPE_SECRET_KEY ?? '',
    STRIPE_WEBHOOK_SECRET: rawConfig.STRIPE_WEBHOOK_SECRET ?? '',
    PAYMENT_DEV_TOOLS: devTools,
    DEV_SEED_ENABLED: devSeed,
    DEV_SEED_TOKEN: devSeedToken,
    ...(rawConfig.S3_ENDPOINT
      ? {
          S3_ENDPOINT: rawConfig.S3_ENDPOINT,
          S3_ACCESS_KEY: rawConfig.S3_ACCESS_KEY,
          S3_SECRET_KEY: rawConfig.S3_SECRET_KEY,
        }
      : {}),
    SIMULATION_NOW_ISO: rawConfig.SIMULATION_NOW_ISO ? String(rawConfig.SIMULATION_NOW_ISO) : undefined,
    F12_SCHEDULER_ENABLED: parseBoolean(rawConfig.F12_SCHEDULER_ENABLED),
    F12_SCHEDULER_INTERVAL_SECONDS: parsePositiveNumber(rawConfig.F12_SCHEDULER_INTERVAL_SECONDS),
    INTEGRATION_API_KEY: rawConfig.INTEGRATION_API_KEY?.trim() || undefined,
    TRUST_PROXY: trustProxy,
  }
}

// A hop count or a list of proxy addresses; absent, "false" or "0" means no proxy is trusted.
function parseTrustProxy(raw: string | undefined): number | string | undefined {
  const value = raw?.trim() ?? ''
  if (value === '' || value === 'false' || value === '0') return undefined
  if (value === 'true') throw new Error('TRUST_PROXY must be a hop count or proxy addresses, not "true"')
  return /^\d+$/.test(value) ? Number(value) : value
}

// An optional boolean: absent means "the default".
function parseBoolean(raw: string | undefined): boolean | undefined {
  if (raw === undefined || raw === '') return undefined
  return raw !== 'false' && raw !== '0'
}

// An optional positive number: absent or invalid means "the default".
function parsePositiveNumber(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') return undefined
  const parsed = Number(raw)
  if (!Number.isFinite(parsed) || parsed <= 0) return undefined
  return parsed
}
