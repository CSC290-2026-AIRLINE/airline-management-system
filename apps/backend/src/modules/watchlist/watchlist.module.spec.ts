import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { DbService } from '@backend/db/db.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { WatchlistClock } from './watchlist.clock'
import { WatchlistModule } from './watchlist.module'

// DbService pulls in the ESM-only Prisma client. The spec never talks to a real database.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

/** Stands in for the global DbModule. */
@Global()
@Module({ providers: [{ provide: DbService, useValue: {} }], exports: [DbService] })
class FakeDbModule {}

describe('WatchlistModule', () => {
  it('binds WatchlistClock to the one shared SimulationClock', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [FakeDbModule, WatchlistModule] }).compile()

    expect(moduleRef.get(WatchlistClock)).toBe(moduleRef.get(SimulationClock))
    await moduleRef.close()
  })
})
