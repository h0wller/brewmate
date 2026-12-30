import {describe,expect,it,vi} from 'vitest'
import {inspectExperimentalImage, MAX_OCR_BYTES, MAX_OCR_HEADER_BYTES} from './experimentalImageAdmission'

const jpeg=(width:number,height:number,marker=0xc0)=>Uint8Array.from([
  0xff,0xd8, 0xff,marker,0,17,8,height>>8,height&255,width>>8,width&255,3,1,0x11,0,2,0x11,0,3,0x11,0,
  0xff,0xda,0,12,3,1,0,2,0,3,0,0,63,0,0xff,0xd9,
])
function png(w:number,h:number,animated=false) {
  const b: number[]=[137,80,78,71,13,10,26,10]
  const u32=(x:number)=>[x>>>24,(x>>>16)&255,(x>>>8)&255,x&255]
  const chunk=(name:string,data:number[])=>b.push(...u32(data.length),...Array.from(name).map(s=>s.charCodeAt(0)),...data,0,0,0,0)
  chunk('IHDR',[...u32(w),...u32(h),8,2,0,0,0])
  if(animated)chunk('acTL',[0,0,0,2,0,0,0,0])
  chunk('IDAT',[0]);chunk('IEND',[])
  return Uint8Array.from(b)
}
const scan=(bytes:Uint8Array,type='image/jpeg')=>inspectExperimentalImage(new File([new Uint8Array(bytes)], 'sample', {type}))
describe('experimental OCR input admission',()=>{
 it('admits common camera JPEG and PNG by magic, before decode',async()=>{
  for(const image of [jpeg(4032,3024),jpeg(3024,4032,0xc2),png(1080,1440)]) {
   expect(await scan(image,'')).toMatchObject({ok:true})
   expect(await scan(image,'image/webp')).toMatchObject({ok:true})
  }
 })
 it.each([jpeg(8064,6048),jpeg(6001,1),png(12000,12000)])('rejects source dimensions over the pilot budget',async(bytes)=>{
  expect(await scan(bytes)).toMatchObject({ok:false,reason:'dimensions'})
 })
 it('rejects overlarge byte size before even reading a header',async()=>{
  const slice=vi.fn()
  expect(await inspectExperimentalImage({size:MAX_OCR_BYTES+1,slice} as unknown as File)).toMatchObject({ok:false,reason:'bytes'})
  expect(slice).not.toHaveBeenCalled()
 })
 it('rejects malformed or unsupported/animated images without interpreting MIME',async()=>{
  for(const bytes of [jpeg(0,200),jpeg(100,200,0xc3),jpeg(800,600).slice(0,10),png(0,600),png(1200,900,true),png(1200,900).slice(0,25),new Uint8Array([0,0,0,20,102,116,121,112,104,101,105,99])]) {
   expect((await scan(bytes)).ok).toBe(false)
  }
 })
 it('never reads beyond a bounded header or accepts a missing SOF',async()=>{
  const slice=vi.fn(()=>new Blob([new Uint8Array([0xff,0xd8,0xff,0xd9])]))
  expect((await inspectExperimentalImage({size:MAX_OCR_HEADER_BYTES+20,slice} as unknown as File)).ok).toBe(false)
  expect(slice).toHaveBeenCalledWith(0,MAX_OCR_HEADER_BYTES)
 })
})
