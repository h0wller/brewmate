import { expect, test, type Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'
import { createBrewLogProvenance } from '../src/brewlog/provenance'

const grinder = {id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const recipe: Recipe = {id:'observation-plan',title:'V60 · наблюдение',method:'v60',doseG:15,waterG:250,tempC:93,
  grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1700000000000}
const row: BrewLog = {...recipe,id:'observation-cup',recipeId:recipe.id,durationS:780,startedAt:1700000000000,createdAt:1700000780000,updatedAt:1700000780000}
const cup = {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
const journalKey = 'brewmate.logs.v1'
const observationKey = 'brewmate.observation.v1.'+JSON.stringify([cup.id,cup.createdAt,cup.startedAt])
const route = '/#/journal/'+cup.id
const readRaw = (page:Page,key:string) => page.evaluate(key=>localStorage.getItem(key),key)
const decision = (page:Page) => page.getByRole('region',{name:'Быстрая оценка'})
const actions = (page:Page) => decision(page).getByRole('group',{name:'Сохранение наблюдений'})

async function seed(page:Page) {
  await page.addInitScript(({cup,recipe,grinder})=>{
    if(!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup]))
    if(!localStorage.getItem('brewmate.recipes.v1')) localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
    if(!localStorage.getItem('brewmate.grinder.v1')) localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))
  },{cup,recipe,grinder})
}
async function open(page:Page) {
  await page.goto(route)
  const notice = page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  await decision(page).getByRole('button',{name:'Да',exact:true}).click()
  await decision(page).getByRole('button',{name:'Меньше горечи',exact:true}).click()
}
async function reportSlow(page:Page) {
  await decision(page).getByRole('group',{name:'Когда остановили таймер'}).getByRole('button',{name:'Закончил вместе с чашкой'}).click()
  await decision(page).getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:'Медленнее'}).click()
}
async function openPourFacts(page:Page) {
  await decision(page).getByText('План, фактические вливания и история',{exact:true}).click()
}
const count = (page:Page)=>decision(page).getByLabel('Сколько вливаний было на деле? (необязательно)')
const duration = (page:Page)=>decision(page).getByLabel('Общее время именно вливаний, с (необязательно)')
const save = (page:Page)=>actions(page).getByRole('button',{name:'Сохранить ответы',exact:true})
const clear = (page:Page)=>actions(page).getByRole('button',{name:'Очистить сохранённые ответы',exact:true})
const status = (page:Page)=>actions(page).getByRole('status')

