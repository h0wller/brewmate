import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BrewLog } from '../types'
import { decisionKey, DECISION_CLEARED_VALUE, sourceKey } from './cupDecision'
import { openReportSnapshot, reportWitness, sameSeriesEvidence } from './reportSnapshot'
import { seriesConclusion } from './seriesReport'
import { selectSeries } from './series'

const root: BrewLog = {
  id: 'root', title: 'V60', method: 'v60', recipeId: 'r', startedAt: 1, createdAt: 1,
  beanId: 'lot', beanRoastDate: '2026-05-01', doseG: 15, waterG: 240, tempC: 93, durationS: 150,
  steps: [{ duration: 150, pourTo: 240 }],
  grind: { setting: '24 клика', grinder: { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' } },
  waterSnapshot: { name: 'Фильтр', gh: 0, alkalinity: 15, tds: 30 },
}
const cups = [root, ...[2,3,4].map(i => ({ ...root, id: 'cup'+i, recipeId:'recipe'+i,
  createdAt:i, startedAt:i, doseG:i%2===0?15.8:15 }))]
const store = new Map<string,string>()
const journal = 'brewmate.logs.v1'
const deleted = 'brewmate.deleted.v1'
const sidecar = 'brewmate.extraction-records.v1'
beforeEach(()=>{
  store.clear()
  vi.stubGlobal('localStorage',{getItem:(key:string)=>store.get(key)??null})
  store.set(journal, JSON.stringify(cups))
  cups.forEach((cup,i)=>{
    store.set(decisionKey(cup),i%2===0?'Доработать':'Повторить')
    if(i)store.set(sourceKey(cup.recipeId!),JSON.stringify([root.id,root.createdAt]))
  })
})
afterEach(()=>vi.unstubAllGlobals())

it('captures one decision/link map for displayed verdicts, groups and conclusion',()=>{
  const first=openReportSnapshot(root)!
  expect(seriesConclusion(first.series).preferred).toBe('15,8 г')
  expect(first.series.groups[1].cups.map(c=>first.decisions.get(c.log))).toEqual(['Повторить','Повторить'])
  store.set(decisionKey(cups[1]),'Не повторять')
  expect(sameSeriesEvidence(first.witness,reportWitness(first.keys))).toBe(false)
  expect(seriesConclusion(first.series).preferred).toBe('15,8 г')
  expect(first.series.groups[1].cups.map(c=>first.decisions.get(c.log))).toEqual(['Повторить','Повторить'])
  const fresh=openReportSnapshot(root)!
  expect(seriesConclusion(fresh.series).preferred).toBeUndefined()
  expect(fresh.series.groups[1].cups.map(c=>fresh.decisions.get(c.log))).toEqual(['Не повторять','Повторить'])
})

it('tracks exact decision sentinel and trial source independently of journal and measurement bytes',()=>{
  const first=openReportSnapshot(root)!
  store.set(sidecar,'{broken')
  expect(sameSeriesEvidence(first.witness,reportWitness(first.keys))).toBe(true)
  store.set(decisionKey(cups[1]),DECISION_CLEARED_VALUE)
  expect(sameSeriesEvidence(first.witness,reportWitness(first.keys))).toBe(false)
  const second=openReportSnapshot(root)!
  expect(second.series.excluded[0].reason).toBe('Нет вердикта')
  expect(second.decisions.get(second.series.excluded[0].log)).toBe('нет вердикта')
  store.delete(decisionKey(cups[1]))
  expect(sameSeriesEvidence(second.witness,reportWitness(second.keys))).toBe(false)
  const third=openReportSnapshot(root)!
  store.delete(sourceKey(cups[3].recipeId!))
  expect(sameSeriesEvidence(third.witness,reportWitness(third.keys))).toBe(false)
  expect(openReportSnapshot(root)?.series.groups.flatMap(g=>g.cups).some(c=>c.log.id===cups[3].id)).toBe(false)
})

it('rebuilds fresh dose and note without reload; refuses a tombstoned root',()=>{
  store.set(journal,JSON.stringify(cups.map(c=>c.id===root.id?{...c,doseG:16,notes:'новая отметка'}:c)))
  const fresh=openReportSnapshot(root)!
  expect(fresh.series.root).toMatchObject({doseG:16,notes:'новая отметка'})
  store.set(deleted,JSON.stringify({[root.id]:1}))
  expect(openReportSnapshot(root)).toBeUndefined()
})

it.each([[journal,'{broken'],[deleted,'null']])('refuses malformed %s instead of rebuilding from stale UI', (key,raw)=>{
  store.set(key,raw)
  expect(openReportSnapshot(root)).toBeUndefined()
})

it('refuses an observed change while building the report',()=>{
  const key = decisionKey(cups[1])
  let reads=0
  vi.stubGlobal('localStorage',{getItem:(name:string)=>{
    const original=store.get(name)??null
    if(name===key && ++reads===1)store.set(key,'Не повторять')
    return original
  }})
  expect(openReportSnapshot(root)).toBeUndefined()
})

it('series selection consumes the witnessed reader instead of live decision or link storage',()=>{
  const snapshot=openReportSnapshot(root)!
  const read=(key:string)=>snapshot.witness.inputs[key]??null
  store.set(decisionKey(cups[1]),'Не повторять')
  store.delete(sourceKey(cups[3].recipeId!))
  const selected=selectSeries(root,cups,read)!
  expect(selected.groups[1].cups.map(cup=>cup.decision)).toEqual(['Повторить','Повторить'])
  expect(seriesConclusion(selected).preferred).toBe('15,8 г')
})
