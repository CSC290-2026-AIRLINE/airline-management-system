/**
 * Fix & Publish — step 3 of the roster run wizard.
 *
 * Page composition only, the same split as step 2: selection and results live in
 * `use-fix-publish`, which talks to `/api/crew-rostering/fix-publish`. The backend
 * writes every sentence and decides who may take a seat; the styles are in the shared
 * `tokens.css`.
 *
 * The layout is a two-column workspace above `xl` — breaks on the left, the fix for
 * the selected break on the right — because fixing is a loop between the two and making
 * either one scroll away breaks it. Below `xl` they stack and the primary action moves
 * into a fixed bottom bar.
 */
import { useState } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { RosterRunBadge, WizardSteps } from '../shared/app-shell'
import { NotCrewedNote } from '../shared/not-crewed-note'
import { ArrowLeftIcon, ArrowRightIcon, Button, ChevronLeftIcon } from '../shared/ui'
import { BreakChips } from './components/break-chips'
import { BreakList, SeatRules } from './components/break-list'
import { ClosedList } from './components/closed-list'
import { FixPanel } from './components/fix-panel'
import { CancellationsNote } from './components/cancellations-note'
import { FlightChangesNote } from './components/flight-changes'
import { NoticeStrip } from './components/notice-strip'
import { ProgressHeader } from './components/progress-header'
import { PublishChecks } from './components/publish-checks'
import { RosterTable } from './components/roster-table'
import { RulesStrip } from './components/rules-strip'
import { UncoveredCards } from './components/uncovered-cards'
import { OverrideModal } from './modals/override-modal'
import { RemoveMemberModal } from './modals/remove-member-modal'
import { SickCallModal } from './modals/sick-call-modal'
import { useFixPublish } from './types/use-fix-publish'
import { DEFAULT_RULE_LIMITS } from '../assign-crew/types/roster-rules'
import type { FixBreak, LegAssignment } from './types/types'

