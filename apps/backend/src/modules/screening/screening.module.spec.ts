import { Global, Module } from '@nestjs/common'
import { Test } from '@nestjs/testing'
import { DbService } from '@backend/db/db.service'
import { SimulationClock } from '@backend/modules/admin-console/simulation-clock'
import { ScreeningClock } from './screening.context'
import { ScreeningModule } from './screening.module'

// DbService pulls in the ESM-only Prisma client. The spec never talks to a real database.
jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

/** Stands in for the global DbModule. */
@Global()
@Module({ providers: [{ provide: DbService, useValue: {} }], exports: [DbService] })
class FakeDbModule {}

describe('ScreeningModule', () => {
  it('binds ScreeningClock to the one shared SimulationClock', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [FakeDbModule, ScreeningModule] }).compile()

    expect(moduleRef.get(ScreeningClock)).toBe(moduleRef.get(SimulationClock))
    await moduleRef.close()
  })
})
