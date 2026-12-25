import { createWorker, OEM, PSM, type Worker } from 'tesseract.js'

export async function readLabelOnDevice(jpeg: string, signal: AbortSignal, layout: 'sparse' | 'line' = 'sparse'): Promise<string> {
  // AbortController is available in older WebViews where the newer static
  // AbortSignal helpers are not. Own this operation's deadline and listener.
  const abortReason = () => signal.reason ?? new DOMException('OCR cancelled', 'AbortError')
  if (signal.aborted) throw abortReason()
  const path = new URL('/local-ocr/v7/', location.origin).href
  let worker: Worker | undefined
  let stoppedReason: unknown
  let cancelled = false
  let fail!: (error: unknown) => void
  const stopped = new Promise<never>((_, reject) => { fail = reject })
  const stop = (reason: unknown) => {
    if (cancelled) return
    cancelled = true
    stoppedReason = reason
    fail(reason)
  }
  const abort = () => stop(abortReason())
  const ensureRunning = () => { if (cancelled) throw stoppedReason }
  const timer = setTimeout(() => stop(new DOMException('OCR timed out', 'TimeoutError')), 45_000)
  signal.addEventListener('abort', abort, { once: true })
  try {
    const init = createWorker(['eng', 'rus'], OEM.LSTM_ONLY, {
      workerPath: path + 'worker.min.js',
      corePath: path,
      langPath: path,
      workerBlobURL: false,
      errorHandler: stop,
    }).then(async loaded => {
      if (cancelled) {
        await loaded.terminate()
        ensureRunning()
      }
      worker = loaded
      return loaded
    })
    const reader = await Promise.race([init, stopped])
    ensureRunning()
    await Promise.race([reader.setParameters({ tessedit_pageseg_mode: layout === 'line' ? PSM.SINGLE_LINE : PSM.SPARSE_TEXT }), stopped])
    ensureRunning()
    const result = await Promise.race([reader.recognize(jpeg), stopped])
    ensureRunning()
    return result.data.text.trim().slice(0, 4000)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    await worker?.terminate()
  }
}
