// Jest entry point for the Feature 10 PostgreSQL runners next to this file (`*.integration-spec.ts`).
//
// The runners are tsx scripts: they load the generated Prisma client and ESM-only packages that this Jest setup cannot
// load, so each one runs in its own tsx process, one after another (they share one test database). The suite is skipped
// unless FEATURE10_TEST_DATABASE_URL names the isolated test database described in the runners; CI has no database.

import { spawn } from 'node:child_process'
import path from 'node:path'

const RUNNERS = [
  'feature10-airport-pickup-handover.integration-spec.ts',
  'feature10-cancellation-dispatch.integration-spec.ts',
  'feature10-manual-match-two-staff.integration-spec.ts',
  'feature10-recovery-handover.integration-spec.ts',
  'feature10-settings-locking.integration-spec.ts',
]

const BACKEND_DIR = path.resolve(__dirname, '..', '..', '..', '..')

function runWithTsx(runner: string): Promise<number | null> {
  const tsxCli = require.resolve('tsx/cli', { paths: [BACKEND_DIR] })
  const child = spawn(process.execPath, [tsxCli, '-r', 'tsconfig-paths/register', path.join(__dirname, runner)], {
    cwd: BACKEND_DIR,
    env: process.env,
    stdio: 'inherit',
  })
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', resolve)
  })
}

const describeWithTestDatabase = process.env.FEATURE10_TEST_DATABASE_URL ? describe : describe.skip

describeWithTestDatabase('Feature 10 PostgreSQL integration runners', () => {
  it.each(RUNNERS)(
    '%s passes',
    async (runner) => {
      expect(await runWithTsx(runner)).toBe(0)
    },
    10 * 60_000,
  )
})
