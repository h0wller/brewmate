// Smoke the assembled WASM backend separately from real OCR. No remote requests.
import { chromium } from 'playwright'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import assert from 'node:assert/strict'

const bundle=resolve(import.meta.dirname,'.cache/bundle')
const ort=readdirSync(resolve(bundle,'assets')).find(n=>n.startsWith('ort.wasm.min-'))
assert(ort)
const requests=[]
const http=createServer((req,res)=>{
  const path=resolve(bundle,'.'+req.url)
  requests.push(req.url)
  if(req.url==='/')return res.end('<html lang="en"></html>')
  if(!path.startsWith(bundle+sep))return res.writeHead(403).end()
  try{
    const bytes=readFileSync(path)
    res.writeHead(200,{'Content-Type':({'.mjs':'text/javascript','.js':'text/javascript','.wasm':'application/wasm'})[extname(path)]??'application/octet-stream'})
    res.end(bytes)
  }catch{res.writeHead(404).end()}
})
http.listen(0,'127.0.0.1')
await once(http,'listening')
const origin='http://127.0.0.1:'+http.address().port
let browser
try{
  browser=await chromium.launch({executablePath:process.env.BM_CHROMIUM_PATH})
  const context=await browser.newContext({serviceWorkers:'block'})
  const forbidden=[]
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin===origin && route.request().method()==='GET')return route.continue()
    forbidden.push(url.origin)
    return route.abort()
  })
  const page=await context.newPage()
  await page.goto(origin)
  const result=await page.evaluate(async file=>{
    // Minimal ONNX ModelProto: float[2] -> Neg -> float[2], opset 13.
    const str=s=>[...new TextEncoder().encode(s)]
    const field=(key,bytes)=>[key,bytes.length,...bytes]
    const info=name=>field(10,str(name)).concat(field(18,field(10,[8,1,18,4,10,2,8,2])))
    const node=[10,1,88,18,1,89,34,3,...str('Neg')]
    const graph=[...field(10,node),18,1,71,...field(90,info('X')),...field(98,info('Y'))]
    const model=new Uint8Array([8,8,...field(58,graph),66,2,16,13])
    const ort=await import('/assets/'+file)
    ort.env.wasm.numThreads=1
    ort.env.wasm.wasmPaths=location.origin+'/wasm/'
    const session=await ort.InferenceSession.create(model,{executionProviders:['wasm']})
    const values=[]
    for(const input of [[3,-7],[42,-9]]){
      const output=await session.run({X:new ort.Tensor('float32',Float32Array.from(input),[2])})
      values.push([...output.Y.data])
    }
    await session.release()
    return values
  },ort)
  assert.deepEqual(result,[[-3,7],[-42,9]])
  assert(requests.includes('/wasm/ort-wasm-simd-threaded.wasm'))
  console.log('ORT WASM synthetic Neg graph',result)
  const optical=process.argv.includes('--ocr')
  const scan=await page.evaluate(async()=>{
    const {scan}=await import('/runtime.js')
    const canvas=document.createElement('canvas')
    canvas.width=1200
    canvas.height=500
    const ctx=canvas.getContext('2d')
    ctx.fillStyle='white'
    ctx.fillRect(0,0,1200,500)
    ctx.fillStyle='black'
    ctx.font='bold 56px sans-serif'
    ctx.fillText('COFFEE',80,120)
    ctx.fillText('СТРАНА: КОЛУМБИЯ',80,270)
    const blob=await new Promise(done=>canvas.toBlob(done))
    try{
      const {items,runtime}=await scan(new File([blob],'synthetic.png',{type:'image/png'}),AbortSignal.timeout(45000))
      return {runtime,rows:items.map(item=>item.text)}
    }catch(e){return {error:String(e)}}
  })
  assert.deepEqual(forbidden,[])
  assert(!requests.some(path=>path.includes('jsep')))
  if(optical){
    assert.equal(scan.runtime?.detProvider,'wasm',JSON.stringify(scan))
    assert.equal(scan.runtime.recProvider,'wasm')
    assert.match(scan.rows.join(' '),/COFFEE|КОЛУМБИЯ/iu)
    console.log('Synthetic OCR',scan)
  }else{
    assert(requests.some(path=>path.startsWith('/models/')),JSON.stringify({requests,scan}))
    assert.match(scan.error,/404/)
    console.log('Worker missing-model rejection',scan.error)
  }
}finally{await browser?.close();http.close()}
