import { describe, expect, it } from 'vitest'
import type { BrewLog, LogDraft } from '../types'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from './provenance'
import { savedDraftMatches } from './savedDraftMatch'
const draft: LogDraft = {
  recipeId:'recipe',title:'V60',method:'v60',doseG:15,waterG:250,tempC:93,
  steps:[{duration:45,pourTo:45}],durationS:45,
  beanId:'bean',beanRoastDate:'2026-12-01',
  waterPlan:{name:'plan'},waterSnapshot:{name:'actual'},waterTrialTarget:{name:'target'},
  curve:[{t:0,g:0},{t:1,g:12}],finalG:12,
}
const cup = (): BrewLog => {
  const row: BrewLog={...draft,id:'123',createdAt:100000,startedAt:55000}
  return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
describe('saved draft recovery identity',()=>{
  it('accepts identical persisted evidence, ordinary JSON serialization and later sensory edits',()=>{
    expect(savedDraftMatches(JSON.parse(JSON.stringify(cup())),draft)).toBe(true)
    expect(savedDraftMatches(updateBrewLogWithProvenance(cup(),{rating:4,notes:'New note',taste:'balanced'},120000),draft)).toBe(true)
  })
  it.each(Object.keys(draft) as (keyof LogDraft)[])('rejects missing draft field %s',field=>{
    const row=cup()
    delete (row as unknown as Record<string,unknown>)[field]
    expect(savedDraftMatches(row,draft)).toBe(false)
  })
  it.each(['grind','waterTdsBand','reference','trial'] as const)('rejects unproven extra draft field %s',field=>{
    expect(savedDraftMatches({...cup(),[field]:{unknown:'value'}},draft)).toBe(false)
  })
  it('rejects timestamp/provenance conflicts and changed measured samples',()=>{
    expect(savedDraftMatches({...cup(),startedAt:55001},draft)).toBe(false)
    expect(savedDraftMatches({...cup(),createdAt:100001,startedAt:55001},draft)).toBe(false)
    expect(savedDraftMatches({...cup(),provenance:undefined},draft)).toBe(false)
    expect(savedDraftMatches({...cup(),curve:[{t:0,g:0},{t:2,g:12}]},draft)).toBe(false)
    expect(savedDraftMatches(updateBrewLogWithProvenance(cup(),{doseG:15},120000),draft)).toBe(false)
  })
})

it('new Switch selection marker and exact old already-saved draft are both recognized without backfill',()=>{
 const d:LogDraft={...draft,method:'hario-switch',waterTrialTarget:undefined}
 const row:BrewLog={...d,id:'switch',createdAt:100000,startedAt:55000}
 const current={...row,provenance:createBrewLogProvenance(row,row.createdAt)}
 expect(current.provenance.fields?.waterSnapshot).toEqual({kind:'user_selected',context:'brew_context',capturedAtMs:row.createdAt})
 expect(savedDraftMatches(current,d)).toBe(true)
 const old=structuredClone(current);delete old.provenance.fields!.waterSnapshot
 const bytes=JSON.stringify(old);expect(savedDraftMatches(old,d)).toBe(true);expect(JSON.stringify(old)).toBe(bytes)
 const invalid=structuredClone(current);invalid.provenance.fields!.waterSnapshot={kind:'user_selected',context:'brew_context',capturedAtMs:1}
 expect(savedDraftMatches(invalid,d)).toBe(false)
 expect(savedDraftMatches({...old,waterSnapshot:{name:'different'}},d)).toBe(false)
})

it('new V60 selection marker and exact old already-saved draft are both recognized without backfill',()=>{
 const d:LogDraft={...draft,method:'v60',waterTrialTarget:undefined}
 const row:BrewLog={...d,id:'v60',createdAt:100000,startedAt:55000}
 const current={...row,provenance:createBrewLogProvenance(row,row.createdAt)}
 expect(current.provenance.fields?.waterSnapshot).toEqual({kind:'user_selected',context:'brew_context',capturedAtMs:row.createdAt})
 expect(savedDraftMatches(current,d)).toBe(true)
 const old=structuredClone(current);delete old.provenance.fields!.waterSnapshot
 const bytes=JSON.stringify(old);expect(savedDraftMatches(old,d)).toBe(true);expect(JSON.stringify(old)).toBe(bytes)
 const invalid=structuredClone(current);invalid.provenance.fields!.waterSnapshot={kind:'user_selected',context:'brew_context',capturedAtMs:1}
 expect(savedDraftMatches(invalid,d)).toBe(false)
 expect(savedDraftMatches({...old,waterSnapshot:{name:'different'}},d)).toBe(false)
})
