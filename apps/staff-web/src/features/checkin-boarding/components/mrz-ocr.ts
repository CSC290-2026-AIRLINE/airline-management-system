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
    if (!line1) continue
    for (const line2 of repairLine2Candidates(lines[i + 1])) {
      if (validateMrz(line1, line2).ok && uncheckedFieldsPlausible(line1, line2)) return { line1, line2 }
    }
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

/** Default target pixel width for the cropped MRZ band (~30 px character height for OCR). */
const DEFAULT_BAND_WIDTH_PX = 1400

export interface BandCrop {
  sx: number
  sy: number
  sw: number
  sh: number
  width: number
  height: number
  aspect: number
}

/**
 * Computes the MRZ band crop and enlarged canvas size for a video frame. Returns null when the video has no valid
 * non-zero dimensions yet, avoiding a 0x0 canvas that stalls tesseract.js `loadImage`.
 */
export function bandCrop(videoWidth: number, videoHeight: number, targetWidth = DEFAULT_BAND_WIDTH_PX): BandCrop | null {
  if (!Number.isFinite(videoWidth) || !Number.isFinite(videoHeight) || videoWidth <= 0 || videoHeight <= 0) return null
  const aspect = videoWidth / videoHeight
  const g = passportGuide(aspect)
  // Exactly the outline's width: any wider and the page edge or the phone bezel is read as one more character. The MRZ
  // has about 5 % blank page on each side, so a page held a little off-centre still keeps all 44 characters.
  const sx = g.left * videoWidth
  const sw = g.width * videoWidth
  const sy = g.bandTop * videoHeight
  const sh = g.bandHeight * videoHeight
  const scale = Math.min(3, Math.max(1, targetWidth / sw))
  const width = Math.round(sw * scale)
  const height = Math.round(sh * scale)
  if (width <= 0 || height <= 0) return null
  return { sx, sy, sw, sh, width, height, aspect }
}

/** Absolute URLs of the files the OCR worker loads: the model folder, the worker script and the WASM core. */
export interface OcrPaths {
  langPath: string
  workerPath: string
  corePath: string
}

/**
 * Loads tesseract.js, creates the OCR-B worker and applies scanner parameters. Rejects if tesseract.js reports an error
 * via `errorHandler` (in tesseract.js 7, loadLanguage/initialize errors leave the `createWorker` promise unsettled),
 * skips worker creation when cancelled during module load, and terminates the worker on late cancel or setup failure.
 */
export async function initOcrWorker<
  P,
  W extends {
    setParameters(params: { tessedit_char_whitelist: string; tessedit_pageseg_mode: P }): Promise<unknown>
    terminate(): Promise<unknown>
  },
>(
  loadModule: () => Promise<{
    createWorker: (langs: string, oem: number, options: OcrPaths & { gzip: boolean; errorHandler: (err: unknown) => void }) => Promise<W>
    PSM: { SINGLE_BLOCK: P }
  }>,
  paths: OcrPaths,
  whitelist: string,
  isCancelled: () => boolean,
): Promise<W | null> {
  const { createWorker, PSM } = await loadModule()
  if (isCancelled()) return null

  let rejectWorkerError!: (err: unknown) => void
  let settled = false
  const workerError = new Promise<never>((_resolve, reject) => {
    rejectWorkerError = reject
  })

  const createdPromise = createWorker('ocrb_int', 1, {
    ...paths,
    gzip: false,
    errorHandler: (err: unknown) => {
      if (!settled) {
        settled = true
        rejectWorkerError(err instanceof Error ? err : new Error(String(err)))
      }
    },
  })

  let worker: W
  try {
    worker = await Promise.race([createdPromise, workerError])
  } catch (err) {
    settled = true
    void createdPromise.then(
      (late) => late.terminate(),
      () => {},
    )
    throw err
  }
  settled = true

  if (isCancelled()) {
    await worker.terminate()
    return null
  }
  try {
    await worker.setParameters({ tessedit_char_whitelist: whitelist, tessedit_pageseg_mode: PSM.SINGLE_BLOCK })
  } catch (err) {
    await worker.terminate()
    throw err
  }
  if (isCancelled()) {
    await worker.terminate()
    return null
  }
  return worker
}

/** True when two reads are the same passport, read the same way. */
export function sameRead(a: MrzLines | null, b: MrzLines | null): boolean {
  return a !== null && b !== null && a.line1 === b.line1 && a.line2 === b.line2
}

/**
 * Line 1: restores trailing filler look-alikes without truncating clean names (e.g. '<<KC' or '<JOHN<K<<<'), then
 * pads or trims to 44. A TD3 line 1 never holds a digit, so mapped digits become look-alike letters and any remaining
 * unmapped digit (3, 4, 7, 9) refuses the read.
 */
function repairLine1(raw: string): string | null {
  // Never cross the first '<<' (surname/given-name separator): a given name like KC or CL starts right after it.
  const givenSep = raw.indexOf('<<', 5)
  const minStart = givenSep === -1 ? 5 : givenSep + 2
  let line = repairLine1TrailingFiller(raw, minStart)
  const fill = /<*$/.exec(line)![0].length
  if (line.length > MRZ_LENGTH) {
    if (line.length - MRZ_LENGTH > fill) return null
    line = line.slice(0, MRZ_LENGTH)
  }
  line = line.padEnd(MRZ_LENGTH, '<')
  line = line.replace(/[0-9]/g, (digit) => TO_LETTER[digit] ?? digit)
  if (/[0-9]/.test(line)) return null
  return line
}

/**
 * Line 2: keeps a clean personal number (e.g. '123<K') intact while still repairing filler look-alikes ('<<<<K<<<<')
 * when filler corruption is present or check digits fail without repair.
 */
function repairLine2Candidates(raw: string): string[] {
  const plain = finishLine2(raw, false)
  const repaired = finishLine2(raw, true)
  const preferRepaired = raw.length > 30 && /<{2,}[KLC]/.test(raw.slice(28, -2))
  const ordered = preferRepaired ? [repaired, plain] : [plain, repaired]
  const out: string[] = []
  for (const candidate of ordered) {
    if (candidate && !out.includes(candidate)) out.push(candidate)
  }
  return out
}

function finishLine2(raw: string, repairFiller: boolean): string | null {
  if (raw.length < 3) return null
  const tail = raw.slice(-2)
  const body = repairFiller ? repairTrailingFiller(raw.slice(0, -2)) : raw.slice(0, -2)
  const fill = /<*$/.exec(body)![0].length
  const missing = MRZ_LENGTH - 2 - body.length
  if (missing !== 0 && fill === 0) return null
  if (missing < 0 && -missing > fill) return null
  const resized = missing >= 0 ? body + '<'.repeat(missing) : body.slice(0, missing)
  const line = resized + tail
  if (line.length !== MRZ_LENGTH) return null
  return replaceAt(replaceAt(line, DIGIT_POSITIONS, TO_DIGIT), LETTER_POSITIONS, TO_LETTER)
}

/**
 * Restores trailing '<' filler on line 1 from the first '<' of the trailing look-alike run only when the tail shows
 * actual filler corruption ('<<' followed by K/L/C), preserving clean single-letter tokens like '<JOHN<K<<<'.
 */
function repairLine1TrailingFiller(line: string, minStart: number): string {
  let start = line.length
  while (start > minStart && FILLER_LOOKALIKES.test(line[start - 1])) start--
  const firstFiller = line.indexOf('<', start)
  if (firstFiller === -1) return line
  if (!/<{2,}[KLC]/.test(line.slice(firstFiller))) return line
  return line.slice(0, firstFiller) + '<'.repeat(line.length - firstFiller)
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
