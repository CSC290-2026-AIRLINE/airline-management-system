import { useEffect, useRef, useState } from 'react'
import type { Worker as OcrWorker } from 'tesseract.js'
import { Button } from '@staff-web/components/ui/button'
import { type MrzLines, mrzFromOcrText, passportGuide, sameRead } from './mrz-ocr.ts'
import { Message } from './pills.tsx'
import { MUTED, SECONDARY_BUTTON } from './styles.ts'

const WHITELIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<'
/** The OCR reads best with MRZ characters about 30 px high: the band is enlarged to about this width. */
const BAND_WIDTH_PX = 1400
const HINT_AFTER_MS = 20_000

type Status = 'loading' | 'scanning' | 'unsupported' | 'camera' | 'engine'

/** Crops the MRZ band out of the current video frame, enlarged, greyscaled and contrast-stretched for the OCR. */
function drawBand(video: HTMLVideoElement, canvas: HTMLCanvasElement): void {
  const w = video.videoWidth
  const h = video.videoHeight
  const g = passportGuide(w / h)
  // Exactly the outline's width: any wider and the page edge or the phone bezel is read as one more character. The MRZ
  // has about 5 % blank page on each side, so a page held a little off-centre still keeps all 44 characters.
  const sx = g.left * w
  const sw = g.width * w
  const sy = g.bandTop * h
  const sh = g.bandHeight * h
  const scale = Math.min(3, Math.max(1, BAND_WIDTH_PX / sw))
  canvas.width = Math.round(sw * scale)
  canvas.height = Math.round(sh * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  ctx.filter = 'grayscale(1) contrast(1.5)'
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height)
}

/**
 * The webcam panel of the counter check-in (a copy of customer-web's PassportScan with staff-web styling; keep the
 * logic in sync): the agent holds the passport photo page inside the outline and the MRZ
 * band is read with tesseract.js (OCR-B model in public/tessdata) until the same two lines come back twice in a row.
 * Frames and OCR text never leave the browser and are never logged. Camera and engine problems are shown here, never
 * thrown; the typed lines stay available.
 */
export function PassportScan({ onRead, onCancel }: { onRead: (lines: MrzLines) => void; onCancel: () => void }) {
  const video = useRef<HTMLVideoElement>(null)
  const read = useRef(onRead)
  // Plain http on a LAN address has no mediaDevices at all; only HTTPS and localhost do.
  const supported = typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia)
  const [status, setStatus] = useState<Status>(supported ? 'loading' : 'unsupported')
  const [cameraError, setCameraError] = useState('')
  const [aspect, setAspect] = useState(16 / 9)
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    read.current = onRead
  })

  useEffect(() => {
    const element = video.current
    if (!supported || !element) return
    let cancelled = false
    let stream: MediaStream | null = null
    let worker: OcrWorker | null = null
    const canvas = document.createElement('canvas')
    const hint = setTimeout(() => setSlow(true), HINT_AFTER_MS)
    const stopCamera = () => {
      stream?.getTracks().forEach((track) => track.stop())
      element.srcObject = null
    }

    const run = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
        if (cancelled) return stopCamera()
        element.srcObject = stream
        await element.play()
        if (cancelled) return
        setAspect(element.videoWidth / element.videoHeight || 16 / 9)
      } catch (err: unknown) {
        stopCamera()
        if (!cancelled) {
          setCameraError(err instanceof Error ? err.message : String(err))
          setStatus('camera')
        }
        return
      }

      try {
        const { createWorker, PSM } = await import('tesseract.js')
        const created = await createWorker('ocrb_int', 1, {
          // The worker fetches from inside a Web Worker, so the model URL must be absolute.
          langPath: new URL(`${import.meta.env.BASE_URL}tessdata`, window.location.href).href,
          gzip: false,
        })
        if (cancelled) return void created.terminate()
        worker = created
        await worker.setParameters({ tessedit_char_whitelist: WHITELIST, tessedit_pageseg_mode: PSM.SINGLE_BLOCK })
      } catch {
        stopCamera()
        if (!cancelled) setStatus('engine')
        return
      }
      if (cancelled) return
      setStatus('scanning')

      // One frame at a time; a read counts once the same two lines come back from the next frame too.
      let previous: MrzLines | null = null
      while (!cancelled) {
        if (element.readyState < 2) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          continue
        }
        drawBand(element, canvas)
        const { data } = await worker.recognize(canvas)
        if (cancelled) return
        const lines = mrzFromOcrText(data.text)
        if (lines && sameRead(previous, lines)) {
          // The webcam light goes off at once; the worker ends when the panel closes.
          stopCamera()
          read.current(lines)
          return
        }
        previous = lines
      }
    }

    void run().catch(() => {
      stopCamera()
      if (!cancelled) setStatus('engine')
    })

    return () => {
      cancelled = true
      clearTimeout(hint)
      stopCamera()
      void worker?.terminate()
    }
  }, [supported])

  const g = passportGuide(aspect)
  const failed = status === 'unsupported' || status === 'camera' || status === 'engine'

  return (
    <div className="flex flex-col items-start gap-2">
      <div className="relative w-full max-w-[560px] overflow-hidden rounded-[10px] border border-border bg-black" hidden={failed}>
        <video ref={video} className="block h-auto w-full" muted playsInline aria-label="Camera view for scanning the passport" />
        <div
          className="pointer-events-none absolute rounded-lg border-2 border-dashed border-[#fca311] shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]"
          aria-hidden="true"
          style={{ left: `${g.left * 100}%`, top: `${g.top * 100}%`, width: `${g.width * 100}%`, height: `${g.height * 100}%` }}
        >
          <div className="absolute inset-x-0 top-[74%] bottom-0 border-t-2 border-[#fca311] bg-[#fca311]/15" />
        </div>
      </div>

      {status === 'unsupported' ? (
        <Message tone="error" role="alert">
          This browser cannot use the camera here (it needs HTTPS or localhost). Type or paste the two lines instead.
        </Message>
      ) : null}
      {status === 'camera' ? (
        <Message tone="error" role="alert">
          Camera unavailable: {cameraError}. Type or paste the two lines instead.
        </Message>
      ) : null}
      {status === 'engine' ? (
        <Message tone="error" role="alert">
          The scanner could not load. Type or paste the two lines instead.
        </Message>
      ) : null}

      {failed ? null : (
        <p className={`m-0 ${MUTED}`} aria-live="polite">
          {status === 'loading'
            ? 'Loading scanner…'
            : 'Hold the passport photo page inside the frame, with the two lines at the bottom in the highlighted band.'}
          {status === 'scanning' && slow ? ' Hold it closer and flat, turn the screen brightness up, and avoid glare.' : null}
        </p>
      )}

      <Button variant="outline" type="button" className={SECONDARY_BUTTON} onClick={onCancel}>
        {failed ? 'Close' : 'Cancel scan'}
      </Button>
    </div>
  )
}
