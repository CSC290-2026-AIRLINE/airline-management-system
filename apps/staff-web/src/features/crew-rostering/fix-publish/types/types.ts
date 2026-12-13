/**
 * Domain model for the `fix-publish` feature — wizard step 3.
 *
 * Step 2 hands over a roster that still breaks rules. This page owns what an operator
 * does about each open item: swap a crew member in, or close a company-rule break in
 * writing. Every shape here is what `/api/crew-rostering/fix-publish` sends, in the F8
 * schema's own vocabulary: seats are `crew.role` and codes are `rule_break.rule`.
 *
 * A sick call is not a rule. Taking somebody off leaves a seat empty, which the backend
 * reports as `NO_LEGAL_CREW` (or `POLICE_MIN`); `removed` says who came off.
 */
import type { NotCrewedPairing } from '../../shared/not-crewed-note'
import type {
  IsoInstant,
  LegCrew,
  RosterCrewMember,
  RosterRuleCode,
  RosterRun,
  RuleLimits,
  RuleSeverity,
  SeatRole,
} from '../../assign-crew/types/types'

export type { IsoInstant, RosterRuleCode, RuleLimits, RuleSeverity }

/** A crew member as the roster and the picker print them. */
export type CrewMember = RosterCrewMember
export type CrewRole = SeatRole
/** One leg and who is on it. */
export type LegAssignment = LegCrew

/** How an item was closed. Both close it; only one of them needs paperwork. */
export type ResolutionKind = 'fixed' | 'overridden'

/**
 * A closed item.
 *
 * `summary` is the green line in the left list and `short` is the cell in the closed
 * table — the list explains the change, the table just names it. The reason is what the
 * audit log in Feature 15 keeps.
 */
export interface Resolution {
  kind: ResolutionKind
  /** `S. Prasert replaced A. Wongsa on P-103 · FD620` */
  summary: string
  /** `captain swapped`, `police added`, `reason logged`. */
  short: string
  /** Set when `kind === 'overridden'`. */
  reason?: string
  /** The green sentence inside the panel. */
  banner: string
}

/** One pass or fail in the replacement picker, e.g. `Rest 12 h` or `Would exceed 100 h`. */
export interface CandidateCheck {
  label: string
  ok: boolean
  /** Why it failed, printed under the card. */
  reason?: string
}

/** One crew member who could take a seat, with everything the operator needs to judge them. */
export interface ReplacementCandidate {
  member: CrewMember
  checks: CandidateCheck[]
  /** False when any check failed; the card still renders so the reason is visible. */
  allowed: boolean
}

/** The seat an item needs filled, and the candidates for it. */
export interface ReplacementSet {
  /** `2 legal police officers available`, or `0 legal captains available`. */
  availableLabel: string
  /** How many of the candidates may be selected. */
  allowedCount: number
  /** Seats this break is short. More than 1 means several people can be added in one go. */
  seatsToFill: number
  instruction: string
  /** What to say when nobody can be added. */
  blockedNote?: string
  candidates: ReplacementCandidate[]
}

/** A row in the "what the roster has now" table under the panel. */
export interface RosterFact {
  label: string
  value: string
  /** Red, used for the figures that are the reason the item exists. */
  danger?: boolean
}

/** Whoever came off a live roster, and why. */
export interface RemovedMember {
  name: string
  role: CrewRole
  reason: string
}

