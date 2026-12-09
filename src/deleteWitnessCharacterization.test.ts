import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteRecipeEntry, loadRecipes } from './storage'
import type { Recipe } from './types'
const R='brewmate.recipes.v1', D='brewmate.deleted.v1'
const recipe: Recipe={id:'a',title:'Original',method:'v60',doseG:15,waterG:250,tempC:92,steps:[{duration:60,pourTo:250}],createdAt:1,updatedAt:10,grind:{setting:'24',grinder:{id:'qa'}}}
const opaque=(value:string)=>({...recipe,grind:{...recipe.grind,future:value,grinder:{id:'qa',future:{version:99,value}}}})
const other={...opaque('unrelated'),id:'b',title:'Unrelated'}
function install(row=opaque('original')){
  const slots=new Map([[R,JSON.stringify([row,other])],[D,'{}']])
  const writes:string[]=[]
  let fail:string|undefined
  vi.stubGlobal('localStorage',{
    getItem:(key:string)=>slots.get(key)??null,
    setItem:(key:string,value:string)=>{writes.push(key);if(key===fail)throw Error('quota');slots.set(key,value)}
  })
  return {slots,writes,fail:(key?:string)=>{fail=key}}
}
afterEach(()=>vi.unstubAllGlobals())
describe('recipe deletion witness characterization; PASS confirms observed behavior',()=>{
  it.each(['opaque','known'])('accepts stale %s content at same revision and removes current row',kind=>{
    const {slots,writes}=install()
    const expected=loadRecipes()[0]
    const changed=kind==='opaque'?opaque('newer opaque'):{...opaque('original'),title:'Newer title'}
    slots.set(R,JSON.stringify([changed,other]))
    expect(deleteRecipeEntry(expected,20)).toMatchObject({status:'deleted'})
    expect(JSON.parse(slots.get(R)!)).toEqual([other])
    expect(JSON.parse(slots.get(D)!)).toEqual({a:20})
    expect(writes).toEqual([D,R])
    console.log('QA137_DELETE',JSON.stringify({kind,expected,changed,remaining:JSON.parse(slots.get(R)!),markers:JSON.parse(slots.get(D)!)}))
  })
  it('refuses changed revision before writing a marker',()=>{
    const {slots,writes}=install()
    const expected=loadRecipes()[0]
    slots.set(R,JSON.stringify([{...opaque('new'),updatedAt:11},other]))
    const before=[...slots]
    expect(deleteRecipeEntry(expected,20)).toEqual({status:'failed'})
    expect([...slots]).toEqual(before)
    expect(writes).toEqual([])
  })
  it('preserves marker-first partial retry, unrelated opaque record, and original timestamp',()=>{
    const s=install()
    const expected=loadRecipes()[0]
    const before=s.slots.get(R)
    s.fail(R)
    expect(deleteRecipeEntry(expected,20)).toMatchObject({status:'marker_only',deleted:{a:20}})
    expect(s.slots.get(R)).toBe(before)
    expect(JSON.parse(s.slots.get(D)!)).toEqual({a:20})
    s.fail()
    expect(deleteRecipeEntry(expected,30)).toMatchObject({status:'deleted',deleted:{a:20}})
    expect(JSON.parse(s.slots.get(R)!)).toEqual([other])
    expect(s.writes).toEqual([D,R,R])
  })
})
