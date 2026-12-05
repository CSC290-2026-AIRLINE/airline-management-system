import type { ComponentProps } from 'react'
import { FormField } from './FormField'

// 24-hour HH:MM, the same shape the API takes.
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

// A typed HH:MM box instead of <input type="time">: Safari's native time input edits hours and minutes as separate parts and
// can report "Invalid value" or leave the page state empty while a value is on screen. A half-typed value shows a hint.
export function TimeField({ value, error, ...field }: Omit<ComponentProps<typeof FormField>, 'type'>) {
  const text = String(value ?? '')
  const hint = text !== '' && !TIME_RE.test(text) ? 'Use HH:MM, for example 09:30.' : undefined
  return (
    <FormField placeholder="HH:MM" inputMode="numeric" maxLength={5} autoComplete="off" value={value} error={error ?? hint} {...field} />
  )
}
