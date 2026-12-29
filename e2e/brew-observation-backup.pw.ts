import { expect,test,type Page,type BrowserContext } from '@playwright/test'
import { readFile,writeFile } from 'node:fs/promises'
import type { BrewLog,Recipe } from '../src/types'
import { createBrewLogProvenance } from '../src/brewlog/provenance'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const recipe:Recipe={id:'observation-plan',title:'V60 · наблюдение',method:'v60',doseG:15,waterG:250,tempC:93,
  grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1700000000000}
const makeCup=(id:string):BrewLog=>{
  const row:BrewLog={...recipe,id,recipeId:recipe.id,durationS:780,startedAt:1700000000000,createdAt:1700000780000,updatedAt:1700000780000}
  return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const cup=makeCup('observation-cup')
const other=makeCup('observation-other')
const key=(row:BrewLog)=>'brewmate.observation.v1.'+JSON.stringify([row.id,row.createdAt,row.startedAt])
const raw=(page:Page,key:string)=>page.evaluate(k=>localStorage.getItem(k),key)
const backupRegion=(page:Page)=>page.getByRole('region',{name:'Резервная копия'})
const backupStatus=(page:Page)=>backupRegion(page).getByRole('status')
const decision=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const actions=(page:Page)=>decision(page).getByRole('group',{name:'Сохранение наблюдений'})
const snapshot=(page:Page)=>page.evaluate(()=>Object.fromEntries(['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1',
  ...Object.keys(localStorage).filter(k=>k.startsWith('brewmate.observation.'))].map(k=>[k,localStorage.getItem(k)])))

async function dismiss(page:Page){
  const button=page.getByRole('button',{name:'Понятно',exact:true})
  if(await button.isVisible())await button.click()
}
async function seed(page:Page,rows:BrewLog[]){
  await page.goto('/#/settings')
  await page.evaluate(({rows,recipe,grinder})=>{
    localStorage.setItem('brewmate.logs.v1',JSON.stringify(rows))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))
  },{rows,recipe,grinder})
  await page.reload()
  await dismiss(page)
}
async function openCup(page:Page,row:BrewLog=cup){
  await page.goto('/#/journal/'+row.id)
  await dismiss(page)
  const improve=decision(page).getByRole('button',{name:'Да',exact:true})
  await improve.click()
  await decision(page).getByRole('button',{name:'Меньше горечи',exact:true}).click()
}
async function saveSlow(page:Page,row:BrewLog=cup){
  await openCup(page,row)
  await expect(actions(page)).toContainText('Подтверждённые ответы входят в резервную копию файлом. Облачной синхронизации нет.')
  await expect(actions(page)).not.toContainText('Пока не входят в резервную копию')
  await decision(page).getByRole('group',{name:'Когда остановили таймер'}).getByRole('button',{name:'Закончил вместе с чашкой'}).click()
  await decision(page).getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:'Медленнее'}).click()
  await decision(page).getByText('План, фактические вливания и история',{exact:true}).click()
  await decision(page).getByLabel('Сколько вливаний было на деле? (необязательно)').fill('3')
  await decision(page).getByLabel('Общее время именно вливаний, с (необязательно)').fill('40')
  await actions(page).getByRole('button',{name:'Сохранить ответы',exact:true}).click()
  await expect(actions(page).getByRole('status')).toContainText('Ответы сохранены.')
}
async function openSettings(page:Page){
  await page.goto('/#/settings')
  await dismiss(page)
}
async function download(page:Page,path:string){
  await openSettings(page)
  const pending=page.waitForEvent('download')
  await backupRegion(page).getByRole('button',{name:'Скачать копию',exact:true}).click()
  const file=await pending
  await file.saveAs(path)
  return JSON.parse(await readFile(path,'utf8'))
}
async function upload(page:Page,path:string){
  await openSettings(page)
  await backupRegion(page).locator('input[type=file]').setInputFiles(path)
}
async function clean(context:BrowserContext){
  const page=await context.newPage()
  await openSettings(page)
  return page
}