export function FixPublishPage() {
  const state = useFixPublish()
  const navigate = useNavigate()
  const router = useRouter()
  // Another team's page (a flight to reschedule) or another step (a crew profile to add) opens in a new tab: those pages have no way
  // back here, and this tab keeps the fix in progress. The hook reloads the roster when this tab is shown again.
  const openInNewTab = (href: string) => void window.open(href, '_blank', 'noopener')
  const [overriding, setOverriding] = useState<FixBreak | null>(null)
  const [picking, setPicking] = useState<LegAssignment | null>(null)
  const [removing, setRemoving] = useState<{ assignment: LegAssignment; memberId: string } | null>(null)

  const closed = state.breaks.filter((item) => item.resolution !== undefined)
  const hasOpen = state.openBreaks.length > 0
  const isPublished = state.status === 'published'
  // A live roster opens on the roster itself; the fix workspace opens when someone goes to cover a seat or review a break.
  // A draft goes straight to the workspace while anything is open.
  const [fixing, setFixing] = useState(state.startInFix)
  const showFix = hasOpen && (!isPublished || fixing)
  const seatOnly = state.openBreaks.every((item) => item.code === 'NO_LEGAL_CREW')
  // The run on screen says which window it is. The page's own params do not after a reload by `runId` alone.
  const { dateFrom, dateTo, base: runBase } = state.rosterRun ?? state.params
  const windowSearch = { dateFrom, dateTo, base: runBase }
  const hasRun = state.rosterRun !== null
  // Nothing to publish yet: no publish checks, no bottom bar and no ticked steps until a run exists.
  const noRun = state.loadState === 'idle' && !hasRun
  const backToRoster = isPublished && showFix
  const left = state.remainingPairings
  // Pairings nobody crewed in this round wait in a new draft run: the next round starts in Assign crew with them, not from scratch.
  const startNext = () => void navigate(left > 0 ? { to: '/assign-crew', search: windowSearch } : { to: '/build-pairings' })
  const nextLabel = left > 0 ? `Crew the other ${left}` : 'Start next roster run'
  const base = state.rosterRun?.base ?? state.params.base

  const panelProps = {
    item: state.selectedBreak,
    base,
    openCount: state.openBreaks.length,
    rosterFor: state.rosterFor,
    isBusy: state.isBusy,
    onOverride: setOverriding,
    onSwap: state.swapIn,
    isPublished,
    onLeaveUncovered: () => setFixing(false),
    flightChanges: state.flightChanges,
    onOpenFlight: (flightId: string) => openInNewTab(router.buildLocation({ to: '/flights/$flightId', params: { flightId } }).href),
    onAddCrew: () => openInNewTab(router.buildLocation({ to: '/setup-crew' }).href),
    onMoveToNextRound: state.moveToNextRound,
    onRemovePairing: state.removePairing,
  }

  function pickAbsent(assignment: LegAssignment, memberId: string) {
    setPicking(null)
    setRemoving({ assignment, memberId })
  }

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className={`flex min-w-0 flex-1 flex-col gap-5 px-4 pt-1 lg:px-9 lg:py-7 lg:pb-9 ${showFix ? 'pb-8' : 'pb-28'}`}>
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold tracking-tight text-primary-text uppercase lg:text-3xl">Fix &amp; publish</h1>
            <p className="mt-1.5 text-sm leading-relaxed text-primary-text/60 lg:hidden">Fix each break, then publish the roster.</p>
            <p className="mt-1.5 hidden max-w-3xl text-base leading-relaxed text-primary-text/60 lg:block">
              Fix each rule break, then publish the roster. Law rules must be fixed; company rules can be overridden with a reason.
            </p>
          </div>
          <div className="hidden lg:block">
            <RosterRunBadge
              base={state.rosterRun?.base ?? state.params.base}
              dateFrom={state.rosterRun?.dateFrom ?? state.params.dateFrom}
              dateTo={state.rosterRun?.dateTo ?? state.params.dateTo}
              status={state.rosterStatusLabel}
            />
          </div>
        </header>

        <div className="lg:mb-1">
          <WizardSteps active="fix-publish" allDone={isPublished && !hasOpen} earlierDone={!noRun} />
        </div>

        {/* The way back. The wizard strip shows where you are but is not itself clickable,
              so before publishing this goes to step 2; once the roster is live and a seat is
              open, it goes back up to the roster the seat belongs to. */}
        {isPublished && !showFix && (
          <button
            type="button"
            onClick={() => void navigate({ to: '/published-rosters' })}
            className="-mt-1 flex w-fit items-center gap-1.5 text-sm font-semibold text-blue-700 transition-colors hover:text-blue-800 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <ArrowLeftIcon className="h-4 w-4" />
            Published rosters
          </button>
        )}

        {(!isPublished || showFix) && (
          <button
            type="button"
            onClick={() => (backToRoster ? setFixing(false) : void navigate({ to: '/assign-crew', search: windowSearch }))}
            className="-mt-1 flex w-fit items-center gap-1.5 text-sm font-semibold text-blue-700 transition-colors hover:text-blue-800 focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-700"
          >
            <ArrowLeftIcon className="h-4 w-4" />
            {backToRoster ? 'Published roster' : 'Assign crew'}
          </button>
        )}

        {state.loadError && (
          <p role="alert" className="rounded-lg border border-invalid/30 bg-invalid-bg px-4 py-3 text-sm font-medium text-invalid">
            {state.loadError}
          </p>
        )}

        {state.loadState === 'loading' && <p className="text-sm text-primary-text/60">Loading the roster…</p>}

        {noRun && (
          <section className="rounded-2xl border border-border-desc/40 bg-card-bg px-6 py-10 text-center">
            <p className="text-base font-bold text-primary-text">No roster run for this base and dates yet</p>
            <p className="mx-auto mt-1 max-w-md text-sm leading-relaxed text-primary-text/60">
              Commit valid pairings in Build pairings and crew them in Assign crew first. Then the breaks that are left appear here.
            </p>
            <Button className="mt-5" onClick={() => void navigate({ to: '/build-pairings', search: windowSearch })}>
              Go to Build pairings
            </Button>
          </section>
        )}

        {/* On a phone a published roster speaks through its cards and the bottom bar, so the strip is a draft-only line there. */}
        {state.banner && (
          <div className={isPublished ? 'max-lg:hidden' : ''}>
            <NoticeStrip
              tone={state.banner.tone}
              action={
                isPublished ? (
                  // A seat is still empty, so this run is not finished: Find cover comes first.
                  <Button
                    variant="highlight"
                    className="h-10 shrink-0"
                    disabled={hasOpen}
                    title={hasOpen ? 'Cover the open seats first' : undefined}
                    onClick={startNext}
                  >
                    {nextLabel}
                    <ArrowRightIcon className="h-4 w-4" />
                  </Button>
                ) : (
                  <Button variant="highlight" className="h-10 shrink-0 px-5" disabled={!state.canPublish} onClick={state.publish}>
                    Publish roster
                  </Button>
                )
              }
            >
              {state.banner.shortText ? (
                <>
                  <span className="max-lg:hidden">{state.banner.text}</span>
                  <span className="lg:hidden">{state.banner.shortText}</span>
                </>
              ) : (
                state.banner.text
              )}
            </NoticeStrip>
          </div>
        )}

        {!isPublished && <NotCrewedNote pairings={state.notCrewed} />}

        <FlightChangesNote changes={state.flightChanges} />

        <CancellationsNote
          cancellations={state.cancellations}
          onOpenBuildPairings={() => openInNewTab(router.buildLocation({ to: '/build-pairings', search: windowSearch }).href)}
        />

        {/* What the last fix did. Wide screens print it at the top of the panel; on a phone it is a strip. */}
        {state.fixNotice && showFix && (
          <div className="lg:hidden">
            <NoticeStrip tone="success">{state.fixNotice}</NoticeStrip>
          </div>
        )}

        {state.heading && showFix && (
          <ProgressHeader
            heading={state.heading}
            openCount={state.openBreaks.length}
            totalItems={state.totalItems}
            seatOnly={seatOnly}
            canPublish={state.canPublish}
            isPublished={isPublished}
            onPublish={state.publish}
          />
        )}

        {showFix && hasRun && <RulesStrip limits={state.limits ?? DEFAULT_RULE_LIMITS} />}

        {/* The workspace: list on the left, fix on the right. */}
        {/* Two columns from `xl`, not `lg`: the sidebar is already taking ~260px by
              then, which leaves the fix panel roughly 260px wide — too narrow for the
              facts table and the candidate cards. Between `lg` and `xl` the two stack;
              below `lg` the list collapses into chips and the panel drops its facts table. */}
        {showFix && (
          <>
            {/* The fix panel sets the row's height and the left column fits it: the column sits in an absolutely placed box, so
                  however many breaks there are it adds nothing to the row. The rules card keeps its own height and the list
                  takes what is left, scrolling inside it. The minimum keeps the list usable beside a short panel. */}
            <div className="hidden gap-6 xl:grid xl:min-h-[46rem] xl:grid-cols-[minmax(0,21rem)_minmax(0,1fr)]">
              <div className="relative min-w-0">
                <div className="absolute inset-0 flex flex-col gap-4">
                  <BreakList
                    fill
                    breaks={state.breaks}
                    selectedId={state.selectedBreak?.id ?? null}
                    onSelect={state.selectBreak}
                    title={isPublished ? 'Open seats' : 'Rule breaks'}
                    changes={state.flightChanges}
                  />
                  <SeatRules />
                </div>
              </div>
              <FixPanel {...panelProps} notice={state.fixNotice} />
            </div>

            <div className="hidden w-full flex-col gap-4 lg:flex xl:hidden">
              <BreakList
                breaks={state.breaks}
                selectedId={state.selectedBreak?.id ?? null}
                onSelect={state.selectBreak}
                title={isPublished ? 'Open seats' : 'Rule breaks'}
                changes={state.flightChanges}
              />
              <SeatRules />
              <FixPanel {...panelProps} notice={state.fixNotice} />
            </div>

            <div className="flex w-full flex-col gap-4 lg:hidden">
              <BreakChips
                breaks={state.breaks}
                selectedId={state.selectedBreak?.id ?? null}
                isPublished={isPublished}
                onSelect={state.selectBreak}
              />
              <FixPanel {...panelProps} compact />

              {/* The bottom bar steps aside while there is work to do; the gate is stated under the fix instead. */}
              {!isPublished && (
                <div className="flex flex-col items-center gap-2">
                  <button
                    type="button"
                    disabled
                    className="h-11 w-full cursor-not-allowed rounded-lg bg-border-desc/70 text-sm font-semibold text-white"
                  >
                    Publish roster
                  </button>
                  <p className="text-center text-[13px] font-medium text-invalid">
                    Close {state.openBreaks.length} open {state.openBreaks.length === 1 ? 'break' : 'breaks'} before publishing.
                  </p>
                </div>
              )}
            </div>
          </>
        )}

        {!showFix && hasRun && (
          <>
            {/* On a phone the open items and the "Published" card come before the leg cards; on a wide screen the roster comes first. */}
            <div className="flex flex-col gap-5">
              {isPublished && (
                <UncoveredCards
                  openBreaks={state.openBreaks}
                  rosterFor={state.rosterFor}
                  onOpen={(item) => {
                    state.coverLeg(item.legId)
                    setFixing(true)
                  }}
                />
              )}

              {isPublished && (
                <div className="max-lg:order-2">
                  <RosterTable
                    assignments={state.assignments}
                    openBreaks={state.openBreaks}
                    updated={state.isUpdated}
                    onSickCall={(legId) => {
                      const assignment = state.rosterFor(legId)
                      if (assignment) setPicking(assignment)
                    }}
                    onFindCover={(legId) => {
                      state.coverLeg(legId)
                      setFixing(true)
                    }}
                  />
                </div>
              )}

              {!isPublished && closed.length > 0 && <ClosedList breaks={closed} rosterFor={state.rosterFor} />}

              <div className="max-lg:order-1">
                <PublishChecks
                  checks={state.publishChecks}
                  openBreaks={state.openBreaks}
                  overriddenCount={closed.filter((item) => item.resolution?.kind === 'overridden').length}
                  isPublished={isPublished}
                />
              </div>
            </div>
          </>
        )}
      </div>

      {!showFix && hasRun && (
        <MobileBottomBar
          openCount={state.openBreaks.length}
          isPublished={isPublished}
          canPublish={state.canPublish}
          canStartNext={!hasOpen}
          onBack={() => void navigate({ to: '/assign-crew', search: windowSearch })}
          onPublish={state.publish}
          onNextRun={startNext}
          nextLabel={left > 0 ? `Crew the other ${left}` : 'Start next run'}
        />
      )}

      {overriding && (
        <OverrideModal
          item={overriding}
          rosterFor={state.rosterFor}
          onCancel={() => setOverriding(null)}
          onConfirm={(reason) => {
            state.overrideBreak(overriding.id, reason)
            setOverriding(null)
          }}
        />
      )}

      {picking && (
        <SickCallModal assignment={picking} onCancel={() => setPicking(null)} onConfirm={(memberId) => pickAbsent(picking, memberId)} />
      )}

      {removing && (
        <RemoveMemberModal
          assignment={removing.assignment}
          memberId={removing.memberId}
          onCancel={() => setRemoving(null)}
          onConfirm={(reason) => {
            state.raiseSickCall(removing.assignment.leg.legId, removing.memberId, reason)
            setRemoving(null)
            setFixing(true)
          }}
        />
      )}
    </div>
  )
}

