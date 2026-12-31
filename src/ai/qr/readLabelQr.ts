import decoderUrl from './vendor/jsQR.js?url'
import { decodeAllQr, withTileFallback, type QrDecoder } from './decode'
import { classifyQrText, type QrClassification } from './classify'

const decoderGlobal=()=> (globalThis as {jsQR?:QrDecoder}).jsQR
let loading: Promise<QrDecoder | undefined> | undefined
// Load the original UMD as a hashed static asset. A bundler's CommonJS
// transform can otherwise hide its browser global. Only this fixed URL is used.
function loadDecoder():Promise<QrDecoder | undefined> {
  const existing=decoderGlobal()
  if(typeof existing==='function')return Promise.resolve(existing)
  if(loading)return loading
  loading=new Promise(resolve=>{
    const script=document.createElement('script')
    let settled=false
    const finish=()=>{
      if(settled)return
      settled=true;clearTimeout(timer);script.remove()
      const loaded=decoderGlobal()
      resolve(typeof loaded==='function'?loaded:undefined)
    }
    const timer=setTimeout(finish,4000)
    script.onload=finish;script.onerror=finish
    script.src=decoderUrl;script.async=true
    document.head.append(script)
  })
  return loading.finally(()=>{loading=undefined})
}

/** Photo has already passed inspectExperimentalImage in FirstBagEntry.
 * Bounded local-only read of the original; no links are fetched or followed. */
export async function readLabelQr(file: File, header: {width:number;height:number}, signal: AbortSignal): Promise<QrClassification[]> {
  const decoder = await loadDecoder()
  if(signal.aborted)return []
  if(typeof decoder !== 'function')throw new Error('Local QR decoder unavailable')
  const bitmap=await createImageBitmap(file)
  let pixels: ImageData
  try {
    if(signal.aborted || !bitmap.width || !bitmap.height || !((bitmap.width===header.width&&bitmap.height===header.height)||(bitmap.height===header.width&&bitmap.width===header.height)))return []
    const scale=Math.min(1,1600/Math.max(bitmap.width,bitmap.height))
    const canvas=document.createElement('canvas')
    canvas.width=Math.max(1,Math.round(bitmap.width*scale))
    canvas.height=Math.max(1,Math.round(bitmap.height*scale))
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    if(!ctx)return []
    ctx.drawImage(bitmap,0,0,canvas.width,canvas.height)
    pixels=ctx.getImageData(0,0,canvas.width,canvas.height)
    canvas.width=0;canvas.height=0
  } finally { bitmap.close() }
  if(signal.aborted)return []
  const hits=decodeAllQr(pixels,withTileFallback(decoder),3)
  return Promise.all(hits.map(hit=>classifyQrText(hit.text)))
}