test('actual Enso report survives file transfer, reload, exact repeat, clear and conflicting older file',async({browser},info)=>{
  test.setTimeout(60_000)
  const options={viewport:{width:390,height:844},acceptDownloads:true}
  const source=await browser.newContext(options)
  const target=await browser.newContext(options)
  const third=await browser.newContext(options)
  try{
    const src=await source.newPage()
    await seed(src,[cup])
    await saveSlow(src)
    const saved=await raw(src,key(cup))
    const path=info.outputPath('observations-v2.json')
    const data=await download(src,path)
    expect(data).toMatchObject({app:'brewmate-measurements-backup',version:2,data:{brewObservations:{version:1,active:[{key:key(cup),raw:saved}],archived:[],recovery:[]}}})
    expect(data.logs).toBeUndefined()
    const dest=await clean(target)
    await upload(dest,path)
    await expect(backupStatus(dest)).toContainText('Наблюдения Enso: добавлено 1, уже сохранено 0')
    expect(await raw(dest,key(cup))).toBe(saved)
    await dest.screenshot({path:info.outputPath('restored-backup.png'),fullPage:true})
    await dest.reload()
    await openCup(dest)
    await expect(decision(dest).getByRole('button',{name:'Таймер: вместе с чашкой · изменить'})).toBeVisible()
    await expect(decision(dest).getByRole('button',{name:'Слив: медленнее · изменить'})).toBeVisible()
    await expect(decision(dest).getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toBeVisible()
    await decision(dest).getByText('План, фактические вливания и история',{exact:true}).click()
    await expect(decision(dest).getByLabel('Сколько вливаний было на деле? (необязательно)')).toHaveValue('3')
    await expect(decision(dest).getByLabel('Общее время именно вливаний, с (необязательно)')).toHaveValue('40')
    await dest.screenshot({path:info.outputPath('restored-cup.png'),fullPage:true})
    await upload(dest,path)
    await expect(backupStatus(dest)).toContainText('Наблюдения Enso: добавлено 0, уже сохранено 1')
    expect(await raw(dest,key(cup))).toBe(saved)
    // Older ordinary backup imports journal data but never removes the new local key.
    const {brewObservations: _unused,...legacyData}=data.data
    const legacyPath=info.outputPath('legacy-v1.json')
    await writeFile(legacyPath,JSON.stringify({app:'brewmate-measurements-backup',version:1,data:legacyData}))
    await upload(dest,legacyPath)
    await expect(backupStatus(dest)).toContainText('Импорт завершён')
    await expect(backupStatus(dest)).not.toContainText('Наблюдения Enso:')
    expect(await raw(dest,key(cup))).toBe(saved)
    await openCup(dest)
    await decision(dest).getByText('План, фактические вливания и история',{exact:true}).click()
    await actions(dest).getByRole('button',{name:'Очистить сохранённые ответы',exact:true}).click()
    await expect(actions(dest).getByRole('status')).toContainText('Ответы очищены.')
    const cleared=await raw(dest,key(cup))
    expect(JSON.parse(cleared!).answers).toBeNull()
    const clearedPath=info.outputPath('observations-cleared.json')
    await download(dest,clearedPath)
    const final=await clean(third)
    await upload(final,clearedPath)
    await expect(backupStatus(final)).toContainText('Наблюдения Enso: добавлено 1, уже сохранено 0')
    expect(await raw(final,key(cup))).toBe(cleared)
    await final.reload()
    await openCup(final)
    await expect(decision(final).getByRole('group',{name:'Когда остановили таймер'})).toBeVisible()
    await expect(decision(final).getByRole('heading',{name:'Попробуй помол чуть крупнее'})).toHaveCount(0)
    await openSettings(final)
    const before=await snapshot(final)
    await backupRegion(final).locator('input[type=file]').setInputFiles(path)
    await expect(backupStatus(final)).toContainText('конфликт наблюдения Enso')
    expect(await snapshot(final)).toEqual(before)
    await final.screenshot({path:info.outputPath('stale-file-conflict.png'),fullPage:true})
    const duplicatePath=info.outputPath('duplicate-key-v2.json')
    await writeFile(duplicatePath,JSON.stringify({...data,data:{...data.data,brewObservations:{...data.data.brewObservations,
      active:[...data.data.brewObservations.active,...data.data.brewObservations.active]}}}))
    await backupRegion(final).locator('input[type=file]').setInputFiles(duplicatePath)
    await expect(backupStatus(final)).toContainText('повторяется ключ наблюдения')
    expect(await snapshot(final)).toEqual(before)
    // Real recovery download preserves malformed raw bytes verbatim, but cannot be installed.
    const recoveryRaw=' {"version":1,"version":2,"future":1e400} '
    await src.evaluate(({key,value})=>localStorage.setItem(key,value),{key:key(cup),value:recoveryRaw})
    const recoveryPath=info.outputPath('observations-recovery.json')
    const recovery=await download(src,recoveryPath)
    expect(recovery.data.brewObservations.recovery).toEqual([{key:key(cup),raw:recoveryRaw}])
    await expect(backupStatus(src)).toContainText('Обычный импорт недоступен')
    await backupRegion(final).locator('input[type=file]').setInputFiles(recoveryPath)
    await expect(backupStatus(final)).toContainText('ручного восстановления')
    expect(await snapshot(final)).toEqual(before)
  }finally{await source.close();await target.close();await third.close()}
})

test('real backup quota failure leaves confirmed prefix, reload + original file retry writes only missing report',async({browser},info)=>{
  test.setTimeout(75_000)
  const options={viewport:{width:320,height:844},acceptDownloads:true}
  const source=await browser.newContext(options)
  const target=await browser.newContext(options)
  try{
    const src=await source.newPage()
    await seed(src,[cup,other]); await saveSlow(src,cup);await saveSlow(src,other)
    const path=info.outputPath('two-observations.json')
    const wrapper=await download(src,path)
    const entries=wrapper.data.brewObservations.active as {key:string,raw:string}[]
    expect(entries).toHaveLength(2)
    const dest=await clean(target)
    await dest.evaluate(()=>{
      const real=Storage.prototype.setItem
      let writes=0
      Storage.prototype.setItem=function(key,value){
        if(key.startsWith('brewmate.observation.')&&++writes===2)throw new DOMException('test storage quota','QuotaExceededError')
        return real.call(this,key,value)
      }
    })
    await backupRegion(dest).locator('input[type=file]').setInputFiles(path)
    await expect(backupStatus(dest)).toContainText('подтверждено при записи 1 из 2')
    await expect(backupStatus(dest)).toContainText('Часть ключей могла сохраниться')
    expect(await raw(dest,entries[0]!.key)).toBe(entries[0]!.raw)
    expect(await raw(dest,entries[1]!.key)).toBeNull()
    expect(JSON.parse((await raw(dest,'brewmate.logs.v1'))!)).toHaveLength(2)
    await dest.screenshot({path:info.outputPath('partial-quota.png'),fullPage:true})
    await dest.reload()
    await openSettings(dest)
    await dest.evaluate(previous=>{
      const real=Storage.prototype.setItem
      Storage.prototype.setItem=function(key,value){
        if(key===previous)throw Error('unexpected duplicate write')
        return real.call(this,key,value)
      }
    },entries[0]!.key)
    await backupRegion(dest).locator('input[type=file]').setInputFiles(path)
    await expect(backupStatus(dest)).toContainText('Наблюдения Enso: добавлено 1, уже сохранено 1')
    for(const entry of entries)expect(await raw(dest,entry.key)).toBe(entry.raw)
    await dest.screenshot({path:info.outputPath('retry-complete.png'),fullPage:true})
  }finally{await source.close();await target.close()}
})
