import { createWorkerBackedPaddleOCR } from './paddle-worker-src/pipelines/ocr/worker-backed'
import { resolvePaddleOCROptions } from './paddle-worker-src/pipelines/ocr/shared'
export async function scan(file, signal) {
  if(signal.aborted) throw signal.reason
  const root = new URL('./',import.meta.url)
  let worker
  const model = 'cyrillic_PP-OCRv5_mobile_rec'
  const ocr=createWorkerBackedPaddleOCR(resolvePaddleOCROptions({
      textDetectionModelName:'PP-OCRv5_mobile_det',
      textDetectionModelAsset:{url:new URL('models/PP-OCRv5_mobile_det_onnx.tar',root).href},
      textRecognitionModelName:model,
      textRecognitionModelAsset:{url:new URL('models/'+model+'_onnx.tar',root).href},
      textDetectionBatchSize:1,textRecognitionBatchSize:1,
      ortOptions:{backend:'wasm',wasmPaths:new URL('wasm/',root).href,numThreads:1,simd:true},
  }),{createWorker:()=>{if(signal.aborted)throw signal.reason;return worker=new Worker(new URL('./paddle-worker-src/pipelines/ocr/worker-entry.ts',import.meta.url),{type:'module'})}})
  let reject
  const stopped=new Promise((_,fail)=>{reject=fail})
  const abort=()=>{worker?.terminate();reject(signal.reason)}
  signal.addEventListener('abort',abort,{once:true})
  try{
    const [result]=await Promise.race([ocr.predict(file,{textDetLimitSideLen:1440,textDetLimitType:'max',textDetMaxSideLimit:1600,textDetUnclipRatio:1.8}),stopped])
    return result
  }finally{
    signal.removeEventListener('abort',abort)
    worker?.terminate()
  }
}
