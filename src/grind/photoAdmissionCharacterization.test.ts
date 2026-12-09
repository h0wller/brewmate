import { afterEach, describe, expect, it, vi } from 'vitest'
import { savePhotoProfile, type PhotoGrindProfile } from './store'
const K='brewmate.photo-grind-profiles.v1'
const p:PhotoGrindProfile={grinderId:'g',size:'medium',setting:20,measuredSetting:21,d50:600,updatedAt:100,checkId:'check'}
const newer={...p,setting:22,updatedAt:110,checkId:'new-check'}
const other={...p,grinderId:'other',future:{version:99,evidence:[1,2]}}
function install(raw:string,fail=false){
  let value=raw
  const write=vi.fn((key:string,next:string)=>{expect(key).toBe(K);if(fail)throw Error('quota');value=next})
  vi.stubGlobal('localStorage',{getItem:()=>value,setItem:write})
  return {read:()=>value,write}
}
afterEach(()=>vi.unstubAllGlobals())
describe('single photo profile source admission',()=>{
  it('replaces ordinary profile and preserves unrelated opaque row',()=>{
    const s=install(JSON.stringify([p,other]))
    expect(savePhotoProfile(newer)).toBe(true)
    expect(JSON.parse(s.read())).toEqual([other,newer])
  })
  it.each(['{broken',JSON.stringify({unknownVersion:9}),JSON.stringify([p,{id:'unsupported',evidence:[1,2]}]),JSON.stringify([p,p]),JSON.stringify([{...p,future:{v:99}}])])('refuses incompatible or opaque source without writing: %s',raw=>{
    const s=install(raw)
    expect(savePhotoProfile(newer)).toBe(false)
    expect(s.read()).toBe(raw)
    expect(s.write).not.toHaveBeenCalled()
  })
  it('refuses invalid desired profile without writing',()=>{
    const raw=JSON.stringify([p])
    const s=install(raw)
    expect(savePhotoProfile({...newer,d50:0})).toBe(false)
    expect(s.read()).toBe(raw)
    expect(s.write).not.toHaveBeenCalled()
  })
  it('keeps previous bytes on quota refusal',()=>{
    const raw=JSON.stringify([p])
    const s=install(raw,true)
    expect(savePhotoProfile(newer)).toBe(false)
    expect(s.read()).toBe(raw)
  })
  it('retains existing ordinary cap policy',()=>{
    const rows=Array.from({length:100},(_,i)=>({...p,grinderId:'g'+i}))
    const s=install(JSON.stringify(rows))
    expect(savePhotoProfile(newer)).toBe(true)
    expect(JSON.parse(s.read())).toEqual([...rows.slice(1),newer])
  })
  it('refuses opaque cap eviction instead of silently dropping evidence',()=>{
    const rows=Array.from({length:100},(_,i)=>({...p,grinderId:'g'+i,...(i===0?{future:{v:99}}:{})}))
    const raw=JSON.stringify(rows)
    const s=install(raw)
    expect(savePhotoProfile(newer)).toBe(false)
    expect(s.read()).toBe(raw)
    expect(s.write).not.toHaveBeenCalled()
  })
})
