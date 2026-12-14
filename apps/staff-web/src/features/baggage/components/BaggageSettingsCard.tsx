import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@staff-web/components/ui/button'
import { Input } from '@staff-web/components/ui/input'
import { Skeleton } from '@staff-web/components/ui/skeleton'
import { useScreenAccess } from '@staff-web/features/admin-console/hooks/useScreenAccess'
import { useFoundBagApi, type BaggageSettings } from '../api/found-bags'
import { BAGGAGE_SETTINGS_SCREEN } from '../constants'
import { errorMessage } from '../hooks/useFoundBags'
import { F10Card, Field, FormError } from './primitives'

/** Same bounds as the backend's `UpdateBaggageSettingsDto`; the server checks them again. */
const LOST_RANGE = { min: 1, max: 365 }
const UNCLAIMED_RANGE = { min: 7, max: 3650 }

function parseDays(value: string, range: { min: number; max: number }): number | null {
  if (!/^\d+$/.test(value.trim())) return null
  const days = Number(value)
  return days >= range.min && days <= range.max ? days : null
}

function SettingsForm({ initial }: { initial: BaggageSettings }) {
  const api = useFoundBagApi()
  const [lost, setLost] = useState(String(initial.lostAfterDays))
  const [unclaimed, setUnclaimed] = useState(String(initial.unclaimedAfterDays))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const lostAfterDays = parseDays(lost, LOST_RANGE)
    const unclaimedAfterDays = parseDays(unclaimed, UNCLAIMED_RANGE)
    if (lostAfterDays === null) return setError(`Days until lost must be a whole number from ${LOST_RANGE.min} to ${LOST_RANGE.max}.`)
    if (unclaimedAfterDays === null) {
      return setError(`Days until unclaimed must be a whole number from ${UNCLAIMED_RANGE.min} to ${UNCLAIMED_RANGE.max}.`)
    }
    setSaving(true)
    setError(null)
    setSaved(false)
    try {
      const next = await api.saveSettings({ lostAfterDays, unclaimedAfterDays })
      setLost(String(next.lostAfterDays))
      setUnclaimed(String(next.unclaimedAfterDays))
      setSaved(true)
    } catch (err: unknown) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4" noValidate>
      <div className="flex gap-4 max-md:flex-col">
        <Field label="Days until an open case is lost" htmlFor="setting-lost-days">
          <Input
            id="setting-lost-days"
            type="number"
            inputMode="numeric"
            min={LOST_RANGE.min}
            max={LOST_RANGE.max}
            value={lost}
            onChange={(e) => {
              setLost(e.target.value)
              setSaved(false)
            }}
          />
        </Field>
        <Field label="Days until a held bag is unclaimed" htmlFor="setting-unclaimed-days">
          <Input
            id="setting-unclaimed-days"
            type="number"
            inputMode="numeric"
            min={UNCLAIMED_RANGE.min}
            max={UNCLAIMED_RANGE.max}
            value={unclaimed}
            onChange={(e) => {
              setUnclaimed(e.target.value)
              setSaved(false)
            }}
          />
        </Field>
      </div>
      <FormError message={error} />
      <div className="flex items-center gap-3">
        <Button type="submit" disabled={saving}>
          {saving ? 'Saving…' : 'Save settings'}
        </Button>
        {saved && (
          <p role="status" className="text-sm text-muted-foreground">
            Saved. The next lost and unclaimed checks use these values.
          </p>
        )}
      </div>
    </form>
  )
}

/**
 * Baggage settings: the days until an open case turns lost (21 by default) and a held bag turns unclaimed (90). Shown
 * only to a role that holds the `f10.baggage_settings` screen; the API checks the same screen.
 */
export function BaggageSettingsCard() {
  const access = useScreenAccess()
  const allowed = access.canOpen(BAGGAGE_SETTINGS_SCREEN)
  const api = useFoundBagApi()
  const [state, setState] = useState<{ settings: BaggageSettings | null; error: string | null }>({ settings: null, error: null })

  useEffect(() => {
    if (!allowed) return
    let cancelled = false
    api
      .settings()
      .then((settings) => {
        if (!cancelled) setState({ settings, error: null })
      })
      .catch((e: unknown) => {
        if (!cancelled) setState({ settings: null, error: errorMessage(e) })
      })
    return () => {
      cancelled = true
    }
    // The API functions close over `fetchWithAuth`, which is recreated every render; see `useFoundBagApi`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allowed])

  if (!allowed) return null

  return (
    <F10Card aria-labelledby="baggage-settings">
      <div className="flex flex-col gap-1">
        <h2 id="baggage-settings" className="m-0 font-sans text-2xl font-semibold tracking-tight text-foreground max-md:text-xl">
          Baggage settings
        </h2>
        <p className="text-base text-muted-foreground">How long the desk waits before a case is marked lost or a found bag unclaimed.</p>
      </div>
      {state.settings ? (
        <SettingsForm initial={state.settings} />
      ) : state.error ? (
        <FormError message={state.error} />
      ) : (
        <Skeleton className="h-[72px] w-full" />
      )}
    </F10Card>
  )
}