/**
 * Fixed bottom bar.
 *
 * Mirrors step 2's bar so the two steps feel like one wizard. Before publishing the action is
 * Publish, and the label counts what is still in the way; once the roster is live the step is
 * done and the action is the next run. *
 * From `md` the global sidebar sits beside the page, so the bar starts where the sidebar
 * (or its collapsed icon rail) ends.
 */
function MobileBottomBar({
  openCount,
  isPublished,
  canPublish,
  canStartNext,
  onBack,
  onPublish,
  onNextRun,
  nextLabel,
}: {
  openCount: number
  isPublished: boolean
  canPublish: boolean
  canStartNext: boolean
  onBack: () => void
  onPublish: () => void
  onNextRun: () => void
  nextLabel: string
}) {
  return (
    <div className="fixed inset-x-0 bottom-0 z-30 flex items-center gap-3 bg-primary px-4 py-3 text-white md:left-(--sidebar-width) md:group-has-data-[collapsible=icon]/sidebar-wrapper:left-(--sidebar-width-icon) lg:hidden">
      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-semibold tracking-widest text-white/60 uppercase">{isPublished ? 'Done' : 'Next step'}</p>
        <p className="truncate text-sm font-semibold">
          {isPublished ? 'Roster published' : `${openCount} open ${openCount === 1 ? 'break' : 'breaks'}`}
        </p>
      </div>
      <button
        type="button"
        onClick={onBack}
        aria-label="Back to Assign crew"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-white/30 text-white transition-colors hover:bg-white/10"
      >
        <ChevronLeftIcon className="h-5 w-5" />
      </button>
      {isPublished ? (
        <button
          type="button"
          onClick={onNextRun}
          disabled={!canStartNext}
          className="flex h-11 shrink-0 items-center gap-2 rounded-lg bg-btn-yellow px-4 text-sm font-bold text-primary-text transition-colors hover:bg-btn-yellow-hover disabled:cursor-not-allowed disabled:bg-white/15 disabled:text-white/50"
        >
          {nextLabel}
          <ArrowRightIcon className="h-4 w-4" />
        </button>
      ) : (
        <button
          type="button"
          onClick={onPublish}
          disabled={!canPublish}
          className="h-11 shrink-0 rounded-lg bg-btn-yellow px-4 text-sm font-bold text-primary-text transition-colors hover:bg-btn-yellow-hover disabled:cursor-not-allowed disabled:bg-white/15 disabled:text-white/50"
        >
          Publish roster
        </button>
      )}
    </div>
  )
}
