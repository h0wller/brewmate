import { expect, it } from 'vitest'
import { cropFromPoints, cropSource, fullLabelCrop, validLabelCrop } from './labelCrop'

it('normalizes backwards and out-of-bounds drags to the actual image',()=>{
  const crop=cropFromPoints({x:1.2,y:.8},{x:.1,y:.3})
  expect(crop).toEqual({x:.1,y:.3,w:.9,h:.5})
  expect(validLabelCrop(crop)).toBe(true)
  expect(cropSource(1000,1000,crop)).toEqual({x:100,y:300,width:900,height:500})
})
it('rejects tap-sized, nonfinite and invalid regions; full image stays exact',()=>{
  for(const crop of [{x:0,y:0,w:.001,h:.001},{x:NaN,y:0,w:1,h:1},{x:.9,y:.9,w:.2,h:.2}]){
    expect(validLabelCrop(crop)).toBe(false)
    expect(cropSource(1080,1440,crop)).toEqual({x:0,y:0,width:1080,height:1440})
  }
  expect(cropSource(1080,1440,fullLabelCrop)).toEqual({x:0,y:0,width:1080,height:1440})
})
