// Exact production options from main 784a796 src/ai/localLabelOcr.ts; timings
// added to a separate instrumented copy. This is supplementary, not primary benchmark.
import {createWorker,OEM,PSM} from 'tesseract.js'
export async function profileBaseline(jpeg,signal){
 const path=new URL('/local-ocr/v7/',location.origin).href;
 const deadline=AbortSignal.any([signal,AbortSignal.timeout(45000)]);
 let worker,fail;
 const stopped=new Promise((_,reject)=>{fail=reject});
 const abort=()=>fail(deadline.reason);
 deadline.throwIfAborted(); deadline.addEventListener('abort',abort,{once:true});
 const started=performance.now(); let initMs,recognizeMs,cleanupMs,text;
 try {
   const init=createWorker(['eng','rus'],OEM.LSTM_ONLY,{workerPath:path+'worker.min.js',corePath:path,langPath:path,workerBlobURL:false,errorHandler:fail}).then(async loaded=>{
    if(deadline.aborted){await loaded.terminate();deadline.throwIfAborted();}
    worker=loaded;return loaded;
   });
   const reader=await Promise.race([init,stopped]);
   await Promise.race([reader.setParameters({tessedit_pageseg_mode:PSM.SPARSE_TEXT}),stopped]);
   initMs=performance.now()-started;
   const recognition=performance.now();
   const result=await Promise.race([reader.recognize(jpeg),stopped]);
   recognizeMs=performance.now()-recognition;
   text=result.data.text.trim().slice(0,4000);
 }finally{
   const t=performance.now();deadline.removeEventListener('abort',abort);await worker?.terminate();cleanupMs=performance.now()-t;
 }
 return {text,initMs,recognizeMs,cleanupMs};
}