/** An item on the page: one `rule_break` row, with its sentences already written. */
export interface FixBreak {
  /** `rule_break.id`. */
  id: string
  code: RosterRuleCode
  /** The panel heading: the code, or `SICK CALL` for a seat somebody came off. */
  title: string
  severity: RuleSeverity
  /** Numbering in the left list, in flight order (departure, then pairing). */
  position: number
  pairingId: string
  /** `P-101`. */
  pairingCode: string
  /** `pairing_leg.id`, which `LegAssignment.leg.legId` matches. */
  legId: string
  /** Every leg the item covers: one, or each short leg of a pairing for an empty seat (one crew flies the whole pairing). */
  legIds: readonly string[]
  /** The flight, or `XX748 + XX758` for an item over several legs. */
  flightNumber: string
  /** The flights to open in Flight Scheduling: the item's legs, or every flight of a duty that runs too long. */
  flights?: readonly { flightId: string; flightNumber: string }[]
  /** `P-102 · FD511 BKK ➔ ICN` */
  context: string
  /** The red box: why the roster is not legal yet. */
  explanation: string
  requiredAction: string
  /** The one line the left list prints under the title. */
  shortDetail: string
  seatRole: CrewRole | null
  subjectId?: string
  /** Set on a seat somebody came off. */
  removed?: RemovedMember
  facts: readonly RosterFact[]
  /** Present only while the item is open. */
  replacement?: ReplacementSet
  resolution?: Resolution
  /** The run is a draft and another pairing is crewed, so this item's pairing can wait for the next round. */
  canMoveToNextRound: boolean
}

/** The published roster's state machine. Draft is what the wizard arrives in. */
export type RosterStatus = 'draft' | 'published'

/** The strip across the page. */
export interface PageBanner {
  tone: 'success' | 'warning' | 'info'
  text: string
  /** The shorter sentence a phone shows, when the full one is too long for it. */
  shortText?: string
}

/** One pairing's row in the publish-checks table. */
export interface PublishCheck {
  /** `P-101`. */
  pairingId: string
  dateLabel: string
  base: string
  /** `BKK → ICN → BKK · FD511 has no captain (NO_LEGAL_CREW)` */
  detail: string
  /** `Published ✓`, `Ready to publish`, `Not covered`. */
  status: string
  tone: 'good' | 'bad'
}

export interface RunInfo extends RosterRun {
  publishedAt: string | null
}

/** Everything the page shows, as `GET /state` and every edit return it. */
export interface FixPublishData {
  rosterRun: RunInfo | null
  assignments: LegAssignment[]
  breaks: FixBreak[]
  publishChecks: PublishCheck[]
  /** Legs with a seat nobody has filled yet. */
  uncoveredLegIds: string[]
  limits: RuleLimits | null
  /** Pairings of this window still waiting in a newer draft run: what the publish left for the next round. */
  remainingPairings: number
  /** Before publishing: pairings nobody is on, which publishing moves to a new draft run. */
  notCrewed: NotCrewedPairing[]
  /** What Flight Scheduling (Feature 2) changed on this roster's flights after they were paired, newest first. */
  flightChanges: FlightChange[]
  /** Flights Feature 2 cancelled that came off this roster's pairings, newest first. */
  cancellations?: Cancellation[]
}

/** A cancelled flight taken off a pairing of the roster, as the system logged it. */
export interface Cancellation {
  occurredAt: string
  /** `XX791 cancelled by Flight Scheduling, so pairing P-188 could no longer return to base and was taken out …` */
  summary: string
  /** The pairing was taken out: its other flights wait in Build pairings to be paired and crewed again. */
  pairingRemoved: boolean
}

/** One Feature 2 change to a flight of the roster. A break on the same leg may be its result. */
export interface FlightChange {
  /** `pairing_leg.id`, which `FixBreak.legId` matches. */
  legId: string
  /** The flight's id, to open it in Flight Scheduling. */
  flightId: string
  /** `P-101`. */
  pairingCode: string
  flightNumber: string
  /** `YYYY-MM-DD`. */
  serviceDate: string
  type: 'delayed' | 'rescheduled' | 'aircraft_changed' | 'diverted' | 'cancelled'
  delayMinutes: number | null
  newDepAt: string | null
  newDestination: string | null
  fromAircraft: string | null
  toAircraft: string | null
  reasonCode: string | null
  occurredAt: string
}

/** What an edit answers: the sentence for the panel, whether the item closed, and the new state. */
export interface FixOutcome {
  banner: string
  closed: boolean
  state: FixPublishData
}

/** One published roster run, as the history page lists it. */
export interface PublishedRunSummary {
  id: string
  base: string
  dateFrom: string
  dateTo: string
  /** When it went live, by the simulation clock. */
  publishedAt: string | null
  pairings: number
  legs: number
  /** Breaks closed by a swap, closed by a written override, and still open. */
  fixed: number
  overridden: number
  open: number
}
