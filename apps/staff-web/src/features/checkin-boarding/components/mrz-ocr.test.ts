import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildLine2, compareNames } from '../domain/mrz.ts'
import { bandCrop, initOcrWorker, mrzFromOcrText, passportGuide, sameRead } from './mrz-ocr.ts'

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

const PATHS = {
  langPath: 'https://example.test/tessdata',
  workerPath: 'https://example.test/worker.min.js',
  corePath: 'https://example.test/core.wasm.js',
}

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

test('clean given names and middle initials made of K, L or C are not truncated', () => {
  const gbrLine1 = 'P<GBRSMITH<<KC<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<'
  const gbrLine2 = buildLine2({ number: 'GB1234567', nationality3: 'GBR', dob: '900101', sex: 'M', expiry: '311231' })
  assert.deepEqual(read(gbrLine1, gbrLine2), { line1: gbrLine1, line2: gbrLine2 })

  const korLine1 = 'P<KORLEE<<CL<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<'
  const korLine2 = buildLine2({ number: 'KR1234567', nationality3: 'KOR', dob: '910226', sex: 'F', expiry: '311231' })
  assert.deepEqual(read(korLine1, korLine2), { line1: korLine1, line2: korLine2 })

  const usaLine1 = 'P<USASMITH<<JOHN<K<<<<<<<<<<<<<<<<<<<<<<<<<<'
  const usaLine2 = buildLine2({ number: 'US1234567', nationality3: 'USA', dob: '850515', sex: 'M', expiry: '311231' })
  assert.deepEqual(read(usaLine1, usaLine2), { line1: usaLine1, line2: usaLine2 })
})

test('line 2 keeps a valid personal number containing <K while still repairing misread filler', () => {
  const [line1] = ANNA
  const personalLine2 = buildLine2({
    number: 'L898902C3',
    nationality3: 'UTO',
    dob: '740812',
    sex: 'F',
    expiry: '300415',
    personal: '123<K',
  })
  assert.deepEqual(read(line1, personalLine2), { line1, line2: personalLine2 })

  const [narong1, narong2] = NARONG
  const misreadFiller = `${narong2.slice(0, 28)}<<<<K<<<<<<<<<${narong2.slice(42)}`
  assert.deepEqual(read(narong1, misreadFiller), { line1: narong1, line2: narong2 })
})

test('unmapped digits in line 1 are refused instead of leaking into the name', () => {
  const [line1, line2] = NARONG
  for (const digit of ['3', '4', '7', '9']) {
    assert.equal(read(line1.replace('NARONG', `NAR${digit}NG`), line2), null, `digit ${digit}`)
  }
})

test('bandCrop rejects zero or non-finite video dimensions and returns positive crop dimensions otherwise', () => {
  assert.equal(bandCrop(0, 0), null)
  assert.equal(bandCrop(1280, 0), null)
  assert.equal(bandCrop(0, 720), null)
  assert.equal(bandCrop(Number.NaN, 720), null)
  const crop = bandCrop(640, 480)
  assert.ok(crop !== null)
  assert.ok(Math.abs(crop.aspect - 4 / 3) < 1e-9)
  assert.ok(crop.width > 0 && crop.height > 0)
})

test('initOcrWorker rejects when errorHandler fires on an unsettled createWorker promise', async () => {
  await assert.rejects(
    () =>
      initOcrWorker(
        async () => ({
          PSM: { SINGLE_BLOCK: '6' },
          createWorker: (_langs, _oem, options) => {
            queueMicrotask(() => options.errorHandler(new Error('model 404')))
            return new Promise(() => {})
          },
        }),
        PATHS,
        'ABC',
        () => false,
      ),
    /model 404/,
  )
})

test('initOcrWorker hands the self-hosted model, worker and core paths to tesseract.js', async () => {
  let seen: unknown = null
  const worker = await initOcrWorker(
    async () => ({
      PSM: { SINGLE_BLOCK: '6' },
      createWorker: async (_langs, _oem, options) => {
        seen = options
        return { setParameters: async () => ({}), terminate: async () => ({}) }
      },
    }),
    PATHS,
    'ABC',
    () => false,
  )
  assert.ok(worker)
  assert.deepEqual({ ...(seen as object), errorHandler: undefined }, { ...PATHS, gzip: false, errorHandler: undefined })
})

test('initOcrWorker skips worker creation if cancelled while loading the module', async () => {
  let cancelled = false
  let createCalled = false
  const worker = await initOcrWorker(
    async () => {
      cancelled = true
      return {
        PSM: { SINGLE_BLOCK: '6' },
        createWorker: async () => {
          createCalled = true
          return { setParameters: async () => ({}), terminate: async () => ({}) }
        },
      }
    },
    PATHS,
    'ABC',
    () => cancelled,
  )
  assert.equal(worker, null)
  assert.equal(createCalled, false)
})

test('initOcrWorker terminates the worker if setParameters fails or cancel happens mid-init', async () => {
  let terminatedOnError = 0
  await assert.rejects(
    () =>
      initOcrWorker(
        async () => ({
          PSM: { SINGLE_BLOCK: '6' },
          createWorker: async () => ({
            setParameters: async () => {
              throw new Error('param fail')
            },
            terminate: async () => {
              terminatedOnError++
            },
          }),
        }),
        PATHS,
        'ABC',
        () => false,
      ),
    /param fail/,
  )
  assert.equal(terminatedOnError, 1)

  let cancelled = false
  let terminatedOnCancel = 0
  const worker = await initOcrWorker(
    async () => ({
      PSM: { SINGLE_BLOCK: '6' },
      createWorker: async () => {
        cancelled = true
        return {
          setParameters: async () => ({}),
          terminate: async () => {
            terminatedOnCancel++
          },
        }
      },
    }),
    PATHS,
    'ABC',
    () => cancelled,
  )
  assert.equal(worker, null)
  assert.equal(terminatedOnCancel, 1)
})

test('staff-web compareNames stays in sync with backend on hyphenated given names', () => {
  assert.equal(compareNames({ surname: 'PARK', givenNames: ['JI', 'WOO'] }, { firstName: 'Ji-woo', lastName: 'Park' }), false)
})
