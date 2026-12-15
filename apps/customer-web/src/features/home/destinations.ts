import chiangMai from './assets/chiang-mai.jpg'
import hanoi from './assets/hanoi.jpg'
import phuket from './assets/phuket.jpg'
import tokyo from './assets/tokyo.jpg'

/** Card photos by IATA code. A destination without its own photo gets drawn artwork (`DestinationArt`). */
const IMAGES: Record<string, string> = { CNX: chiangMai, HAN: hanoi, HKT: phuket, NRT: tokyo }

export function destinationImage(code: string): string | undefined {
  return IMAGES[code]
}

const regionNames = new Intl.DisplayNames(['en'], { type: 'region' })

export function countryName(code: string): string {
  return regionNames.of(code.toUpperCase()) ?? code
}

export function formatMoney(value: number, currency: string): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'code', maximumFractionDigits: 0 }).format(value)
}
