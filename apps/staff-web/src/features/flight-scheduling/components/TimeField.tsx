import { useId, useState } from 'react'
import { Button } from '@staff-web/components/ui/button'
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

interface TimePartProps {
  id: string
  label: string
  invalid: boolean
  placeholder: string
  options: string[]
  value: string
  onChange: (value: string) => void
  onEnter: () => void
}

// A box that can be typed in, with the whole list under it while it is open. Not a <datalist>: that one only offers what matches the
// text already in the box.
function TimePart({ options, value, onChange, onEnter, invalid, label, ...input }: TimePartProps) {
  const [open, setOpen] = useState(false)
  // Open at the chosen value instead of at 00.
  const showChosen = (list: HTMLDivElement | null) => {
    const chosen = list?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (list && chosen) list.scrollTop = chosen.offsetTop
  }
  return (
    <div className="relative min-w-0 flex-1">
      <Input
        {...input}
        aria-label={label}
        aria-invalid={invalid}
        inputMode="numeric"
        maxLength={2}
        autoComplete="off"
        value={value}
        onFocus={(e) => {
          e.target.select()
          setOpen(true)
        }}
        // Select again on click: Safari drops the selection made on focus, and maxLength then refuses the typed digits.
        onClick={(e) => {
          e.currentTarget.select()
          setOpen(true)
        }}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' || e.key === 'Enter') setOpen(false)
          // Enter submits the form without leaving the field, so pad first.
          if (e.key === 'Enter') onEnter()
        }}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, ''))}
      />
      {open && (
        <div
          ref={showChosen}
          role="listbox"
          aria-label={label}
          // Chrome makes a scrolling box tabbable; Tab has to go to the next field instead.
          tabIndex={-1}
          className="absolute top-full right-0 left-0 z-50 mt-1 max-h-48 overflow-y-auto rounded-md border bg-popover p-1 text-popover-foreground shadow-md"
          // Keeps the focus in the box while the list is clicked or scrolled, so it does not close first.
          onMouseDown={(e) => e.preventDefault()}
        >
          {options.map((option) => (
            <Button
              key={option}
              type="button"
              variant="ghost"
              size="sm"
              role="option"
              tabIndex={-1}
              aria-selected={option === value}
              className="w-full justify-start font-normal aria-selected:bg-accent"
              onClick={() => {
                onChange(option)
                setOpen(false)
              }}
            >
              {option}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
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
    <TimePart
      id={`${id}-${name}-box`}
      label={`${label}, ${name}`}
      invalid={invalid || Boolean(message)}
      placeholder={placeholder}
      options={options}
      value={text}
      onChange={set}
      onEnter={finish}
    />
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
