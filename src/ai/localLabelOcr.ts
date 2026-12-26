import { createWorker, OEM, PSM, type Worker } from 'tesseract.js'

// TSV word rows contain page/block/paragraph/line identity and word confidence.
// Break on noise rather than inventing a phrase between two labels.
export function labelChoices(tsv: string): string[] {
  const candidates = new Map<string,number>()
  let line = '', words: string[] = [], score = 0
  const flush = () => {
    const text = words.join(' ')
    if (text.length <= 120 && (text.match(/\p{L}/gu)?.length ?? 0) >= 4) {
      candidates.set(text, Math.max(candidates.get(text) ?? 0,score / words.length))
    }
    words = []
    score = 0
  }
  for (const row of tsv.split('\n')) {
    const fields = row.split('\t')
    if (fields[0] !== '5') continue
    const id = fields.slice(1,5).join('/')
    const confidence = Number(fields[10])
    if (line !== id || !(confidence >= 60)) flush()
    line = id
    if (confidence >= 60 && fields[11]?.trim()) {
      words.push(fields[11].trim())
      score += confidence
    }
  }
  flush()
  return [...candidates.keys()].sort((a,b) => candidates.get(b)! - candidates.get(a)!)
}

export async function readLabelOnDevice(jpeg: string, signal: AbortSignal, layout: 'sparse' | 'line' = 'sparse',
  alternate?: () => Promise<string>, preferRussian = false,
  onChoices?: (lines:string[])=>void): Promise<string> {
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
    const init = createWorker(preferRussian ? ['rus','eng'] : ['eng', 'rus'], OEM.LSTM_ONLY, {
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
    const recognize = (image:string) => reader.recognize(image,{}, {text:true,tsv:!!onChoices})
    const result = await Promise.race([recognize(jpeg), stopped])
    ensureRunning()
    const finish = (data:typeof result.data) => {
      if (onChoices && data.tsv) onChoices(labelChoices(data.tsv))
      return data.text.trim().slice(0,4000)
    }
    const original = result.data.text.trim()
    // Keep both passes within the same deadline and worker. Never concatenate
    // conflicting OCR readings into one set of coffee facts.
    if (!alternate || (original && result.data.confidence >= 80)) return finish(result.data)
    const image = await Promise.race([alternate().catch(() => null), stopped])
    ensureRunning()
    if (!image) return finish(result.data)
    const retry = await Promise.race([recognize(image), stopped])
    ensureRunning()
    const improved = retry.data.text.trim().slice(0,4000)
    return finish(improved && (!original || retry.data.confidence > result.data.confidence) ? retry.data : result.data)
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
    await worker?.terminate()
  }
}