test('explicit V60 answers save, reload into same analysis, and clear without rewriting cup',async({page},info)=>{
  await page.setViewportSize({width:320,height:844})
  await seed(page); await open(page)
  const journalBefore=await readRaw(page,journalKey)
  const recipesBefore=await readRaw(page,'brewmate.recipes.v1')
  const measurementBefore=await readRaw(page,'brewmate.extraction-records.v1')
  await expect(save(page)).toBeDisabled()
  await reportSlow(page)
  await openPourFacts(page)
  await count(page).fill('3')
  await duration(page).fill('40')
  expect(await readRaw(page,observationKey)).toBeNull()
  await expect(save(page)).toBeEnabled()
  await save(page).click()
  await expect(status(page)).toContainText('Ответы сохранены.')
  const record=JSON.parse((await readRaw(page,observationKey))!)
  expect(record).toMatchObject({version:1,source:'user_reported',cup:{logId:cup.id,createdAt:cup.createdAt,startedAt:cup.startedAt},
    context:{durationS:780,method:'v60'},answers:{finish:'with-timer',flow:'slow',pourCount:3,pouringDurationS:40}})
  await page.screenshot({path:info.outputPath('saved-observation.png'),fullPage:true})
  await page.reload()
  await decision(page).getByRole('button',{name:'Да',exact:true}).click()
  await decision(page).getByRole('button',{name:'Меньше горечи',exact:true}).click()
  await expect(decision(page).getByRole('button',{name:'Таймер: вместе с чашкой · изменить'})).toBeVisible()
  await expect(decision(page).getByRole('button',{name:'Слив: медленнее · изменить'})).toBeVisible()
  await expect(decision(page).getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toBeVisible()
  await openPourFacts(page)
  await expect(count(page)).toHaveValue('3')
  await expect(duration(page)).toHaveValue('40')
  await expect(save(page)).toBeDisabled()
  await clear(page).click()
  await expect(status(page)).toContainText('Ответы очищены.')
  expect(JSON.parse((await readRaw(page,observationKey))!).answers).toBeNull()
  await expect(count(page)).toHaveValue('')
  await expect(duration(page)).toHaveValue('')
  await expect(decision(page).getByRole('group',{name:'Когда остановили таймер'})).toBeVisible()
  await expect(decision(page).getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toHaveCount(0)
  await page.reload()
  await decision(page).getByRole('button',{name:'Да',exact:true}).click()
  await decision(page).getByRole('button',{name:'Меньше горечи',exact:true}).click()
  await expect(decision(page).getByRole('group',{name:'Когда остановили таймер'})).toBeVisible()
  await expect(save(page)).toBeDisabled()
  expect(await readRaw(page,journalKey)).toBe(journalBefore)
  expect(await readRaw(page,'brewmate.recipes.v1')).toBe(recipesBefore)
  expect(await readRaw(page,'brewmate.extraction-records.v1')).toBe(measurementBefore)
})

test('cross-tab saved answers supersede stale draft and deletion blocks any further save',async({page,context})=>{
  await page.setViewportSize({width:390,height:844})
  await seed(page);await open(page);await reportSlow(page)
  await expect(decision(page).getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toBeVisible()
  const other=await context.newPage()
  await open(other)
  await decision(other).getByRole('group',{name:'Когда остановили таймер'}).getByRole('button',{name:'Таймер остался включён'}).click()
  await save(other).click();await expect(status(other)).toContainText('Ответы сохранены.')
  const saved=await readRaw(other,observationKey)
  await expect(status(page)).toContainText('Ответы изменились в другой вкладке')
  await expect(save(page)).toBeDisabled()
  await expect(decision(page).getByRole('button',{name:'Таймер: остался включён · изменить'})).toBeVisible()
  await expect(decision(page).getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toHaveCount(0)
  await actions(page).getByRole('button',{name:'Отбросить черновик'}).click()
  expect(await readRaw(page,observationKey)).toBe(saved)
  await other.evaluate(id=>localStorage.setItem('brewmate.deleted.v1',JSON.stringify({[id]:Date.now()})),cup.id)
  await expect(page.getByRole('button',{name:'Сохранить ответы',exact:true})).toHaveCount(0)
  expect(await readRaw(other,observationKey)).toBe(saved)
})

test('storage write error preserves explicit draft, permits retry and never changes journal',async({page},info)=>{
  await page.setViewportSize({width:390,height:844})
  await seed(page);await open(page);await reportSlow(page)
  const original=await readRaw(page,journalKey)
  await page.evaluate(()=>{
    const real=Storage.prototype.setItem
    const holder=window as typeof window & {restoreObservationStorage?:()=>void}
    Storage.prototype.setItem=function(key,value){
      if(key.startsWith('brewmate.observation.v1.'))throw new DOMException('test storage quota','QuotaExceededError')
      return real.call(this,key,value)
    }
    holder.restoreObservationStorage=()=>{Storage.prototype.setItem=real}
  })
  await save(page).click()
  await expect(status(page)).toContainText('Сохранение наблюдения не подтверждено')
  expect(await readRaw(page,observationKey)).toBeNull()
  await expect(decision(page).getByRole('button',{name:'Слив: медленнее · изменить'})).toBeVisible()
  await expect(save(page)).toBeEnabled()
  await page.screenshot({path:info.outputPath('write-failure.png'),fullPage:true})
  await page.evaluate(()=>{(window as typeof window & {restoreObservationStorage?:()=>void}).restoreObservationStorage?.()})
  await save(page).click()
  await expect(status(page)).toContainText('Ответы сохранены.')
  expect(JSON.parse((await readRaw(page,observationKey))!).answers).toEqual({finish:'with-timer',flow:'slow'})
  expect(await readRaw(page,journalKey)).toBe(original)
})

test('guided action rereads observation bytes even before a storage event',async({page},info)=>{
  await seed(page);await open(page);await reportSlow(page)
  await decision(page).getByLabel('Настройка для пробного помола').fill('26 кликов')
  const original=await readRaw(page,'brewmate.recipes.v1')
  // Same-document write models a newer already-persisted report whose
  // cross-tab storage notification has not reached this UI yet.
  const newer = {version:1,source:'user_reported',recordedAtMs:1700000800000,
    cup:{logId:cup.id,createdAt:cup.createdAt,startedAt:cup.startedAt},
    context:{method:'v60',recipeId:recipe.id,durationS:cup.durationS,durationSource:cup.provenance.fields?.durationS},
    answers:{finish:'timer-left-running'}}
  await page.evaluate(({key,newer})=>localStorage.setItem(key,JSON.stringify(newer)),{key:observationKey,newer})
  const action=decision(page).getByRole('button',{name:process.env.VITE_BM_RECIPE_STUDY==='1'?'Заварить пробу':'Заварить пробу · помол крупнее',exact:true})
  await expect(action).toBeEnabled()
  await action.click()
  await expect(page).toHaveURL(new RegExp('#/journal/'+cup.id+'$'))
  await expect(status(page)).toContainText('Ответы изменились')
  await expect(decision(page).getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toHaveCount(0)
  expect(await readRaw(page,'brewmate.recipes.v1')).toBe(original)
  await page.screenshot({path:info.outputPath('stale-action-blocked.png'),fullPage:true})
})
