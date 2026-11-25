// Copy of apps/customer-web/src/features/checkin-boarding/components/mrz-ocr.ts — keep in sync
import { toAlpha2 } from '../domain/countries.ts'
import { validateMrz } from '../domain/mrz.ts'
import { MRZ_LENGTH } from './counter-steps.ts'

export interface MrzLines {
  line1: string
  line2: string
}

/** Where a TD3 line 2 always holds a digit (0-based): the dates and the five check digits. */
const DIGIT_POSITIONS = [9, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 26, 27, 42, 43]
/** Where it always holds a letter: the nationality code. */
const LETTER_POSITIONS = [10, 11, 12]

const TO_DIGIT: Record<string, string> = { O: '0', Q: '0', D: '0', I: '1', L: '1', B: '8', S: '5', Z: '2', G: '6' }
const TO_LETTER: Record<string, string> = { '0': 'O', '1': 'I', '8': 'B', '5': 'S', '2': 'Z', '6': 'G' }
/** What OCR makes of a '<' filler. */
const FILLER_LOOKALIKES = /[<KLC]/

/**
 * Reads the two MRZ lines out of raw OCR text. Misreads are repaired only where the format says what a character must
 * be (fillers, dates, check digits, country codes); the result is returned only when every check of `validateMrz`
 * passes, so a repair that guesses wrong is refused, never shown. Names in line 1 are not covered by a check digit:
 * the caller confirms a read with a second, identical one (`sameRead`).
 */
export function mrzFromOcrText(text: string): MrzLines | null {
  const lines = text
    .toUpperCase()
    .split(/\r?\n/)
    .map((line) => line.replace(/[^A-Z0-9<]/g, ''))
    .filter((line) => line.length >= 30)
    // Two lines read as one.
    .flatMap((line) =>
      line.length >= 2 * MRZ_LENGTH - 4 && line[0] === 'P' ? [line.slice(0, MRZ_LENGTH), line.slice(MRZ_LENGTH)] : [line],
    )

  for (let i = 0; i + 1 < lines.length; i++) {
    if (lines[i][0] !== 'P') continue
    const line1 = repairLine1(lines[i])
    const line2 = repairLine2(lines[i + 1])
    if (line1 && line2 && validateMrz(line1, line2).ok && uncheckedFieldsPlausible(line1, line2)) return { line1, line2 }
  }
  return null
}

/**
 * No check digit covers the two country codes or the sex, so a misread there would pass `validateMrz`: they must be a
 * real code and M, F or '<'. A refugee or UN document (XXA, UNO…) has no country and is typed instead of scanned.
 */
function uncheckedFieldsPlausible(line1: string, line2: string): boolean {
  return toAlpha2(line1.slice(2, 5)) !== null && toAlpha2(line2.slice(10, 13)) !== null && 'MF<'.includes(line2[20])
}

export interface PassportGuide {
  left: number
  top: number
  width: number
  height: number
  bandTop: number
  bandHeight: number
}

/**
 * The passport outline drawn over the camera view, and the MRZ band read from it, as shares of the video frame (0..1).
 * The outline has the TD3 page shape (125 x 88 mm) and is 64 % of the frame wide, so a passenger who fills it holds the
 * passport about as close as the OCR needs; it shrinks to 90 % of the frame height on a tall video. The MRZ is the
 * bottom fifth of the page: the band starts a little above it and runs a little below the page, for a slight tilt.
 */
export function passportGuide(aspect: number): PassportGuide {
  let width = 0.64
  let height = (width * aspect * 88) / 125
  if (height > 0.9) {
    width *= 0.9 / height
    height = 0.9
  }
  const left = (1 - width) / 2
  const top = (1 - height) / 2
  const bandTop = top + height * 0.74
  return { left, top, width, height, bandTop, bandHeight: Math.min(1, top + height * 1.03) - bandTop }
}

/** True when two reads are the same passport, read the same way. */
export function sameRead(a: MrzLines | null, b: MrzLines | null): boolean {
  return a !== null && b !== null && a.line1 === b.line1 && a.line2 === b.line2
}

/**
 * Line 1: the trailing filler is restored from its first '<' on, then padded or trimmed to 44. A TD3 line 1 never holds
 * a digit (type, country code and names are letters), so a digit is the letter it looks like.
 */
function repairLine1(raw: string): string | null {
  let line = repairTrailingFiller(raw)
  const fill = /<*$/.exec(line)![0].length
  if (line.length > MRZ_LENGTH) {
    if (line.length - MRZ_LENGTH > fill) return null
    line = line.slice(0, MRZ_LENGTH)
  }
  line = line.padEnd(MRZ_LENGTH, '<')
  return line.replace(/[0-9]/g, (digit) => TO_LETTER[digit] ?? digit)
}

/** Line 2: the filler before the last two check digits is restored and resized to make 44, then digits and letters by position. */
function repairLine2(raw: string): string | null {
  if (raw.length < 3) return null
  const tail = raw.slice(-2)
  const body = repairTrailingFiller(raw.slice(0, -2))
  const fill = /<*$/.exec(body)![0].length
  const missing = MRZ_LENGTH - 2 - body.length
  if (missing !== 0 && fill === 0) return null
  if (missing < 0 && -missing > fill) return null
  const resized = missing >= 0 ? body + '<'.repeat(missing) : body.slice(0, missing)
  const line = resized + tail
  if (line.length !== MRZ_LENGTH) return null
  return replaceAt(replaceAt(line, DIGIT_POSITIONS, TO_DIGIT), LETTER_POSITIONS, TO_LETTER)
}

/** In the trailing run of filler look-alikes, everything from its first real '<' on is filler. */
function repairTrailingFiller(line: string): string {
  let start = line.length
  while (start > 0 && FILLER_LOOKALIKES.test(line[start - 1])) start--
  const firstFiller = line.indexOf('<', start)
  if (firstFiller === -1) return line
  return line.slice(0, firstFiller) + '<'.repeat(line.length - firstFiller)
}

function replaceAt(line: string, positions: number[], map: Record<string, string>): string {
  const chars = line.split('')
  for (const i of positions) chars[i] = map[chars[i]] ?? chars[i]
  return chars.join('')
}
