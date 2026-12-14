import { MAX_SESSION_MINUTES, RobotSessionSweeper } from './robot-session-sweeper'

jest.mock('@backend/db/db.service', () => ({ DbService: class {} }))

const NOW = new Date('2026-12-13T03:00:00Z')

function setup(closed = 2) {
  const executeRaw = jest.fn().mockResolvedValue(closed)
  const db = { $executeRaw: (strings: TemplateStringsArray, ...values: unknown[]) => executeRaw(strings.join('?'), values) }
  return { sweeper: new RobotSessionSweeper(db as never, { now: () => NOW } as never), executeRaw }
}

describe('RobotSessionSweeper', () => {
  it('ends the open sessions that started before the cutoff, MAX_SESSION_MINUTES after they started, and says how many', async () => {
    const { sweeper, executeRaw } = setup(2)

    await expect(sweeper.closeAbandoned()).resolves.toBe(2)

    const [text, values] = executeRaw.mock.calls[0] as [string, unknown[]]
    expect(text).toContain('ended_at IS NULL')
    expect(text).toContain('started_at + make_interval')
    expect(values[0]).toBe(MAX_SESSION_MINUTES)
    expect((values[1] as Date).toISOString()).toBe(new Date(NOW.getTime() - MAX_SESSION_MINUTES * 60_000).toISOString())
  })

  it('answers 0 when nothing was open', async () => {
    const { sweeper } = setup(0)

    await expect(sweeper.closeAbandoned()).resolves.toBe(0)
  })

  it('sweeps once on start and stops its timer on shutdown', async () => {
    const { sweeper, executeRaw } = setup(0)

    sweeper.onModuleInit()
    await Promise.resolve()
    expect(executeRaw).toHaveBeenCalledTimes(1)
    sweeper.onModuleDestroy()
  })
})
