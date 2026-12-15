import { useEffect, useRef, useState } from 'react'
import type { Worker as OcrWorker } from 'tesseract.js'
// Served by the app, so the scanner never loads code from a CDN (tesseract.js defaults to jsDelivr). The SIMD LSTM core
// suits OEM 1 and every browser that can open the camera; the .wasm.js build carries its own WASM.
import corePath from 'tesseract.js-core/tesseract-core-simd-lstm.wasm.js?url'
import workerPath from 'tesseract.js/dist/worker.min.js?url'
import { Button } from '@customer-web/components/ui/button'
import { type MrzLines, bandCrop, initOcrWorker, mrzFromOcrText, passportGuide, sameRead } from './mrz-ocr.ts'
import { Message } from './Message.tsx'
import styles from './flow.module.css'

const WHITELIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<'
/** The OCR reads best with MRZ characters about 30 px high: the band is enlarged to about this width. */
const BAND_WIDTH_PX = 1400
const HINT_AFTER_MS = 20_000

type Status = 'loading' | 'scanning' | 'unsupported' | 'camera' | 'engine'

/** Crops the MRZ band out of the current video frame, enlarged, greyscaled and contrast-stretched for the OCR. */
function drawBand(video: HTMLVideoElement, canvas: HTMLCanvasElement): number | null {
  const crop = bandCrop(video.videoWidth, video.videoHeight, BAND_WIDTH_PX)
  if (!crop) return null
  canvas.width = crop.width
  canvas.height = crop.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.filter = 'grayscale(1) contrast(1.5)'
  ctx.drawImage(video, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, canvas.width, canvas.height)
  return crop.aspect
}

/**
 * The webcam panel of the Passport step: the passenger holds the passport photo page inside the outline and the MRZ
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
    let lastAspect = 16 / 9
    const canvas = document.createElement('canvas')
    const hint = setTimeout(() => setSlow(true), HINT_AFTER_MS)
    const syncAspect = () => {
      if (element.videoWidth > 0 && element.videoHeight > 0) {
        const next = element.videoWidth / element.videoHeight
        if (Math.abs(next - lastAspect) > 1e-4) {
          lastAspect = next
          setAspect(next)
        }
      }
    }
    element.addEventListener('loadedmetadata', syncAspect)
    element.addEventListener('resize', syncAspect)
    const stopCamera = () => {
      stream?.getTracks().forEach((track) => track.stop())
      // Only clear our own stream: in dev, StrictMode's cancelled first run can finish after the second one started.
      if (element.srcObject === stream) element.srcObject = null
    }
    const stopWorker = () => {
      const current = worker
      worker = null
      void current?.terminate()
    }

    const run = async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
        if (cancelled) return stopCamera()
        element.srcObject = stream
        await element.play()
        if (cancelled) return
        syncAspect()
      } catch (err: unknown) {
        stopCamera()
        if (!cancelled) {
          setCameraError(err instanceof Error ? err.message : String(err))
          setStatus('camera')
        }
        return
      }

      try {
        // The worker loads these from inside a Web Worker started from a blob URL, so they must be absolute.
        const absolute = (path: string) => new URL(path, window.location.href).href
        worker = await initOcrWorker(
          () => import('tesseract.js'),
          { langPath: absolute(`${import.meta.env.BASE_URL}tessdata`), workerPath: absolute(workerPath), corePath: absolute(corePath) },
          WHITELIST,
          () => cancelled,
        )
      } catch {
        stopCamera()
        stopWorker()
        if (!cancelled) setStatus('engine')
        return
      }
      if (cancelled || !worker) return
      setStatus('scanning')

      // One frame at a time; a read counts once the same two lines come back from the next frame too.
      let previous: MrzLines | null = null
      while (!cancelled) {
        if (element.readyState < 2 || element.videoWidth <= 0 || element.videoHeight <= 0) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          continue
        }
        const frameAspect = drawBand(element, canvas)
        if (frameAspect === null) {
          await new Promise((resolve) => setTimeout(resolve, 100))
          continue
        }
        if (Math.abs(frameAspect - lastAspect) > 1e-4) {
          lastAspect = frameAspect
          setAspect(frameAspect)
        }
        const { data } = await worker.recognize(canvas)
        if (cancelled) return
        const lines = mrzFromOcrText(data.text)
        if (lines && sameRead(previous, lines)) {
          // The webcam light goes off at once and the worker ends immediately.
          stopCamera()
          stopWorker()
          read.current(lines)
          return
        }
        previous = lines
      }
    }

    void run().catch(() => {
      stopCamera()
      stopWorker()
      if (!cancelled) setStatus('engine')
    })

    return () => {
      cancelled = true
      clearTimeout(hint)
      element.removeEventListener('loadedmetadata', syncAspect)
      element.removeEventListener('resize', syncAspect)
      stopCamera()
      stopWorker()
    }
  }, [supported])

  const g = passportGuide(aspect)
  const failed = status === 'unsupported' || status === 'camera' || status === 'engine'

  return (
    <div className={styles.scan}>
      <div className={styles.scanView} hidden={failed}>
        <video ref={video} className={styles.scanVideo} muted playsInline aria-label="Camera view for scanning the passport" />
        <div
          className={styles.scanGuide}
          aria-hidden="true"
          style={{ left: `${g.left * 100}%`, top: `${g.top * 100}%`, width: `${g.width * 100}%`, height: `${g.height * 100}%` }}
        >
          <div className={styles.scanBand} />
        </div>
      </div>

      {status === 'unsupported' ? (
        <Message tone="error">
          This browser cannot use the camera here (it needs HTTPS or localhost). Type or paste the two lines instead.
        </Message>
      ) : null}
      {status === 'camera' ? <Message tone="error">Camera unavailable: {cameraError}. Type or paste the two lines instead.</Message> : null}
      {status === 'engine' ? <Message tone="error">The scanner could not load. Type or paste the two lines instead.</Message> : null}

      {failed ? null : (
        <p className={styles.scanStatus} aria-live="polite">
          {status === 'loading'
            ? 'Loading scanner…'
            : 'Hold the passport photo page inside the frame, with the two lines at the bottom in the highlighted band.'}
          {status === 'scanning' && slow ? ' Hold it closer and flat, turn the screen brightness up, and avoid glare.' : null}
        </p>
      )}

      <Button variant="outline" type="button" onClick={onCancel}>
        {failed ? 'Close' : 'Cancel scan'}
      </Button>
    </div>
  )
}
