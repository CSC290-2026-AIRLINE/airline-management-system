import { buildChains, type ChainFlight, type ChainRules } from './chain-builder'

const HOUR = 3_600_000
const at = (hour: number) => new Date(Date.UTC(2026, 8, 15) + hour * HOUR)

function flight(id: string, origin: string, destination: string, dep: number, arr: number, model = 'A320'): ChainFlight {
  return { id, dep_at: at(dep), arr_at: at(arr), route: { origin, destination }, aircraft: { aircraft_type: { model } } }
}

/** Closed at base is the only check, unless a test passes its own. */
function rules(overrides: Partial<ChainRules<ChainFlight>> = {}): ChainRules<ChainFlight> {
  return {
    base: 'BKK',
    minConnectionMinutes: 60,
    withinSpan: () => true,
    isLegal: (chain) => chain[0].route.origin === 'BKK' && chain[chain.length - 1].route.destination === 'BKK',
    canGrow: () => true,
    ...overrides,
  }
}

const ids = (chains: ChainFlight[][]) => chains.map((chain) => chain.map((item) => item.id))

describe('buildChains', () => {
  const outbound = flight('out', 'BKK', 'NRT', 0, 6)
  const home = flight('home', 'NRT', 'BKK', 8, 14)
  const onward = flight('onward', 'NRT', 'ICN', 8, 12)

  it('closes a chain back at base', () => {
    expect(ids(buildChains([outbound, home], rules()))).toEqual([['out', 'home']])
  })

  it('goes home rather than onward when going onward never closes', () => {
    expect(ids(buildChains([outbound, home, onward], rules()))).toEqual([['out', 'home']])
  })

  it('follows a longer route when that is the only way back', () => {
    const icnHome = flight('icn-home', 'ICN', 'BKK', 14, 19)
    expect(ids(buildChains([outbound, onward, icnHome], rules()))).toEqual([['out', 'onward', 'icn-home']])
  })

  it('finds the day trip even when an earlier connection opens more multi-day returns than the search keeps', () => {
    const toIcn = flight('to-icn', 'NRT', 'ICN', 7, 9)
    // 30 next-day returns from ICN, all reached through the connection that leaves before the direct return home.
    const icnReturns = Array.from({ length: 30 }, (_, index) => flight(`icn-${index}`, 'ICN', 'BKK', 30 + index, 35 + index))
    expect(ids(buildChains([outbound, toIcn, home, ...icnReturns], rules()))[0]).toEqual(['out', 'home'])
  })

  it('still offers a seed that cannot close, as far as its flights go, so it shows as Invalid', () => {
    expect(ids(buildChains([outbound, onward], rules()))).toEqual([['out', 'onward']])
  })

  it('respects the minimum connection time and the pairing-length limit', () => {
    const tight = flight('tight', 'NRT', 'BKK', 6.5, 12)
    expect(ids(buildChains([outbound, tight], rules()))).toEqual([['out']])
    expect(ids(buildChains([outbound, home], rules({ withinSpan: () => false })))).toEqual([['out']])
  })

  it('only follows a flight with a flight on the same aircraft model', () => {
    const otherType = flight('atr', 'NRT', 'BKK', 8, 14, 'ATR 72-600')
    expect(ids(buildChains([outbound, otherType], rules()))).toEqual([['out']])
    expect(ids(buildChains([outbound, otherType, home], rules()))).toEqual([['out', 'home']])
  })

  it('never proposes a closed chain that fails a check while a legal one exists', () => {
    // Duty too long for the early return: only the later one is legal.
    const early = flight('early', 'NRT', 'BKK', 8, 14)
    const late = flight('late', 'NRT', 'BKK', 30, 36)
    const legal = (chain: readonly ChainFlight[]) => rules().isLegal(chain) && !chain.some((item) => item.id === 'early')
    expect(ids(buildChains([outbound, early, late], rules({ isLegal: legal })))).toEqual([['out', 'late']])
  })

  it('stops following a chain that can no longer pass, and keeps it short when shown Invalid', () => {
    const canGrow = (chain: readonly ChainFlight[]) => chain.length < 2
    expect(ids(buildChains([outbound, onward, flight('icn-home', 'ICN', 'BKK', 14, 19)], rules({ canGrow })))).toEqual([['out']])
  })

  it('pairs each outbound with its own day, so no return is spent on the wrong day', () => {
    // Day trips on three days: any outbound may take any later return, but only same-day pairs leave nobody stranded.
    const flights = [0, 1, 2].flatMap((day) => [
      flight(`out${day}`, 'BKK', 'SIN', day * 24 + 1, day * 24 + 4),
      flight(`back${day}`, 'SIN', 'BKK', day * 24 + 10, day * 24 + 13),
    ])
    expect(ids(buildChains(flights, rules()))).toEqual([
      ['out0', 'back0'],
      ['out1', 'back1'],
      ['out2', 'back2'],
    ])
  })

  it('serves the seed with the fewest ways home first, so both close', () => {
    // A can only use x; B can use x or y. Taking x for B first would strand A.
    const a = flight('a', 'BKK', 'NRT', 0, 6)
    const b = flight('b', 'BKK', 'NRT', 1, 7)
    const x = flight('x', 'NRT', 'BKK', 9, 15)
    const y = flight('y', 'NRT', 'BKK', 20, 26)
    const onlyX = (chain: readonly ChainFlight[]) =>
      rules().isLegal(chain) && !(chain[0].id === 'a' && chain.some((item) => item.id === 'y'))
    expect(ids(buildChains([a, b, x, y], rules({ isLegal: onlyX })))).toEqual([
      ['a', 'x'],
      ['b', 'y'],
    ])
  })

  it('uses every flight once, only starts chains at base, and lists them by first departure', () => {
    const flights = [outbound, home, onward, flight('later', 'BKK', 'CNX', 20, 22), flight('back', 'CNX', 'BKK', 24, 26)]
    const chains = buildChains(flights, rules())
    const used = chains.flat().map((item) => item.id)
    expect(new Set(used).size).toBe(used.length)
    expect(chains.every((chain) => chain[0].route.origin === 'BKK')).toBe(true)
    expect(ids(chains)).toEqual([
      ['out', 'home'],
      ['later', 'back'],
    ])
  })

  it('proposes the same chains for the same flights, in any input order', () => {
    const flights = [
      flight('a', 'BKK', 'NRT', 0, 6),
      flight('b', 'BKK', 'NRT', 1, 7),
      flight('c', 'BKK', 'NRT', 2, 8),
      flight('x', 'NRT', 'BKK', 9, 15),
      flight('y', 'NRT', 'BKK', 10, 16),
      flight('z', 'NRT', 'ICN', 10, 14),
    ]
    expect(ids(buildChains(flights, rules()))).toEqual(ids(buildChains([...flights].reverse(), rules())))
  })
})
