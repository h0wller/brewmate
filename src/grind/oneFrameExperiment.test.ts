import {describe,it,expect} from 'vitest'
import {compareOneFrame,type PairLayout,type Rect} from './oneFrameExperiment'
const W=320,H=192
const layout:PairLayout={a:{x:0,y:0,size:128},b:{x:160,y:0,size:128},
  referenceA:{x:48,y:144,size:32},referenceB:{x:208,y:144,size:32}}
function frame(a=8,b=16) {
  const gray=new Uint8Array(W*H).fill(220)
  for(const [rect,cell] of [[layout.a,a],[layout.b,b]] as const)
    for(let y=0;y<128;y++)for(let x=0;x<128;x++)
      if(x%(cell*2)<cell&&y%(cell*2)<cell)gray[(rect.y+y)*W+rect.x+x]=40
  for(const rect of [layout.referenceA,layout.referenceB])
    for(let y=0;y<32;y++)for(let x=0;x<16;x++)gray[(rect.y+y)*W+rect.x+x]=40
  return gray
}
function paint(gray:Uint8Array,rect:Rect,f:(x:number,y:number,v:number)=>number) {
  for(let y=0;y<rect.size;y++)for(let x=0;x<rect.size;x++){
    const i=(rect.y+y)*W+rect.x+x;gray[i]=f(x,y,gray[i])
  }
}
describe('controlled same-frame experiment (#213)',()=>{
  it('orders separated known-width synthetic shapes, symmetrically, without mutation',()=>{
    const gray=frame(),before=gray.slice()
    expect(compareOneFrame(gray,W,H,layout)).toMatchObject({decision:'finer'})
    expect(compareOneFrame(gray,W,H,{a:layout.b,b:layout.a,referenceA:layout.referenceB,referenceB:layout.referenceA})).toMatchObject({decision:'coarser'})
    expect(gray).toEqual(before)
  })
  it('returns indistinguishable for identical synthetic regions',()=>{
    expect(compareOneFrame(frame(8,8),W,H,layout)).toMatchObject({decision:'indistinguishable'})
  })
  it('rejects a softened reference edge independently of unchanged coffee shapes',()=>{
    const gray=frame()
    paint(gray,layout.referenceB,x=>x<12?40:x>=20?220:40+Math.round((x-11)*180/9))
    expect(compareOneFrame(gray,W,H,layout)).toEqual({decision:'incomparable',reason:'focus'})
  })
  it('rejects both softened references even if their quality is equal',()=>{
    const gray=frame()
    for(const rect of [layout.referenceA,layout.referenceB])
      paint(gray,rect,x=>x<12?40:x>=20?220:40+Math.round((x-11)*180/9))
    expect(compareOneFrame(gray,W,H,layout)).toEqual({decision:'incomparable',reason:'focus'})
  })
  it('rejects unequal reference illumination even with sharp edges',()=>{
    const gray=frame()
    paint(gray,layout.referenceB,(_x,_y,v)=>v-30)
    expect(compareOneFrame(gray,W,H,layout)).toEqual({decision:'incomparable',reason:'lighting'})
  })
  it('rejects unequal density and empty samples',()=>{
    const gray=frame()
    paint(gray,layout.b,(x,y,v)=>x<64&&y<64?40:v)
    expect(compareOneFrame(gray,W,H,layout)).toEqual({decision:'incomparable',reason:'density'})
    paint(gray,layout.b,()=>220)
    expect(compareOneFrame(gray,W,H,layout)).toEqual({decision:'incomparable',reason:'density'})
  })
  it('rejects missing contrast in the independent reference',()=>{
    const gray=frame();paint(gray,layout.referenceA,()=>220)
    expect(compareOneFrame(gray,W,H,layout)).toEqual({decision:'incomparable',reason:'reference'})
  })
  it('rejects overlap, out-of-bounds, invalid lengths and oversized frames',()=>{
    const gray=frame()
    for(const bad of [{...layout,b:layout.a},{...layout,b:{x:250,y:0,size:128}},
      {...layout,referenceA:{x:0,y:0,size:32}},{...layout,a:{...layout.a,size:127}}])
      expect(compareOneFrame(gray,W,H,bad)).toEqual({decision:'incomparable',reason:'geometry'})
    expect(compareOneFrame(gray,W,H-1,layout)).toEqual({decision:'incomparable',reason:'geometry'})
    expect(compareOneFrame(new Uint8Array(1025*1025),1025,1025,layout)).toEqual({decision:'incomparable',reason:'geometry'})
  })
})

describe('additional controls and explicit limitations',()=>{
  it('refuses clipped endpoints and large row-wise illumination drift',()=>{
    const gray=frame()
    paint(gray,layout.referenceA,x=>x<16?0:220)
    expect(compareOneFrame(gray,W,H,layout)).toEqual({decision:'incomparable',reason:'reference'})
    const other=frame()
    paint(other,layout.referenceA,(_x,y,v)=>v+Math.floor(y/2))
    expect(compareOneFrame(other,W,H,layout)).toEqual({decision:'incomparable',reason:'reference'})
  })
  it('refuses a high contrast but nonmonotone reference',()=>{
    const gray=frame()
    paint(gray,layout.referenceA,x=>x<12||x>=16&&x<20?40:220)
    expect(compareOneFrame(gray,W,H,layout)).toEqual({decision:'incomparable',reason:'focus'})
  })
  it('characterizes packing ambiguity at equal coverage and identical sharp references',()=>{
    // Each 16-square patch can equally represent four adjacent 8-square
    // patches; the image cannot encode the hidden identities.
    const gray=frame(8,16)
    expect(compareOneFrame(gray,W,H,layout)).toMatchObject({decision:'finer'})
    // This is a known negative result, not proof of grain-size accuracy.
  })
  it('characterizes sample-local smoothing that does not reach reference edges',()=>{
    const gray=frame(8,8),original=gray.slice()
    paint(gray,layout.b,(x,y,v)=>{
      if(x<2||y<2||x>=126||y>=126)return v
      let sum=0
      for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)
        sum+=original[(layout.b.y+y+dy)*W+layout.b.x+x+dx]
      return Math.round(sum/25)
    })
    // The independent reference gate cannot detect arbitrary local blur.
    const result=compareOneFrame(gray,W,H,layout)
    expect(result.decision==='incomparable'&&result.reason==='focus').toBe(false)
  })
})
