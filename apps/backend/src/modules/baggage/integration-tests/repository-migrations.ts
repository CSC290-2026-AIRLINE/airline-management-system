import { readdirSync } from 'node:fs'
import { join } from 'node:path'

/** How many migrations the repository has, counted from the migration folders so the runners never go stale. */
export function repositoryMigrationCount(): number {
  const migrationsDir = join(__dirname, '..', '..', '..', 'db', 'prisma', 'migrations')
  return readdirSync(migrationsDir, { withFileTypes: true }).filter((entry) => entry.isDirectory()).length
}
