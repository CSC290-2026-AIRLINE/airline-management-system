const number = new Intl.NumberFormat('en-GB')
const signed = new Intl.NumberFormat('en-GB', { signDisplay: 'exceptZero' })
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const tableDate = new Intl.DateTimeFormat('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })

export const formatMiles = (miles: number) => number.format(miles)
// Typographic minus, as in the designs.
export const formatSignedMiles = (miles: number) => signed.format(miles).replace('-', '−')
export const formatDate = (iso: string) => date.format(new Date(iso))
export const formatTableDate = (iso: string) => tableDate.format(new Date(iso))
// A date as 'YYYY-MM-DD' in local time and back, so a picked day never moves across a time zone.
export const toDay = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
export const fromDay = (value: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : undefined
}
// Accepts "8,000" as well as "8000".
export const parseWhole = (text: string) => (text.trim() === '' ? NaN : Number(text.replace(/,/g, '').trim()))
