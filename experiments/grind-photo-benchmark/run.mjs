// Same exact TS descriptors as the experimental branch. No app or third-party
// code import. Input is the disposable output of prepare.py.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describeMaskOpenings } from '../../src/grind/morphologyExperiment.ts'
import { describeRegionTexture } from '../../src/grind/textureExperiment.ts'
import { describeRegionSpectrum } from '../../src/grind/spectrumExperiment.ts'
import { compareBenchmarkTiles } from '../../src/grind/comparisonBenchmark.ts'
const manifest=JSON.parse(readFileSync(new URL('./manifest.json',import.meta.url),'utf8'))
const input=JSON.parse(readFileSync(process.argv[2],'utf8'))
assert.equal(input.length,20)
assert.deepEqual(input.map(x=>x.id),manifest.images.map(x=>x.id))
const methods=['morphology','texture','spectrum']
const mean=values=>values.reduce((s,x)=>s+x,0)/values.length
const records=input.map((record,i)=>{
  assert.equal(record.tiles.length,8)
  const tiles=record.tiles.map(t=>{
    const gray=Buffer.from(t.gray,'base64'),mask=Buffer.from(t.mask,'base64')
    assert.equal(gray.length,65536);assert.equal(mask.length,65536)
    const coverage=mean(mask)
    if(coverage<.02||coverage>.95)return null
    const morph=describeMaskOpenings(mask,256,256,20)
    const texture=describeRegionTexture(gray,256,256,20)
    const spectrum=describeRegionSpectrum(gray,256,20)
    if(!morph||!texture||!spectrum)return null
    return {coverage,morphology:mean(morph.map(x=>x.retained)),
      texture:-mean(texture.slice(0,2).flatMap(x=>[x.horizontal,x.vertical])),
      spectrum:spectrum.bands.filter(x=>x.minCyclesPerMm<2).reduce((s,x)=>s+x.fraction,0)}
  })
  const valid=tiles.filter(Boolean)
  console.log('FRAME',JSON.stringify({id:record.id,valid:valid.length,tiles}))
  return {...manifest.images[i],tiles}
})
const groups={}
const pairCounts={}
for(let i=0;i<records.length;i++)for(let j=i+1;j<records.length;j++){
  const a=records[i],b=records[j]
  const cross=a.setting!==b.setting
  let group
  if(a.lighting===b.lighting)group=a.lighting==='flash'?(cross?'flash_cross':'flash_same'):'no_flash_cross'
  else if(!cross)group='cross_light_same'
  else continue
  pairCounts[group]=(pairCounts[group]??0)+1
  const expected=cross?(a.setting<b.setting?'finer':'coarser'):'indistinguishable'
  for(const method of methods){
    const decision=compareBenchmarkTiles(a.tiles,b.tiles,method)
    const key=group+'/'+method
    const counts=groups[key]??={n:0,finer:0,coarser:0,indistinguishable:0,incomparable:0,orderedCorrect:0,orderedWrong:0}
    counts.n++;counts[decision]++
    if(cross&&(decision==='finer'||decision==='coarser')){
      if(decision===expected)counts.orderedCorrect++
      else counts.orderedWrong++
    }
    console.log('PAIR',JSON.stringify({group,a:a.id,b:b.id,method,decision,expected}))
  }
}
assert.deepEqual(pairCounts,{flash_same:24,flash_cross:96,cross_light_same:16,no_flash_cross:6})
console.log('BENCHMARK_COUNTS',JSON.stringify(pairCounts))
console.log('BENCHMARK_RESULT',JSON.stringify(groups))
console.log('Exploratory results only. Nominal 20px/mm warped sampling; true optical resolution and grain-size ground truth absent.')
