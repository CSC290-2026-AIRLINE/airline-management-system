import { validateEnv } from './env.validation'

const validEnv = {
  DATABASE_URL: 'postgresql://user:pass@localhost:5432/db',
  PORT: '8080',
  NODE_ENV: 'test',
  ACCESS_TOKEN_SECRET: 'test-secret',
  ACCESS_TOKEN_TTL_SECONDS: '900',
  REFRESH_TOKEN_TTL_DAYS: '30',
  CLERK_SECRET_KEY_CUSTOMER: 'sk_test_customer',
  CLERK_SECRET_KEY_STAFF: 'sk_test_staff',
}

describe('validateEnv', () => {
  it('converts numeric values to numbers', () => {
    const config = validateEnv(validEnv)

    expect(config.PORT).toBe(8080)
    expect(config.ACCESS_TOKEN_TTL_SECONDS).toBe(900)
    expect(config.REFRESH_TOKEN_TTL_DAYS).toBe(30)
  })

  it('allows local photo storage configuration when all S3 settings are supplied', () => {
    const config = validateEnv({
      ...validEnv,
      S3_ENDPOINT: 'http://localhost:8333',
      S3_ACCESS_KEY: 'local-access-key',
      S3_SECRET_KEY: 'local-secret-key',
    })

    expect(config.S3_ENDPOINT).toBe('http://localhost:8333')
    expect(config.S3_ACCESS_KEY).toBe('local-access-key')
    expect(config.S3_SECRET_KEY).toBe('local-secret-key')
  })

  it('keeps photo storage optional for existing no-photo workflows', () => {
    expect(validateEnv(validEnv).S3_ENDPOINT).toBeUndefined()
  })

  it('rejects partial or invalid S3 configuration', () => {
    expect(() => validateEnv({ ...validEnv, S3_ENDPOINT: 'http://localhost:8333' })).toThrow(
      'S3_ENDPOINT, S3_ACCESS_KEY, and S3_SECRET_KEY must be configured together',
    )
    expect(() => validateEnv({ ...validEnv, S3_ENDPOINT: 'ftp://localhost:8333', S3_ACCESS_KEY: 'a', S3_SECRET_KEY: 'b' })).toThrow(
      'S3_ENDPOINT must be a valid HTTP or HTTPS URL',
    )
  })

  it('throws and lists every missing variable', () => {
    const env = { ...validEnv, ACCESS_TOKEN_SECRET: undefined, CLERK_SECRET_KEY_STAFF: '' }

    expect(() => validateEnv(env)).toThrow('Missing required environment variable(s): ACCESS_TOKEN_SECRET, CLERK_SECRET_KEY_STAFF')
  })

  it('defaults PAYMENT_PROVIDER to fake and needs no Stripe keys', () => {
    const config = validateEnv(validEnv)

    expect(config.PAYMENT_PROVIDER).toBe('fake')
    expect(config.STRIPE_SECRET_KEY).toBe('')
  })

  it('rejects an unknown PAYMENT_PROVIDER', () => {
    expect(() => validateEnv({ ...validEnv, PAYMENT_PROVIDER: 'paypal' })).toThrow('PAYMENT_PROVIDER must be one of: fake, stripe')
  })

  it('needs both Stripe keys when PAYMENT_PROVIDER is stripe', () => {
    expect(() => validateEnv({ ...validEnv, PAYMENT_PROVIDER: 'stripe' })).toThrow(
      'PAYMENT_PROVIDER=stripe needs: STRIPE_SECRET_KEY, STRIPE_WEBHOOK_SECRET',
    )
  })

  // TODO(F5-dev): delete these two tests with the PAYMENT_DEV_TOOLS setting before the PR merges.
  it('keeps the payment dev tools off unless they are asked for', () => {
    expect(validateEnv(validEnv).PAYMENT_DEV_TOOLS).toBe(false)
    expect(validateEnv({ ...validEnv, PAYMENT_DEV_TOOLS: 'false' }).PAYMENT_DEV_TOOLS).toBe(false)
    expect(validateEnv({ ...validEnv, PAYMENT_DEV_TOOLS: 'TRUE' }).PAYMENT_DEV_TOOLS).toBe(true)
  })

  it('refuses the payment dev tools in production', () => {
    expect(() => validateEnv({ ...validEnv, NODE_ENV: 'production', PAYMENT_DEV_TOOLS: 'true' })).toThrow(
      'PAYMENT_DEV_TOOLS must not be on when NODE_ENV is production',
    )
    expect(validateEnv({ ...validEnv, NODE_ENV: 'production' }).PAYMENT_DEV_TOOLS).toBe(false)
  })

  it('keeps the seed route off unless it is asked for', () => {
    expect(validateEnv(validEnv).DEV_SEED_ENABLED).toBe(false)
    expect(validateEnv({ ...validEnv, DEV_SEED_ENABLED: 'true' }).DEV_SEED_ENABLED).toBe(true)
  })

  it('allows the seed route in production, with an optional token', () => {
    const production = { ...validEnv, NODE_ENV: 'production', DEV_SEED_ENABLED: 'true' }

    expect(validateEnv(production)).toMatchObject({ DEV_SEED_ENABLED: true, DEV_SEED_TOKEN: '' })
    expect(validateEnv({ ...production, DEV_SEED_TOKEN: 'secret' }).DEV_SEED_TOKEN).toBe('secret')
  })

  it('keeps the integration key optional, and trims it', () => {
    expect(validateEnv(validEnv).INTEGRATION_API_KEY).toBeUndefined()
    expect(validateEnv({ ...validEnv, INTEGRATION_API_KEY: '' }).INTEGRATION_API_KEY).toBeUndefined()
    expect(validateEnv({ ...validEnv, INTEGRATION_API_KEY: '  abc123  ' }).INTEGRATION_API_KEY).toBe('abc123')
  })

  it('reads TRUST_PROXY as a hop count or addresses, and refuses "true"', () => {
    expect(validateEnv(validEnv).TRUST_PROXY).toBeUndefined()
    expect(validateEnv({ ...validEnv, TRUST_PROXY: 'false' }).TRUST_PROXY).toBeUndefined()
    expect(validateEnv({ ...validEnv, TRUST_PROXY: '1' }).TRUST_PROXY).toBe(1)
    expect(validateEnv({ ...validEnv, TRUST_PROXY: ' loopback ' }).TRUST_PROXY).toBe('loopback')
    expect(() => validateEnv({ ...validEnv, TRUST_PROXY: 'true' })).toThrow('TRUST_PROXY')
  })

  it('refuses a live Stripe key', () => {
    const env = { ...validEnv, PAYMENT_PROVIDER: 'stripe', STRIPE_SECRET_KEY: 'sk_live_x', STRIPE_WEBHOOK_SECRET: 'whsec_x' }

    expect(() => validateEnv(env)).toThrow('STRIPE_SECRET_KEY must be a test-mode key (sk_test_...)')
  })
})
