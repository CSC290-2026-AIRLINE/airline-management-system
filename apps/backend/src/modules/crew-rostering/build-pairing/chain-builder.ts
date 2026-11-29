/**
 * Builds the draft pairings out of the window's free flights.
 *
 * Pure on purpose: it reads no database, and the pairing checks come in as callbacks, so the search below can be tested
 * on its own. `BuildPairingService.generatePairings` feeds it the flights and the checks, and proposes what it returns.
 *
 * The aim is as many legal pairings as the flights allow, because a pairing that cannot close at base or breaks a limit is
 * work for Ops, and often work nobody can finish: the flight it needed went into another pairing.
 *
 *  · A chain starts at base and follows flights that leave where the last one landed, after the minimum connection,
 *    inside the pairing-length limit and on the seed's aircraft model (the same crew fly every leg and hold one fleet
 *    type). It ends when it is back at base.
 *  · For every seed, the search lists the chains that close at base and pass every check. The seed with the fewest such
 *    chains is served first, so a flight that is some seed's only way home is not spent on a seed that had others.
 *    Among a seed's chains the one home earliest wins, then the one with fewer legs: a day trip beats a three-day trip
 *    that would take another day's return.
 *  · A seed left with no legal chain is still proposed, as far as its flights go, and shows as Invalid with the check it
 *    fails. With the free flights there is no way to make it legal, so the page says what is missing.
 *
 * Every tie is broken by departure time and then flight id, so the same flights always give the same pairings.
 */
export interface ChainFlight {
  id: string
  dep_at: Date
  arr_at: Date
  route: { origin: string; destination: string }
  aircraft: { aircraft_type: { model: string } }
}

export interface ChainRules<F extends ChainFlight> {
  base: string
  minConnectionMinutes: number
  /** True when `flight` still fits inside the pairing-length limit of a pairing that started with `seed`. */
  withinSpan: (seed: F, flight: F) => boolean
  /** True when the chain, as it is, passes every pairing check, closing at base included. */
  isLegal: (chain: readonly F[]) => boolean
  /**
   * True when every check except "closes at base" passes. Adding a flight never shortens a duty, a day count or a
   * flight count, so a chain that fails one of those can be dropped without trying what could follow it.
   */
  canGrow: (chain: readonly F[]) => boolean
}

/** Longest chain the search tries: 4 flights a duty for 3 days, with room to spare. */
const MAX_LEGS = 16

/**
 * Chains kept per seed. Enough to choose from; the search stops looking once it has these. The search grows the chain that
 * lands soonest first, so the ones kept are the ones home earliest, not whichever a deep branch reached first.
 */
const MAX_OPTIONS = 24

/** Chains visited per seed, so a window with many connections stays quick. */
const SEARCH_BUDGET = 4_000

const byTime = (a: ChainFlight, b: ChainFlight): number => a.dep_at.getTime() - b.dep_at.getTime() || a.id.localeCompare(b.id)

