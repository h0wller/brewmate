import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, sanitizeData, mergeData, stableJson } from './sync/merge'
import { readLocalSyncData, mergeLocalBackup, applyLocalData } from './sync/applyLocal'
import { syncWithStore } from './sync/sync'
import type { SyncWrite } from './sync/sync'
import { prepareLocalBackupDownload, parseBackupJson } from './backup'
import { emptyProfile } from './grinders/profile'
import type { Recipe, BeanProfile } from './types'
const key = 'brewmate.recipes.v1'
const beanKey = 'brewmate.beans.v1'
const recipe: Recipe = {
  id:'recipe-a', title:'A', method:'v60', doseG:15, waterG:250, tempC:92,
  steps:[{duration:60,pourTo:250}], createdAt:1, updatedAt:10,
  grind:{setting:'24',grinder:{id:'qa-grinder'}}
}
const opaque = (value:string) => ({
  ...recipe, grind:{...recipe.grind, future:value, grinder:{id:'qa-grinder', future:{version:99,value}}}
})
const bean: BeanProfile = {id:'bean-a',name:'Saved original',createdAt:100,updatedAt:110}
function install(initial: Record<string,string> = {}) {
  const slots = new Map(Object.entries(initial))
  vi.stubGlobal('localStorage', {
    getItem:(k:string)=>slots.get(k)??null,
    setItem:(k:string,v:string)=>slots.set(k,v),
    removeItem:(k:string)=>slots.delete(k)
  })
  return slots
}
afterEach(()=>vi.unstubAllGlobals())
describe('backup and merge revision boundaries (characterization, not fix)',()=>{
  it('erases different opaque same-revision witnesses before choosing a winner',()=>{
    const local=opaque('local'), remote=opaque('remote')
    const slots=install({[key]:JSON.stringify([local])})
    const backup={app:'brewmate',version:1,recipes:[remote]}
    const incoming=sanitizeData(parseBackupJson(JSON.stringify(backup)))
    const current=readLocalSyncData(emptyData())
    expect(stableJson(local)).not.toBe(stableJson(remote))
    expect(current.recipes[0]).toEqual(incoming.recipes[0])
    expect(mergeLocalBackup(emptyData(),incoming).recipes).toEqual(current.recipes)
    expect(applyLocalData(mergeLocalBackup(emptyData(),incoming))).toEqual([])
    const saved=JSON.parse(slots.get(key)!)[0]
    expect(saved.updatedAt).toBe(10)
    expect(saved.grind).not.toHaveProperty('future')
    expect(saved.grind.grinder).not.toHaveProperty('future')
    console.log('QA137_TIE',JSON.stringify({local,remote,saved}))
  })
  it('keeps ordinary known-field tie behavior and confirmed deletion control',()=>{
    const local={...emptyData(),recipes:[{...recipe,title:'Local'}]}
    const remote={...emptyData(),recipes:[{...recipe,title:'Remote'}]}
    expect(mergeData(local,remote).recipes).toEqual(local.recipes)
    expect(mergeData(remote,local).recipes).toEqual(remote.recipes)
    expect(mergeData(local,{...remote,deleted:{[recipe.id]:10}}).recipes).toEqual([])
  })
  it('restores an optimistic ordinary backup in a fresh profile and can publish the draft on equal revision',async()=>{
    const original=install({[beanKey]:JSON.stringify([bean])})
    const draft={...bean,name:'Unsaved optimistic draft'}
    const backup=prepareLocalBackupDownload({...emptyData(),beans:[draft]},emptyProfile(),'2026-12-09T12:00:00.000Z')
    expect(backup.filename).toBe('brewmate-2026-12-09.json')
    expect(JSON.parse(original.get(beanKey)!)).toEqual([bean])
    const incoming=sanitizeData(parseBackupJson(backup.text))
    const fresh=install()
    expect(applyLocalData(mergeLocalBackup(emptyData(),incoming))).toEqual([])
    const restored=JSON.parse(fresh.get(beanKey)!)
    expect(restored).toEqual([draft])
    const token='2026-12-09T10:00:00.000Z'
    const writes:SyncWrite[]=[]
    const update=vi.fn(async(row:SyncWrite,expected:string|null)=>{
      expect(expected).toBe(token);writes.push(row);return {updated:true}
    })
    const result=await syncWithStore('synthetic-only',readLocalSyncData({...emptyData(),beans:restored}),{
      read:async()=>({data:{...emptyData(),beans:[bean]},updatedAt:token}),
      insert:async()=>{throw Error('unexpected insert')},update
    },()=>Date.parse('2026-12-09T12:00:00.000Z'))
    expect(update).toHaveBeenCalledTimes(1)
    expect(writes[0].data.beans).toEqual([draft])
    expect(result.beans).toEqual([draft])
    expect(mergeData({...emptyData(),beans:[bean]},{...emptyData(),beans:[draft]}).beans).toEqual([bean])
    console.log('QA131_RESTORE_TIE',JSON.stringify({source:bean,backup:incoming.beans,restored,proposedCas:writes[0].data.beans,expectedToken:token}))
  })
})
