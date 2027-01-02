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

type ImageHeader = {width:number;height:number}

function readPixels(image:CanvasImageSource,width:number,height:number,header:ImageHeader,signal:AbortSignal):ImageData|undefined {
  if(signal.aborted || !width || !height || !((width===header.width&&height===header.height)||(height===header.width&&width===header.height)))return
  const scale=Math.min(1,1600/Math.max(width,height))
  const canvas=document.createElement('canvas')
  canvas.width=Math.max(1,Math.round(width*scale))
  canvas.height=Math.max(1,Math.round(height*scale))
  try {
    const ctx=canvas.getContext('2d',{willReadFrequently:true})
    if(!ctx)return
    ctx.drawImage(image,0,0,canvas.width,canvas.height)
    return ctx.getImageData(0,0,canvas.width,canvas.height)
  } finally { canvas.width=0;canvas.height=0 }
}

async function photoPixels(file:File,header:ImageHeader,signal:AbortSignal):Promise<ImageData|undefined> {
  let bitmap:ImageBitmap
  try { bitmap=await createImageBitmap(file) }
  catch {
    // Match the existing local label-image fallback. Only decode the admitted
    // File via its own object URL; no network, no second image admission.
    if(signal.aborted)return
    const url=URL.createObjectURL(file)
    try {
      const image=new Image()
      image.src=url
      await image.decode()
      return readPixels(image,image.naturalWidth,image.naturalHeight,header,signal)
    } finally { URL.revokeObjectURL(url) }
  }
  try { return readPixels(bitmap,bitmap.width,bitmap.height,header,signal) }
  finally { bitmap.close() }
}

/** Photo has already passed inspectExperimentalImage in FirstBagEntry.
 * Bounded local-only read of the original; no links are fetched or followed. */
export async function readLabelQr(file: File, header: ImageHeader, signal: AbortSignal): Promise<QrClassification[]> {
  const decoder = await loadDecoder()
  if(signal.aborted)return []
  if(typeof decoder !== 'function')throw new Error('Local QR decoder unavailable')
  const pixels=await photoPixels(file,header,signal)
  if(signal.aborted||!pixels)return []
  const hits=decodeAllQr(pixels,withTileFallback(decoder),3)
  return Promise.all(hits.map(hit=>classifyQrText(hit.text)))
}
