import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseBackupJson, makeBackup } from './backup'
import { emptyData, sanitizeData } from './sync/merge'
import { syncWithStore, type SyncSnapshot, type SyncStore } from './sync/sync'
import { canRepeatStoredPlan, loadLogs, prependRepeatedRecipe } from './storage'
import { repeatPlanFromLog } from './brewlog/repeatPlan'
import { hasHiddenGrindFields } from './recipeListStorage'
import type { Recipe } from './types'

const recipe = { id: 'source-recipe', title: 'V60', method: 'v60', doseG: 15, waterG: 240, tempC: 92, steps: [{duration: 30, pourTo: 240}], createdAt: 1, updatedAt: 2 } satisfies Recipe
const known = { setting: '48 кликов', grinder: { id: 'timemore-c3-esp', label: 'My grinder', profileId: '01234567-89ab-4cde-8f01-23456789abcd' } }
const hidden = { ...known, grinder: { ...known.grinder, futureCalibration: { zero: 3 } } }
const futureLabel = { ...known, grinder: { ...known.grinder, label: { name: 'My grinder', locale: 'ru' } } }
const data = (grind: unknown) => ({...emptyData(), recipes: [{...recipe, grind}]})
afterEach(() => vi.unstubAllGlobals())

describe('#137: incompatible recipe grind at backup boundary', () => {
  it.each([hidden, futureLabel, {...known, futureSetting: [1,2]}, {...known, size: 'future'}, {...known, grinder: {...known.grinder, profileId: 'future'}}])('refuses a grind that would lose fields on import (%j)', grind => {
    const raw = JSON.stringify(data(grind)); expect(() => parseBackupJson(raw)).toThrow(/помол/)
    expect(() => parseBackupJson(JSON.stringify({app: 'brewmate-measurements-backup', version:1, data:JSON.parse(raw)}))).toThrow(/помол/)
  })
  it('does not mistake an own undefined projected label for retained future data', () => {
    const raw = JSON.stringify([{...recipe, grind:futureLabel}])
    expect(hasHiddenGrindFields(raw, recipe.id)).toBe(true)
  })
  it('accepts omitted and empty legacy label (intentional string normalization)', () => {
    for (const label of [undefined, '', '  ']) {
      const grind = {...known, grinder:{...known.grinder,label}}
      expect(() => parseBackupJson(JSON.stringify(data(grind)))).not.toThrow()
    }
  })
  it('accepts a round trip of ordinary data and old string settings', () => {
    const backup = makeBackup({...emptyData(), recipes: [{...recipe, grind:known}]}, {calibration:{}})
    expect(sanitizeData(parseBackupJson(JSON.stringify(backup))).recipes[0].grind).toEqual(known)
    expect(sanitizeData(parseBackupJson(JSON.stringify(data('48 кликов')))).recipes[0].grind).toEqual({setting:'48 кликов'})
    expect(sanitizeData(parseBackupJson(JSON.stringify(data(undefined)))).recipes[0].grind).toBeUndefined()
  })
})

describe('#137: raw stored cup repeat boundary', () => {
  const check = (grind: unknown) => {
    const raw = {...recipe, id:'cup', recipeId:recipe.id, startedAt:1, durationS:120, grind}
    const bytes:Record<string,string> = {'brewmate.logs.v1':JSON.stringify([raw],null,2), 'brewmate.recipes.v1':'[]', 'brewmate.deleted.v1':'{}'}
    const writes:string[] = []
    vi.stubGlobal('localStorage',{getItem:(key:string)=>bytes[key]??null,setItem:(key:string,value:string)=>{writes.push(key);bytes[key]=value}})
    return {bytes,writes,log:loadLogs()[0]}
  }
  it('refuses silently projected grind without touching source or recipes', () => {
    const {bytes,writes,log} = check(hidden)
    const before = {...bytes}
    const plan = repeatPlanFromLog(log)!
    expect(plan.grind).toEqual(known)
    expect(canRepeatStoredPlan(log)).toBe(false)
    const next = {...plan,id:'repeat',createdAt:5,updatedAt:5}
    expect(prependRepeatedRecipe(next, log, {}, new Map())).toHaveProperty('error')
    expect(writes).toEqual([]);expect(bytes).toEqual(before)
  })
  it.each([known, '48 кликов'])('allows complete and legacy snapshot (%j)', grind => {
    const {bytes,log}=check(grind);const before = bytes['brewmate.logs.v1']
    expect(canRepeatStoredPlan(log)).toBe(true)
    const next = {...repeatPlanFromLog(log)!,id:'repeat',createdAt:5,updatedAt:5}
    expect(prependRepeatedRecipe(next,log,{},new Map())).toHaveProperty('recipeId','repeat')
    expect(bytes['brewmate.logs.v1']).toBe(before)
  })
})

describe('#137: reject before incompatible server write', () => {
  const version='2026-12-01T00:00:00.000Z'
  it.each([hidden, futureLabel])('first read: no insert/update for %j', async (grind) => {
    const remote:SyncSnapshot={data:data(grind),updatedAt:version};const before=JSON.stringify(remote)
    const store:SyncStore={read:vi.fn(async()=>remote),insert:vi.fn(async()=>({inserted:true})),update:vi.fn(async()=>({updated:true}))}
    await expect(syncWithStore('test',emptyData(),store)).rejects.toThrow(/помол/)
    expect(store.insert).not.toHaveBeenCalled();expect(store.update).not.toHaveBeenCalled();expect(JSON.stringify(remote)).toBe(before)
  })
  it('CAS retry: reject newer incompatible read, never send a second write', async () => {
    const remote:SyncSnapshot={data:data(hidden),updatedAt:'2026-12-01T00:00:00.001Z'};const before=JSON.stringify(remote)
    const read=vi.fn<SyncStore['read']>().mockResolvedValueOnce({data:data(known),updatedAt:version}).mockResolvedValue(remote)
    const store:SyncStore={read,insert:vi.fn(async()=>({inserted:true})),update:vi.fn(async()=>({updated:false,error:{message:'SYNC_CAS_CONFLICT'}}))}
    await expect(syncWithStore('test',emptyData(),store)).rejects.toThrow(/помол/)
    expect(read).toHaveBeenCalledTimes(2);expect(store.insert).not.toHaveBeenCalled();expect(store.update).toHaveBeenCalledTimes(1);expect(JSON.stringify(remote)).toBe(before)
  })
  it('allows ordinary sync with current calibrated setting', async () => {
    const remote:SyncSnapshot={data:data(known),updatedAt:version}
    const store:SyncStore={read:vi.fn(async()=>remote),insert:vi.fn(async()=>({inserted:true})),update:vi.fn(async()=>({updated:true}))}
    expect((await syncWithStore('test',emptyData(),store)).recipes[0].grind).toEqual(known)
    expect(store.update).toHaveBeenCalledTimes(1)
  })
})
