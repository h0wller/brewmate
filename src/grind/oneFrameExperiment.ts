/** Controlled same-frame experiment only; no runtime use.
 * Reference edges must be intentionally provided in the sample plane.
 * A sharp nearby reference does not establish focus at every coffee pixel.
 */
import { describeMaskOpenings } from './morphologyExperiment'

export type Rect = { x: number; y: number; size: number }
export type PairLayout = { a: Rect; b: Rect; referenceA: Rect; referenceB: Rect }
export type PairResult =
  | { decision: 'incomparable'; reason: 'geometry' | 'reference' | 'focus' | 'lighting' | 'density' }
  | { decision: 'finer' | 'coarser' | 'indistinguishable'; scoreA: number; scoreB: number }

type Reference = { dark: number; light: number; sharp: boolean }
const MAX_PIXELS = 1024 * 1024
const reject = (reason: Extract<PairResult, {decision: 'incomparable'}>['reason']): PairResult =>
  ({ decision: 'incomparable', reason })

function median8(values: number[]) {
  values.sort((a,b)=>a-b)
  return (values[3]+values[4])/2
}

function reference(gray: Uint8Array, width: number, rect: Rect): Reference | null {
  const dark: number[] = [], light: number[] = []
  let sharpRows = 0
  for (let y=0;y<32;y++) {
    const row=(rect.y+y)*width+rect.x
    const d=median8(Array.from(gray.subarray(row,row+8)))
    const l=median8(Array.from(gray.subarray(row+24,row+32)))
    if (d<8 || l>247 || l-d<64) return null
    dark.push(d); light.push(l)
    let previous=0, intermediate=0, ordered=true
    for(let x=0;x<32;x++) {
      const v=(gray[row+x]-d)/(l-d)
      const state=v<=0.1?0:v>=0.9?2:1
      if(state<previous) ordered=false
      previous=state
      if(state===1) intermediate++
    }
    if(ordered && intermediate<=2) sharpRows++
  }
  if(Math.max(...dark)-Math.min(...dark)>12 || Math.max(...light)-Math.min(...light)>12) return null
  return {dark:dark.reduce((s,v)=>s+v,0)/32,light:light.reduce((s,v)=>s+v,0)/32,sharp:sharpRows>=28}
}

function sample(gray: Uint8Array,width:number,rect:Rect,ref:Reference) {
  const mask=new Uint8Array(128*128)
  const threshold=(ref.dark+ref.light)/2
  let count=0
  for(let y=0;y<128;y++)for(let x=0;x<128;x++){
    const v=gray[(rect.y+y)*width+rect.x+x]<threshold?1:0
    mask[y*128+x]=v
    count+=v
  }
  return {mask,coverage:count/mask.length}
}
function overlap(a:Rect,b:Rect) {
  return a.x<b.x+b.size && b.x<a.x+a.size && a.y<b.y+b.size && b.y<a.y+a.size
}

export function compareOneFrame(gray: Uint8Array, width: number, height: number, layout: PairLayout): PairResult {
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<=0||height<=0||
      width*height>MAX_PIXELS||gray.length!==width*height) return reject('geometry')
  const rects=[layout.a,layout.b,layout.referenceA,layout.referenceB]
  for(let i=0;i<rects.length;i++){
    const r=rects[i]
    if(!Number.isSafeInteger(r.x)||!Number.isSafeInteger(r.y)||r.x<0||r.y<0||
        r.size!==(i<2?128:32)||r.x+r.size>width||r.y+r.size>height||
        rects.slice(0,i).some(other=>overlap(r,other))) return reject('geometry')
  }
  const a=reference(gray,width,layout.referenceA),b=reference(gray,width,layout.referenceB)
  if(!a||!b)return reject('reference')
  if(!a.sharp||!b.sharp)return reject('focus')
  if(Math.abs(a.dark-b.dark)>20||Math.abs(a.light-b.light)>20)return reject('lighting')
  const x=sample(gray,width,layout.a,a),y=sample(gray,width,layout.b,b)
  const low=Math.min(x.coverage,y.coverage),high=Math.max(x.coverage,y.coverage)
  if(low<0.03||high>0.35||high-low>0.03||high/low>1.3)return reject('density')
  // The reused API labels widths in mm; 16 is only a fixed nominal
  // parameter here to select 4/8/16/32 pixel windows. No physical scale
  // or micron estimate is inferred or returned.
  const m=describeMaskOpenings(x.mask,128,128,16),n=describeMaskOpenings(y.mask,128,128,16)
  if(!m||!n)return reject('density')
  const scoreA=m.reduce((s,v)=>s+v.retained,0)/m.length
  const scoreB=n.reduce((s,v)=>s+v.retained,0)/n.length
  const delta=scoreA-scoreB
  return {decision:delta>0.05?'coarser':delta< -0.05?'finer':'indistinguishable',scoreA,scoreB}
}
