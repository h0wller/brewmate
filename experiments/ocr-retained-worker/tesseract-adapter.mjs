import {createWorker,OEM,PSM} from 'tesseract.js'
/** Exact v7 production options, no custom OCR settings or image processing. */
export async function makeTesseractWorker(errorHandler){
 const path=new URL('/local-ocr/v7/',location.origin).href;
 const w=await createWorker(['eng','rus'],OEM.LSTM_ONLY,{
  workerPath:path+'worker.min.js',corePath:path,langPath:path,workerBlobURL:false,errorHandler
 });
 return {
  configure:()=>w.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT}),
  recognize:jpeg=>{
   if(typeof jpeg!=='string'||!jpeg.startsWith('data:image/jpeg;base64,'))throw Error('OCR_INPUT_NOT_PREPARED_JPEG');
   return w.recognize(jpeg);
  },
  terminate:()=>w.terminate(),
  // v7 createWorker.js exposes a native `worker` field, though not declared
  // in public typings. This optional R&D listener handles native crashes
  // after init; deadline remains the fallback if unavailable.
  subscribeFailure(cb){
   const raw=w.worker;
   if(!raw?.addEventListener)return ()=>{};
   const listener=e=>cb(new Error(e.message||'NATIVE_WORKER_ERROR'));
   raw.addEventListener('error',listener);raw.addEventListener('messageerror',listener);
   return ()=>{raw.removeEventListener('error',listener);raw.removeEventListener('messageerror',listener);};
  },
  // Lab-only access to the actual underlying handle, never used by normal flow.
  raw:w.worker
 };
}
