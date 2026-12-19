import { createWorker, OEM, PSM, type Worker } from 'tesseract.js'

export async function readLabelOnDevice(jpeg: string, signal: AbortSignal): Promise<string> {
  const path = new URL('/local-ocr/v7/', location.origin).href
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(45_000)])
  let worker: Worker | undefined
  let fail!: (error: unknown) => void
  const stopped = new Promise<never>((_, reject) => { fail = reject })
  const abort = () => fail(deadline.reason)
  deadline.throwIfAborted()
  deadline.addEventListener('abort', abort, { once: true })
  try {
    const init = createWorker(['eng', 'rus'], OEM.LSTM_ONLY, {
      workerPath: path + 'worker.min.js',
      corePath: path,
      langPath: path,
      workerBlobURL: false,
      errorHandler: fail,
    }).then(async loaded => {
      if (deadline.aborted) {
        await loaded.terminate()
        deadline.throwIfAborted()
      }
      worker = loaded
      return loaded
    })
    const reader = await Promise.race([init, stopped])
    await Promise.race([reader.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT }), stopped])
    const result = await Promise.race([reader.recognize(jpeg), stopped])
    return result.data.text.trim().slice(0, 4000)
  } finally {
    deadline.removeEventListener('abort', abort)
    await worker?.terminate()
  }
}