export function buildChains<F extends ChainFlight>(free: readonly F[], rules: ChainRules<F>): F[][] {
  const flights = [...free].sort(byTime)
  const from = new Map<string, F[]>()
  for (const flight of flights) {
    const list = from.get(flight.route.origin) ?? []
    list.push(flight)
    from.set(flight.route.origin, list)
  }

  const next = (chain: readonly F[], used: ReadonlySet<string>): F[] => {
    const seed = chain[0]
    const last = chain[chain.length - 1]
    const ready = last.arr_at.getTime() + rules.minConnectionMinutes * 60_000
    return (from.get(last.route.destination) ?? []).filter(
      (flight) =>
        !used.has(flight.id) &&
        !chain.includes(flight) &&
        flight.aircraft.aircraft_type.model === seed.aircraft.aircraft_type.model &&
        flight.dep_at.getTime() >= ready &&
        rules.withinSpan(seed, flight),
    )
  }

  /**
   * The legal chains from `seed` over flights nobody has yet, best first. Best-first by `better`: a chain only lands later as it
   * grows, so chains are closed in the order they get home, and a day trip is found before the three-day trips behind it.
   */
  const legalChains = (seed: F, used: ReadonlySet<string>): F[][] => {
    const found: F[][] = []
    const open = new ChainQueue<F>()
    open.push([seed])
    for (let visited = 0; visited < SEARCH_BUDGET && found.length < MAX_OPTIONS; visited += 1) {
      const chain = open.pop()
      if (!chain) break
      if (chain[chain.length - 1].route.destination === rules.base) {
        if (rules.isLegal(chain)) found.push(chain)
        continue
      }
      if (chain.length >= MAX_LEGS || !rules.canGrow(chain)) continue
      for (const flight of next(chain, used)) open.push([...chain, flight])
    }
    return found.sort(better)
  }

  const seeds = flights.filter((flight) => flight.route.origin === rules.base)
  const used = new Set<string>()
  const chains: F[][] = []
  const options = new Map(seeds.map((seed) => [seed.id, legalChains(seed, used)]))

  for (;;) {
    let pick: { seed: F; chain: F[]; count: number } | null = null
    for (const seed of seeds) {
      if (used.has(seed.id)) continue
      let open = (options.get(seed.id) ?? []).filter((chain) => chain.every((flight) => !used.has(flight.id)))
      // Every chain listed earlier lost a flight, but another may still close over what is left.
      if (open.length === 0 && (options.get(seed.id)?.length ?? 0) > 0) {
        open = legalChains(seed, used)
        options.set(seed.id, open)
      }
      if (open.length === 0) continue
      if (!pick || open.length < pick.count || (open.length === pick.count && byTime(seed, pick.seed) < 0)) {
        pick = { seed, chain: open[0], count: open.length }
      }
    }
    if (!pick) break
    for (const flight of pick.chain) used.add(flight.id)
    chains.push(pick.chain)
  }

  // Seeds with no legal chain: follow the earliest flight that can come next, home first, so the Invalid pairing shows how far
  // the flights go and which check it fails.
  for (const seed of seeds) {
    if (used.has(seed.id)) continue
    const chain = [seed]
    used.add(seed.id)
    while (chain.length < MAX_LEGS && chain[chain.length - 1].route.destination !== rules.base) {
      const options = next(chain, used)
      const step = options.find((flight) => flight.route.destination === rules.base) ?? options[0]
      if (!step || !rules.canGrow([...chain, step])) break
      chain.push(step)
      used.add(step.id)
    }
    chains.push(chain)
  }

  // Listed by first departure, so the pairing codes still read in time order.
  return chains.sort((a, b) => byTime(a[0], b[0]))
}

/** A binary min-heap of chains ordered by `better`, for the best-first search. */
class ChainQueue<F extends ChainFlight> {
  private readonly items: F[][] = []

  push(chain: F[]): void {
    const items = this.items
    items.push(chain)
    for (let index = items.length - 1; index > 0;) {
      const parent = (index - 1) >> 1
      if (better(items[index], items[parent]) >= 0) break
      ;[items[index], items[parent]] = [items[parent], items[index]]
      index = parent
    }
  }

  pop(): F[] | undefined {
    const items = this.items
    const top = items[0]
    const last = items.pop()
    if (items.length === 0 || !last) return top
    items[0] = last
    for (let index = 0; ;) {
      const left = index * 2 + 1
      const right = left + 1
      let least = index
      if (left < items.length && better(items[left], items[least]) < 0) least = left
      if (right < items.length && better(items[right], items[least]) < 0) least = right
      if (least === index) break
      ;[items[index], items[least]] = [items[least], items[index]]
      index = least
    }
    return top
  }
}

/** Home earliest first, then fewer legs, then the earlier flights. On a chain still growing, "home" is where it last landed. */
function better(a: readonly ChainFlight[], b: readonly ChainFlight[]): number {
  const home = a[a.length - 1].arr_at.getTime() - b[b.length - 1].arr_at.getTime()
  if (home !== 0) return home
  if (a.length !== b.length) return a.length - b.length
  for (let index = 0; index < a.length; index += 1) {
    const order = byTime(a[index], b[index])
    if (order !== 0) return order
  }
  return 0
}
