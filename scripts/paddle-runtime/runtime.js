// Worker-only client. The worker owns OpenCV and inference sessions.
import { createWorkerTransportClient } from './.cache/src/worker/client.ts'
import { WorkerBackedPaddleOCR } from './.cache/src/pipelines/ocr/worker-backed.ts'
import { normalizeOcrPipelineConfig, parseOcrPipelineConfigText } from './.cache/src/pipelines/ocr/config.ts'
import { DEFAULT_OCR_PIPELINE_CONFIG_TEXT } from './.cache/src/pipelines/ocr/default-config.ts'

export async function scan(photo, signal) {
  if (signal.aborted) throw signal.reason
  const root = new URL(/* @vite-ignore */ './', import.meta.url)
  const config = parseOcrPipelineConfigText(DEFAULT_OCR_PIPELINE_CONFIG_TEXT)
  for (const [key, model] of Object.entries({
    TextDetection: 'PP-OCRv5_mobile_det',
    TextRecognition: 'cyrillic_PP-OCRv5_mobile_rec',
  })) {
    const slot = config.SubModules[key]
    slot.model_name = model
    slot.model_dir = { url: new URL('models/'+model+'_onnx.tar', root).href }
  }
  const transport = createWorkerTransportClient({
    createWorker: () => new Worker(new URL('./.cache/src/pipelines/ocr/worker-entry.ts', import.meta.url), { type:'module' }),
  })
  const abort = () => transport.dispose()
  signal.addEventListener('abort', abort, {once:true})
  try {
    const ocr = new WorkerBackedPaddleOCR({
      pipelineConfig: normalizeOcrPipelineConfig(config),
      ortOptions: {backend:'wasm', numThreads:1, wasmPaths:new URL('wasm/', root).href},
    }, transport)
    const [result] = await ocr.predict(photo)
    if (signal.aborted) throw signal.reason
    return result
  } finally {
    signal.removeEventListener('abort', abort)
    transport.dispose()
  }
}
