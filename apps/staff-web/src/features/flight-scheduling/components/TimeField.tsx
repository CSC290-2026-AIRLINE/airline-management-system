import { useId } from 'react'
import { Input } from '@staff-web/components/ui/input'
import { Label } from '@staff-web/components/ui/label'

// 24-hour HH:MM, the same shape the API takes.
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

const twoDigits = (count: number) => Array.from({ length: count }, (_, i) => String(i).padStart(2, '0'))
const HOURS = twoDigits(24)
const MINUTES = twoDigits(60)

interface TimeFieldProps {
  label: string
  value: string // HH:MM, or '' for no time; a half-typed time does not match TIME_RE
  onChange: (e: { target: { value: string } }) => void
  invalid?: boolean
  error?: string
}

// An hour box and a minute box, each typed or picked from its list, instead of <input type="time">: Safari's native time input can
// report "Invalid value" or leave the page state empty while a value is on screen.
export function TimeField({ label, value, onChange, invalid = false, error }: TimeFieldProps) {
  const id = useId()
  const [hour = '', minute = ''] = value.split(':')
  const change = (h: string, m: string) => onChange({ target: { value: h || m ? `${h}:${m}` : '' } })
  const outOfRange = Number(hour) > 23 || Number(minute) > 59 ? 'Hour is 00 to 23, minute 00 to 59.' : undefined
  const message = error ?? outOfRange
  // Leaving the field pads "9" to "09" and fills an empty part with 00.
  const finish = () => {
    if (hour || minute) change((hour || '0').padStart(2, '0'), (minute || '0').padStart(2, '0'))
  }
  const part = (name: string, placeholder: string, options: string[], text: string, set: (v: string) => void) => (
    <>
      <Input
        id={`${id}-${name}-box`}
        className="min-w-0 flex-1"
        aria-label={`${label}, ${name}`}
        aria-invalid={invalid || Boolean(message)}
        placeholder={placeholder}
        inputMode="numeric"
        maxLength={2}
        autoComplete="off"
        list={`${id}-${name}`}
        value={text}
        onFocus={(e) => e.target.select()}
        onChange={(e) => set(e.target.value.replace(/\D/g, ''))}
      />
      <datalist id={`${id}-${name}`}>
        {options.map((v) => (
          <option key={v} value={v} />
        ))}
      </datalist>
    </>
  )
  return (
    <div role="group" aria-label={label} className="flex flex-col items-start gap-1.5">
      {/* A real label, so the form grid styles it like the labels of the other fields and the boxes line up. */}
      <Label htmlFor={`${id}-hour-box`}>{label}</Label>
      <div
        className="flex w-full items-center gap-1.5"
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) finish()
        }}
      >
        {part('hour', 'HH', HOURS, hour, (h) => change(h, minute))}
        <span aria-hidden="true">:</span>
        {part('minute', 'MM', MINUTES, minute, (m) => change(hour, m))}
      </div>
      {message && (
        <span role="alert" className="text-xs font-normal text-destructive">
          {message}
        </span>
      )}
    </div>
  )
}
