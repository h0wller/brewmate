import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyLocalData } from './applyLocal'
import { emptyData } from './merge'
import type { GrindCheck } from '../grind/store'
const G='brewmate.grindchecks.v1', D='brewmate.deleted.v1'
const first:GrindCheck={id:'first',at:100,createdAt:100,updatedAt:110,setting:12,size:'medium',d10:400,d50:600,d90:900,n:300,source:'photo'}
const sibling:GrindCheck={...first,id:'sibling',at:120,createdAt:120,updatedAt:130,setting:15}
function install(rows:GrindCheck[],markers:Record<string,number>={},failMarker=false){
  const slots=new Map([[G,JSON.stringify(rows)],[D,JSON.stringify(markers)]])
  const writes:string[]=[]
  vi.stubGlobal('localStorage',{getItem:(k:string)=>slots.get(k)??null,setItem:(k:string,v:string)=>{writes.push(k);if(failMarker&&k===D)throw Error('QA quota');slots.set(k,v)}})
  return {slots,writes,rows:()=>JSON.parse(slots.get(G)!),markers:()=>JSON.parse(slots.get(D)!)}
}
afterEach(()=>vi.unstubAllGlobals())
describe('actual local apply grind safety (no internal dependency mocks)',()=>{
  it('keeps the target check if a requested marker write is refused',()=>{
    const s=install([first,sibling],{},true)
    const failed=applyLocalData({...emptyData(),grindChecks:[sibling],deleted:{first:140}})
    expect(failed).toContain('метки удалений')
    expect(s.markers()).toEqual({})
    console.log('QA142_MARKER_REFUSAL',JSON.stringify({failed,rows:s.rows(),writes:s.writes}))
    expect(s.rows()).toEqual([first,sibling])
  })
  it('keeps a check saved by a sibling after snapshot capture',()=>{
    const s=install([first,sibling])
    const failed=applyLocalData({...emptyData(),grindChecks:[first]})
    console.log('QA142_STALE_APPLY',JSON.stringify({failed,rows:s.rows()}))
    expect(s.rows()).toEqual([first,sibling])
  })
  it('does not resurrect a check with an already durable newer marker',()=>{
    const s=install([sibling],{first:140})
    const failed=applyLocalData({...emptyData(),grindChecks:[first,sibling]})
    expect(s.markers()).toEqual({first:140})
    console.log('QA142_STALE_REPLAY',JSON.stringify({failed,rows:s.rows(),markers:s.markers()}))
    expect(s.rows()).toEqual([sibling])
  })
  it('removes only the target on successful marker-first apply',()=>{
    const s=install([first,sibling])
    expect(applyLocalData({...emptyData(),grindChecks:[sibling],deleted:{first:140}})).toEqual([])
    expect(s.markers()).toEqual({first:140})
    expect(s.rows()).toEqual([sibling])
    expect(s.writes.indexOf(D)).toBeLessThan(s.writes.indexOf(G))
  })
})
