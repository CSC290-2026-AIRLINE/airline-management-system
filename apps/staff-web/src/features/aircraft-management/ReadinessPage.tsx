import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link } from '@tanstack/react-router'
import { Button } from '@staff-web/components/ui/button'
import { Card, CardContent, CardTitle, CardDescription } from '@staff-web/components/ui/card'
import { Input } from '@staff-web/components/ui/input'
import { errorMessage } from './api/http'
import { getFleetReserve, getFleetSettings, setReserveRatio } from './api/readiness'
import { Field } from './components/Field'
import { FeatureErrorBoundary } from './components/FeatureErrorBoundary'
import { StaffShell } from './components/StaffShell'
import { ErrorMessage, LoadingMessage } from './components/StateMessage'
import { formatNumber, formatRatio, toDateInputValue } from './format'
import { useApiFetcher, useAuthReady } from './hooks/useApiFetcher'
import type { FleetReserve } from './types'

export function ReadinessPage() {
  const fetcher = useApiFetcher()
  const ready = useAuthReady()

  const [selectedDate, setSelectedDate] = useState(() => toDateInputValue(new Date()))
  const [aircraftNeeded, setAircraftNeeded] = useState(1)

  const [reserve, setReserve] = useState<FleetReserve | null>(null)
  const [reserveState, setReserveState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [reserveError, setReserveError] = useState<string | null>(null)
  const [reserveToken, setReserveToken] = useState(0)

  const [ratioInput, setRatioInput] = useState('')
  const [ratioError, setRatioError] = useState<string | null>(null)
  const [isSaving, setIsSaving] = useState(false)

  useEffect(() => {
    if (!ready) {
      return
    }

    let cancelled = false

    async function loadReserve() {
      try {
        const data = await getFleetReserve(fetcher.current, selectedDate, aircraftNeeded)
        if (cancelled) {
          return
        }
        setReserve(data)
        setReserveState('ready')
      } catch (err) {
        if (cancelled) {
          return
        }
        setReserve(null)
        setReserveError(errorMessage(err, 'Failed to load the fleet reserve'))
        setReserveState('error')
      }
    }

    void loadReserve()
    return () => {
      cancelled = true
    }
  }, [ready, fetcher, selectedDate, aircraftNeeded, reserveToken])

  useEffect(() => {
    if (!ready) {
      return
    }

    let cancelled = false
    getFleetSettings(fetcher.current)
      .then((settings) => {
        if (!cancelled) {
          setRatioInput(String(settings.reserve_ratio))
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setRatioError(errorMessage(err, 'Failed to load the reserve ratio'))
        }
      })
    return () => {
      cancelled = true
    }
  }, [ready, fetcher])

  const handleSaveRatio = async (event: FormEvent) => {
    event.preventDefault()
    const value = Number(ratioInput)
    if (!Number.isFinite(value) || value < 1 || value > 9.99) {
      setRatioError('The reserve ratio is a number from 1.00 to 9.99.')
      return
    }

    setRatioError(null)
    setIsSaving(true)
    try {
      const saved = await setReserveRatio(fetcher.current, value)
      setRatioInput(String(saved.reserve_ratio))
      setReserveToken((token) => token + 1)
    } catch (err) {
      setRatioError(errorMessage(err, 'Failed to save the reserve ratio'))
    } finally {
      setIsSaving(false)
    }
  }

  const reserveMessage = useMemo(() => {
    if (!reserve) {
      return ''
    }
    return reserve.shortfall > 0
      ? `Short by ${formatNumber(reserve.shortfall)} ready aircraft. Move maintenance to another day or free up reserve.`
      : 'Fleet reserve is satisfied. Enough aircraft are ready.'
  }, [reserve])

  return (
    <FeatureErrorBoundary>
      <StaffShell title="Aircraft readiness" description="Check the fleet reserve for a day.">
        <div className="f9-readiness">
          <Card>
            <CardContent className="flex flex-col gap-4">
              <CardTitle>Fleet reserve check</CardTitle>
              <CardDescription>Target ready aircraft = aircraft needed that day × reserve ratio, rounded up.</CardDescription>

              <div className="f9-readiness__fields">
                <Field label="Date" htmlFor="readiness-date">
                  <Input id="readiness-date" type="date" value={selectedDate} onChange={(event) => setSelectedDate(event.target.value)} />
                </Field>
                <Field label="Aircraft needed" htmlFor="readiness-needed">
                  <Input
                    id="readiness-needed"
                    type="number"
                    min={0}
                    step={1}
                    value={aircraftNeeded}
                    onChange={(event) => setAircraftNeeded(Math.max(0, Math.trunc(Number(event.target.value) || 0)))}
                  />
                </Field>
              </div>

              {reserveState === 'loading' ? (
                <LoadingMessage>Loading the fleet reserve...</LoadingMessage>
              ) : reserveState === 'error' ? (
                <ErrorMessage message={reserveError ?? 'Failed to load the fleet reserve'} />
              ) : reserve ? (
                <>
                  <div className="f9-readiness__metrics">
                    <div className="f9-readiness__tile">
                      <div className="f9-metric__label">RESERVE RATIO</div>
                      <div className="f9-metric__value">{formatRatio(reserve.reserve_ratio)}</div>
                    </div>
                    <div className="f9-readiness__tile">
                      <div className="f9-metric__label">TARGET READY</div>
                      <div className="f9-metric__value">{formatNumber(reserve.target)}</div>
                    </div>
                    <div className="f9-readiness__tile">
                      <div className="f9-metric__label">READY NOW</div>
                      <div className="f9-metric__value">{formatNumber(reserve.ready)}</div>
                    </div>
                    <div className={reserve.shortfall > 0 ? 'f9-readiness__tile f9-readiness__tile--short' : 'f9-readiness__tile'}>
                      <div className="f9-metric__label">SHORTFALL</div>
                      <div className="f9-metric__value">{formatNumber(reserve.shortfall)}</div>
                    </div>
                  </div>

                  <div className="f9-readiness__bar" aria-hidden="true">
                    <div
                      className={reserve.shortfall > 0 ? 'f9-readiness__fill f9-readiness__fill--short' : 'f9-readiness__fill'}
                      style={{ width: `${reserve.target > 0 ? Math.min(100, (reserve.ready / reserve.target) * 100) : 100}%` }}
                    />
                  </div>

                  <p className="f9-note" style={{ marginTop: 14 }}>
                    {reserveMessage}
                  </p>
                </>
              ) : null}

              <p className="f9-note f9-note--small" style={{ marginTop: 14 }}>
                Ready = in the fleet, in service all day, operating that weekday, not in maintenance.
              </p>

              <form className="flex items-end gap-3" onSubmit={(event) => void handleSaveRatio(event)}>
                <Field label="Reserve ratio (1.00 to 9.99)" htmlFor="reserve-ratio">
                  <Input
                    id="reserve-ratio"
                    type="number"
                    min={1}
                    max={9.99}
                    step="0.01"
                    value={ratioInput}
                    onChange={(event) => setRatioInput(event.target.value)}
                  />
                </Field>
                <Button type="submit" variant="outline" disabled={isSaving}>
                  Save ratio
                </Button>
              </form>
              {ratioError && <ErrorMessage message={ratioError} />}
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex flex-col gap-4">
              <CardTitle>Aircraft requests</CardTitle>
              <CardDescription>
                When Flight Scheduling has no aircraft for a flight, it sends a request here to offer an aircraft or reject it.
              </CardDescription>
              <div>
                <Button asChild variant="outline">
                  {/* `as never` until the Aircraft requests tab (Feature 2) is in the route's search type; drop it then. */}
                  <Link to="/schedule-board" search={{ tab: 'aircraft-requests' } as never}>
                    View aircraft requests
                  </Link>
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>
      </StaffShell>
    </FeatureErrorBoundary>
  )
}
