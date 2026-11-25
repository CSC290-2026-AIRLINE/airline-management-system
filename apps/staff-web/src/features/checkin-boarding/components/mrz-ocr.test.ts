import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mrzFromOcrText, passportGuide, sameRead } from './mrz-ocr.ts'

/** The two lines of each of the 14 demo passports (the seed's passengers; Anna keeps the ICAO specimen). */
const DEMO: Array<[string, string]> = [
  ['P<UTOERIKSSON<<ANNA<MARIA<<<<<<<<<<<<<<<<<<<', 'L898902C36UTO7408122F3004157ZE184226B<<<<<16'],
  ['P<THASUKJAI<<NARONG<<<<<<<<<<<<<<<<<<<<<<<<<', 'TH12345672THA8503127M3112319<<<<<<<<<<<<<<08'],
  ['P<THAPRASERT<<SOMCHAI<<<<<<<<<<<<<<<<<<<<<<<', 'TH23456785THA5811029M3112319<<<<<<<<<<<<<<02'],
  ['P<JPNWATANABE<<KENJI<<<<<<<<<<<<<<<<<<<<<<<<', 'JP34567892JPN8205306M3112319<<<<<<<<<<<<<<06'],
  ['P<LBNHADDAD<<LINA<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'LB45678907LBN9009187F3112319<<<<<<<<<<<<<<06'],
  ['P<VNMTRAN<<MAI<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'VN56789016VNM9507247F3112319<<<<<<<<<<<<<<00'],
  ['P<THASAETANG<<PIM<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'TH67890127THA8812050F3112319<<<<<<<<<<<<<<04'],
  ['P<POLKOWALSKI<<DANA<<<<<<<<<<<<<<<<<<<<<<<<<', 'SEC0000000POL7902170F3112319<<<<<<<<<<<<<<04'],
  ['P<DEUBECKER<<TOM<<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'DE78901239DEU9210099M3112319<<<<<<<<<<<<<<06'],
  ['P<KORPARK<<JI<WOO<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'KR89012340KOR1406218M3112319<<<<<<<<<<<<<<06'],
  ['P<INDMEHTA<<ARUN<<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'IN90123457IND7604083M3112319<<<<<<<<<<<<<<08'],
  ['P<THACHAIYO<<NOK<<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'TH01234569THA9301157F3112319<<<<<<<<<<<<<<00'],
  ['P<ESPLOPEZ<<SARA<<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'ES12345670ESP9108297F3112319<<<<<<<<<<<<<<06'],
  ['P<CHNWEI<<CHEN<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<', 'CN23456784CHN8703031M3112319<<<<<<<<<<<<<<04'],
]
const [ANNA, NARONG, , , , , , DANA, , , , NOK] = DEMO

const read = (line1: string, line2: string) => mrzFromOcrText(`${line1}\n${line2}`)

test('every demo passport is read back exactly', () => {
  for (const [line1, line2] of DEMO) assert.deepEqual(read(line1, line2), { line1, line2 }, line1)
})

test('noise around the MRZ and spaces between characters are ignored', () => {
  const [line1, line2] = ANNA
  const text = `SPECIMEN CSC290 DEMO NOT A TRAVEL DOCUMENT\n\n${line1.split('').join(' ')}\n${line2}\nFLYTHON\n`
  assert.deepEqual(mrzFromOcrText(text), { line1, line2 })
})

test('letters read in the dates and check digits become digits', () => {
  const [line1, line2] = NARONG
  // 8503127 -> 85O3I27, the check digit 2 of the number -> Z, the composite 8 -> B
  const misread = `${line2.slice(0, 9)}Z${line2.slice(10, 13)}85O3I27${line2.slice(20, 43)}B`
  assert.deepEqual(read(line1, misread), { line1, line2 })
})

test('digits read in the nationality code become letters', () => {
  const [line1, line2] = ANNA
  assert.deepEqual(read(line1, line2.replace('UTO', 'UT0')), { line1, line2 })
})

test('letters in the passport number are left as read', () => {
  for (const [line1, line2] of [ANNA, DANA]) assert.deepEqual(read(line1, line2), { line1, line2 })
})

test('digits read in the names of line 1 become letters', () => {
  const [line1, line2] = DEMO[9] // Ji-woo Park: JI<WOO read as JI<W00
  assert.deepEqual(read(line1.replace('WOO', 'W00'), line2), { line1, line2 })
  assert.deepEqual(read(line1.replace('WOO', 'W0O'), line2), { line1, line2 })
})

test('filler misread as K at the end of line 1 becomes <', () => {
  const [line1, line2] = NARONG
  const misread = 'P<THASUKJAI<<NARONG<<K<<<<KK<<<<<<<<<<<<<<<<'
  assert.equal(misread.length, 44)
  assert.deepEqual(read(misread, line2), { line1, line2 })
})

test('a given name ending in K survives the filler repair', () => {
  const [line1, line2] = NOK
  const misread = 'P<THACHAIYO<<NOK<K<<<<<<<<L<<<<<<<<<<<<<<<<<'
  assert.deepEqual(read(misread, line2), { line1, line2 })
})

test('a line 1 with too few or too many fillers is brought to 44 characters', () => {
  const [line1, line2] = ANNA
  assert.deepEqual(read(line1.slice(0, 41), line2), { line1, line2 })
  assert.deepEqual(read(`${line1}<<<`, line2), { line1, line2 })
})

test('a line 2 whose filler run was miscounted is brought to 44 characters', () => {
  const [line1, line2] = NARONG
  assert.deepEqual(read(line1, line2.replace('<<<<<<<<<<<<<<', '<<<<<<<<<<<<')), { line1, line2 })
  assert.deepEqual(read(line1, line2.replace('<<<<<<<<<<<<<<', '<<<<<<<<<<<<<<<<')), { line1, line2 })
})

test('two lines read as one long line are split', () => {
  const [line1, line2] = ANNA
  assert.deepEqual(mrzFromOcrText(line1 + line2), { line1, line2 })
})

test('a wrong check digit is refused', () => {
  const [line1, line2] = NARONG
  assert.equal(read(line1, `${line2.slice(0, 43)}9`), null)
  assert.equal(read(line1, line2.replace('8503127', '8503137')), null)
})

test('a country code that is no country is refused (no check digit covers it)', () => {
  const [line1, line2] = DEMO[8] // Tom Becker, DEU
  assert.equal(read(line1, line2.replace('DEU', 'OEU')), null)
  assert.equal(read(line1.replace('DEU', 'OEU'), line2), null)
})

test('a sex other than M, F or < is refused (no check digit covers it)', () => {
  const [line1, line2] = DEMO[10] // Arun Mehta, M
  assert.equal(read(line1, `${line2.slice(0, 20)}R${line2.slice(21)}`), null)
  assert.deepEqual(read(line1, line2), { line1, line2 })
})

test('text without an MRZ gives nothing', () => {
  assert.equal(mrzFromOcrText(''), null)
  assert.equal(mrzFromOcrText('PASSPORT\nKINGDOM OF THAILAND\n'), null)
  assert.equal(mrzFromOcrText(NARONG[0]), null)
})

test('the passport guide keeps the page shape, fits the frame and puts the band over the MRZ', () => {
  for (const aspect of [16 / 9, 4 / 3, 1]) {
    const g = passportGuide(aspect)
    // 125 x 88 mm in video pixels: width * W / (height * H) = 125 / 88
    assert.ok(Math.abs((g.width * aspect) / g.height - 125 / 88) < 1e-9, `shape at ${aspect}`)
    assert.ok(g.left >= 0 && g.top >= 0 && g.left + g.width <= 1 && g.top + g.height <= 0.95, `fits at ${aspect}`)
    // The MRZ sits in the bottom fifth of a TD3 page; the band covers it with room for a tilt, inside the frame.
    assert.ok(g.bandTop <= g.top + g.height * 0.78, `band starts above the MRZ at ${aspect}`)
    assert.ok(g.bandTop + g.bandHeight >= g.top + g.height, `band reaches the page bottom at ${aspect}`)
    assert.ok(g.bandTop + g.bandHeight <= 1, `band inside the frame at ${aspect}`)
  }
  // On a 16:9 webcam the page fills 64 % of the width: about the distance the OCR check confirms in a few frames.
  assert.equal(passportGuide(16 / 9).width, 0.64)
})

test('a read is confirmed only by the same two lines again', () => {
  const [line1, line2] = ANNA
  const a = { line1, line2 }
  assert.equal(sameRead(a, { line1, line2 }), true)
  assert.equal(sameRead(a, { line1: NARONG[0], line2 }), false)
  assert.equal(sameRead(null, a), false)
  assert.equal(sameRead(a, null), false)
})
