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

// Stage3 fixtures use the accepted pure kernel; no production save path exists.
import { parseBackupJson } from '../src/backup'
import { planOutcomeSave } from '../src/brewlog/temperatureOutcome'
import { storedOutcomeRaw } from '../src/brewlog/backupTemperatureOutcomes'
import { repeatPlanFromLog } from '../src/brewlog/repeatPlan'
import { sourceKey } from '../src/brewlog/cupDecision'
const outcomeWater={name:'Своя',gh:60,alkalinity:40,tds:100}
const outcomeCup=(id:string,tempC:number,createdAt:number):BrewLog=>{
  const row:BrewLog={...recipe,id,recipeId:'recipe-'+id,tempC,doseG:15,waterG:250,
    beanId:'outcome-bean',beanRoastDate:'2026-12-01',waterPlan:outcomeWater,waterSnapshot:outcomeWater,
    durationS:180,startedAt:createdAt-180000,createdAt,updatedAt:createdAt,notes:'Private source note'}
  return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}
}
const ocA=outcomeCup('outcome-a',93,1700000000000),ocB=outcomeCup('outcome-b',92,ocA.createdAt+181000)
const ocC=outcomeCup('outcome-c',93,ocB.createdAt+181000),ocD=outcomeCup('outcome-d',92,ocC.createdAt+181000)
const ocAnchor=(row:BrewLog)=>({logId:row.id,createdAt:row.createdAt,startedAt:row.startedAt})
const ocLink=(row:BrewLog)=>JSON.stringify([row.id,row.createdAt])
async function outcomeEntry(a=ocA,b=ocB){
  const basis={pair:{source:ocAnchor(a),child:ocAnchor(b),goal:'bitter' as const},
    sourceRow:JSON.stringify(a),childRow:JSON.stringify(b),sourcePlan:JSON.stringify(repeatPlanFromLog(a)),childPlan:JSON.stringify(repeatPlanFromLog(b)),
    link:ocLink(a),sourceDecision:null,childDecision:null,sourceObservation:null,childObservation:null,
    answers:{flow:'normal' as const,finish:null,pourCount:null,pouringDurationS:null}}
  const p=await planOutcomeSave({basis,result:'better',confirmed:true,recordedAt:b.createdAt+1,expectedRaw:null},globalThis.crypto.subtle)
  if(p.kind!=='write')throw Error('fixture')
  return {key:p.key,raw:storedOutcomeRaw(p.raw,'active')}
}
async function seedOutcome(page:Page,rows:BrewLog[],entries:{key:string;raw:string}[]){
  await page.goto('/#/settings')
  await page.evaluate(({rows,entries,grinder,links})=>{
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([...rows].sort((a,b)=>b.createdAt-a.createdAt)))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify(rows.map(row=>({...row,id:row.recipeId}))))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))
    for(const entry of [...entries,...links])localStorage.setItem(entry.key,entry.raw)
  },{rows,entries,grinder,links:[{key:sourceKey(ocB.recipeId!),raw:ocLink(ocA)},...(rows.includes(ocD)?[{key:sourceKey(ocD.recipeId!),raw:ocLink(ocC)}]:[])]})
  await page.reload();await dismiss(page)
}
const allOutcomeBytes=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(key=>[
  'brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.grinder.v1','brewmate.extraction-records.v1'].includes(key)||
  ['brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.v1.','brewmate.trial-source.v1.'].some(prefix=>key.startsWith(prefix))).sort().map(key=>[key,localStorage.getItem(key)])))
test('actual V3 outcome file transfer and exact duplicate, legacy conflict and archived recovery',async({browser},info)=>{
  test.setTimeout(60_000)
  const options={viewport:{width:390,height:844},acceptDownloads:true}
  const source=await browser.newContext(options),target=await browser.newContext(options),third=await browser.newContext(options)
  try {
    const aa=await outcomeEntry(),src=await source.newPage()
    await seedOutcome(src,[ocA,ocB],[aa])
    const original=await allOutcomeBytes(src)
    const path=info.outputPath('outcome-v3.json'),data=await download(src,path)
    expect(data).toMatchObject({app:'brewmate-measurements-backup',version:3,data:{temperatureOutcomes:{version:1,active:[aa],archived:[],recovery:[]}}})
    expect(await allOutcomeBytes(src)).toEqual(original)
    expect(()=>parseBackupJson(JSON.stringify(data))).toThrow(/Формат/)
    const dest=await clean(target)
    await upload(dest,path)
    await expect(backupStatus(dest)).toContainText('Результаты сравнения Enso: добавлено 1, уже сохранено 0')
    expect(await raw(dest,aa.key)).toBe(aa.raw)
    await dest.reload();await dismiss(dest)
    const reread=await download(dest,info.outputPath('outcome-reread-v3.json'))
    expect(reread.data.temperatureOutcomes).toEqual(data.data.temperatureOutcomes)
    expect(reread.data.logs).toEqual(data.data.logs)
    const beforeRepeat=await allOutcomeBytes(dest)
    await upload(dest,path)
    await expect(backupStatus(dest)).toContainText('Результаты сравнения Enso: добавлено 0, уже сохранено 1')
    expect(await allOutcomeBytes(dest)).toEqual(beforeRepeat)
    await dest.screenshot({path:info.outputPath('outcome-restored.png'),fullPage:true})
    // Legacy V1 import may not silently change a live comparison witness.
    const {temperatureOutcomes:_removed,...legacy}=data.data
    const conflict={...legacy,logs:legacy.logs.map((row:BrewLog)=>row.id===ocA.id?{...row,updatedAt:row.createdAt+100,notes:'Changed'}:row)}
    const conflictPath=info.outputPath('legacy-conflict.json');await writeFile(conflictPath,JSON.stringify(conflict))
    await upload(dest,conflictPath);await expect(backupStatus(dest)).toContainText('Импорт остановлен')
    expect(await allOutcomeBytes(dest)).toEqual(beforeRepeat)
    // Malformed duplicate incoming raw key stops before any data is written.
    const malformedPath=info.outputPath('malformed.json')
    await writeFile(malformedPath,JSON.stringify({...data,data:{...data.data,temperatureOutcomes:{...data.data.temperatureOutcomes,active:[aa,aa]}}}))
    const empty=await clean(third),emptyBefore=await allOutcomeBytes(empty)
    await upload(empty,malformedPath);await expect(backupStatus(empty)).toContainText('Импорт остановлен')
    expect(await allOutcomeBytes(empty)).toEqual(emptyBefore)
    // User deletion through the actual journal action creates the tombstone.
    await dest.goto('/#/journal/'+ocA.id)
    dest.once('dialog',dialog=>dialog.accept())
    await dest.getByRole('button',{name:'Удалить запись',exact:true}).click()
    await expect(dest).toHaveURL(/#\/journal$/)
    expect(JSON.parse((await raw(dest,'brewmate.deleted.v1'))!)[ocA.id]).toBeGreaterThanOrEqual(ocA.createdAt)
    expect(await raw(dest,aa.key)).toBe(aa.raw)
    const archivePath=info.outputPath('outcome-archived-v3.json')
    const archived=await download(dest,archivePath)
    expect(archived.data.temperatureOutcomes).toEqual({version:1,active:[],archived:[aa],recovery:[]})
    const afterDelete=await allOutcomeBytes(dest)
    await upload(dest,path);await expect(backupStatus(dest)).toContainText('Импорт остановлен')
    expect(await allOutcomeBytes(dest)).toEqual(afterDelete)
    // New profile imports archive file with tombstone, not the outcome raw;
    // a previously exported active file cannot resurrect the deleted pair.
    await upload(empty,archivePath);await expect(backupStatus(empty)).toContainText('Архивные результаты Enso остались в исходном файле')
    expect(await raw(empty,aa.key)).toBeNull()
    expect(JSON.parse((await raw(empty,'brewmate.deleted.v1'))!)[ocA.id]).toBeGreaterThanOrEqual(ocA.createdAt)
    const archivedBefore=await allOutcomeBytes(empty)
    await upload(empty,path);await expect(backupStatus(empty)).toContainText('Импорт остановлен')
    expect(await allOutcomeBytes(empty)).toEqual(archivedBefore)
  }finally{await source.close();await target.close();await third.close()}
})
test('actual V3 partial outcome write confirms prefix, retry adds only missing',async({browser},info)=>{
  test.setTimeout(60_000)
  const options={viewport:{width:320,height:844},acceptDownloads:true}
  const source=await browser.newContext(options),target=await browser.newContext(options)
  try{
    const aa=await outcomeEntry(),bb=await outcomeEntry(ocC,ocD),src=await source.newPage()
    await seedOutcome(src,[ocA,ocB,ocC,ocD],[aa,bb])
    const path=info.outputPath('two-outcomes-v3.json'),data=await download(src,path)
    expect(data.data.temperatureOutcomes.active).toHaveLength(2)
    const dest=await clean(target)
    // An unreadable dependency after core writes must be reported as partial,
    // with no personal/outcome write and no blind rollback. The fixture
    // throws once after the last actual core write (grinder profile).
    await dest.evaluate(()=>{
      const set=Storage.prototype.setItem,get=Storage.prototype.getItem
      let armed=false
      Storage.prototype.setItem=function(k,v){
        const result=set.call(this,k,v)
        if(k==='brewmate.grinder.v1')armed=true
        return result
      }
      Storage.prototype.getItem=function(k){
        if(armed&&k==='brewmate.logs.v1'){armed=false;throw new Error('fixture post-core read')}
        return get.call(this,k)
      }
    })
    await backupRegion(dest).locator('input[type=file]').setInputFiles(path)
    await expect(backupStatus(dest)).toContainText('после записи журнала не удалось подтвердить')
    await expect(backupStatus(dest)).toContainText('Часть ключей могла сохраниться')
    expect(await raw(dest,aa.key)).toBeNull();expect(await raw(dest,bb.key)).toBeNull()
    expect(await raw(dest,sourceKey(ocB.recipeId!))).toBeNull()
    expect(JSON.parse((await raw(dest,'brewmate.logs.v1'))!)).toHaveLength(4)
    await dest.reload();await dismiss(dest)
    // An actual dependent personal link failure must prevent *all* outcome
    // writes even though some core and personal keys are already committed.
    await dest.evaluate(key=>{
      const original=Storage.prototype.setItem
      Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException('fixture link quota','QuotaExceededError');return original.call(this,k,v)}
    },sourceKey(ocD.recipeId!))
    await backupRegion(dest).locator('input[type=file]').setInputFiles(path)
    await expect(backupStatus(dest)).toContainText('личные данные: не все подтверждены')
    expect(await raw(dest,aa.key)).toBeNull();expect(await raw(dest,bb.key)).toBeNull()
    await dest.reload();await dismiss(dest)
    await dest.evaluate(key=>{
      const original=Storage.prototype.setItem
      Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException('fixture quota','QuotaExceededError');return original.call(this,k,v)}
    },bb.key)
    await backupRegion(dest).locator('input[type=file]').setInputFiles(path)
    await expect(backupStatus(dest)).toContainText('подтверждено 1 из 2')
    expect(await raw(dest,aa.key)).toBe(aa.raw);expect(await raw(dest,bb.key)).toBeNull()
    await dest.screenshot({path:info.outputPath('outcome-partial.png'),fullPage:true})
    await dest.reload();await dismiss(dest)
    await backupRegion(dest).locator('input[type=file]').setInputFiles(path);await expect(backupStatus(dest)).toContainText('Результаты сравнения Enso: добавлено 1, уже сохранено 1')
    expect(await raw(dest,aa.key)).toBe(aa.raw);expect(await raw(dest,bb.key)).toBe(bb.raw)
  }finally{await source.close();await target.close()}
})
test('actual V3 combined raw recovery and dependency change during hashing refuse ordinary restore',async({browser},info)=>{
  test.setTimeout(60_000)
  const options={viewport:{width:390,height:844},acceptDownloads:true}
  const source=await browser.newContext(options),target=await browser.newContext(options)
  try {
    const aa=await outcomeEntry(),src=await source.newPage()
    await seedOutcome(src,[ocA,ocB],[aa])
    const path=info.outputPath('valid-v3.json')
    await download(src,path)
    // Lifecycle-only archive without tombstone must be an explicit recovery
    // file, never presented as safe archive-only ordinary import.
    const archived={key:aa.key,raw:storedOutcomeRaw(JSON.parse(aa.raw).recordRaw,'archived')}
    await src.evaluate(({key,raw})=>localStorage.setItem(key,raw),archived)
    const lifecyclePath=info.outputPath('lifecycle-recovery-v3.json'),lifecycle=await download(src,lifecyclePath)
    expect(lifecycle.data.temperatureOutcomes).toEqual({version:1,active:[],archived:[],recovery:[archived]})
    await expect(backupStatus(src)).toContainText('обычный импорт недоступен')
    expect(await raw(src,archived.key)).toBe(archived.raw)
    await src.evaluate(({key,raw})=>localStorage.setItem(key,raw),aa)
    const opaque={key:'brewmate.observation.v2.unknown',raw:'  {"future":1e400}\n'}
    await src.evaluate(({key,raw})=>localStorage.setItem(key,raw),opaque)
    const recoveryPath=info.outputPath('combined-v3-recovery.json'),recovery=await download(src,recoveryPath)
    expect(recovery).toMatchObject({app:'brewmate-measurements-backup',version:3,data:{
      brewObservations:{version:1,recovery:[opaque]},temperatureOutcomes:{version:1,active:[],archived:[],recovery:[aa]}}})
    expect(await raw(src,opaque.key)).toBe(opaque.raw)
    const dest=await clean(target),before=await allOutcomeBytes(dest)
    await upload(dest,lifecyclePath);await expect(backupStatus(dest)).toContainText('Импорт остановлен')
    expect(await allOutcomeBytes(dest)).toEqual(before)
    await upload(dest,recoveryPath);await expect(backupStatus(dest)).toContainText('Импорт остановлен')
    expect(await allOutcomeBytes(dest)).toEqual(before)
    // Keep the first WebCrypto hash suspended, mutate an actual raw
    // dependency in the same document, then release the hash. The fresh lock
    // preflight must veto all writes and must not overwrite the newer link.
    await dest.evaluate(()=>{
      const real=SubtleCrypto.prototype.digest
      let entered=false
      let release!:()=>void
      const gate=new Promise<void>(resolve=>{release=resolve})
      Object.assign(window,{__outcomeHashEntered:()=>entered,__releaseOutcomeHash:release})
      SubtleCrypto.prototype.digest=function(...args){
        if(!entered){entered=true;return gate.then(()=>real.apply(this,args))}
        return real.apply(this,args)
      }
    })
    await backupRegion(dest).locator('input[type=file]').setInputFiles(path)
    await expect.poll(()=>dest.evaluate(()=>Boolean((window as unknown as {__outcomeHashEntered:()=>boolean}).__outcomeHashEntered()))).toBe(true)
    const newLink={key:sourceKey(ocB.recipeId!),raw:ocLink(ocC)}
    await dest.evaluate(({key,raw})=>{
      localStorage.setItem(key,raw)
      ;(window as unknown as {__releaseOutcomeHash:()=>void}).__releaseOutcomeHash()
    },newLink)
    await expect(backupStatus(dest)).toContainText('Исходные данные сравнения Enso изменились')
    expect(await allOutcomeBytes(dest)).toEqual({...before,[newLink.key]:newLink.raw})
    await dest.screenshot({path:info.outputPath('stale-preflight.png'),fullPage:true})
  }finally{await source.close();await target.close()}
})
test('actual storage warning full backup includes outcome; protected raw and memory copy stay explicit',async({browser},info)=>{
  test.setTimeout(60_000)
  const context=await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true})
  try{
    const aa=await outcomeEntry(),page=await context.newPage()
    await seedOutcome(page,[ocA,ocB],[aa])
    await page.goto('/#/journal/'+ocA.id)
    const before=await allOutcomeBytes(page)
    await page.evaluate(()=>{
      const real=Storage.prototype.setItem
      Storage.prototype.setItem=function(key,value){
        if(key==='brewmate.deleted.v1'){Storage.prototype.setItem=real;throw new DOMException('fixture delete marker quota','QuotaExceededError')}
        return real.call(this,key,value)
      }
    })
    page.once('dialog',dialog=>dialog.accept())
    await page.getByRole('button',{name:'Удалить запись',exact:true}).click()
    const warning=page.locator('.storageWarn')
    await expect(warning).toBeVisible()
    expect(await allOutcomeBytes(page)).toEqual(before)
    async function warnedDownload(name:string,path:string){
      const pending=page.waitForEvent('download')
      await warning.getByRole('button',{name,exact:true}).click()
      const file=await pending;await file.saveAs(path)
      return readFile(path,'utf8')
    }
    const full=JSON.parse(await warnedDownload('Скачать копию данных',info.outputPath('warning-full-v3.json')))
    expect(full).toMatchObject({app:'brewmate-measurements-backup',version:3,data:{temperatureOutcomes:{version:1,active:[aa],archived:[],recovery:[]}}})
    expect(await allOutcomeBytes(page)).toEqual(before)
    const corrupt='{protected raw journal'
    await page.evaluate(raw=>localStorage.setItem('brewmate.logs.v1',raw),corrupt)
    expect(await warnedDownload('Скачать копию данных',info.outputPath('warning-protected-raw.json'))).toBe(corrupt)
    await expect(warning).toContainText('не полная резервная копия')
    await expect(warning).toContainText('Результаты сравнения Enso не включены')
    const recovered=JSON.parse(await warnedDownload('Скачать отдельную копию из памяти',info.outputPath('warning-memory-v3.json')))
    expect(recovered).toMatchObject({app:'brewmate-measurements-backup',version:3,data:{temperatureOutcomes:{version:1,active:[],archived:[],recovery:[aa]}}})
    await expect(warning).toContainText('обычный импорт недоступен')
    expect(await raw(page,'brewmate.logs.v1')).toBe(corrupt)
    expect(await raw(page,aa.key)).toBe(aa.raw)
    await page.screenshot({path:info.outputPath('warning-recovery-v3.png'),fullPage:true})
  }finally{await context.close()}
})

test('emergency unreadable journal keeps exact outcome recovery, not a complete backup',async({browser},info)=>{
  test.setTimeout(60_000)
  const context=await browser.newContext({viewport:{width:320,height:740},acceptDownloads:true})
  const target=await browser.newContext({viewport:{width:320,height:740},acceptDownloads:true})
  try{
    const aa=await outcomeEntry(),page=await context.newPage()
    await seedOutcome(page,[ocA,ocB],[aa])
    const before=await allOutcomeBytes(page)
    // Outcome unreadable on a healthy journal must refuse ordinary export.
    let downloads=0;page.on('download',()=>{downloads++})
    const fault=async(keys:string[])=>page.evaluate(keys=>{
      const original=Storage.prototype.getItem
      Storage.prototype.getItem=function(key){if(keys.includes(key))throw new DOMException('fixture unreadable key','SecurityError');return original.call(this,key)}
      Object.assign(window,{__restoreOutcomeRead:()=>{Storage.prototype.getItem=original}})
    },keys)
    const restore=()=>page.evaluate(()=>(window as unknown as {__restoreOutcomeRead:()=>void}).__restoreOutcomeRead())
    await fault([aa.key]);await backupRegion(page).getByRole('button',{name:'Скачать копию',exact:true}).click()
    await expect(backupStatus(page)).toContainText('Полная копия не создана')
    expect(downloads).toBe(0);await restore();expect(await allOutcomeBytes(page)).toEqual(before)
    // Unreadable journal, readable outcome: keep original outcome bytes as V3 recovery.
    await fault(['brewmate.logs.v1']);await context.setOffline(true)
    const path=info.outputPath('emergency-outcome-v3.json')
    const pending=page.waitForEvent('download');await backupRegion(page).getByRole('button',{name:'Скачать копию',exact:true}).click()
    await (await pending).saveAs(path)
    const file=JSON.parse(await readFile(path,'utf8'))
    expect(file).toMatchObject({app:'brewmate-measurements-backup',version:3,data:{logs:JSON.parse(before['brewmate.logs.v1']!),temperatureOutcomes:{version:1,active:[],archived:[],recovery:[aa]}}})
    await expect(backupStatus(page)).toContainText('полнота копии не подтверждена')
    await expect(backupStatus(page)).toContainText('обычный импорт недоступен')
    await page.screenshot({path:info.outputPath('emergency-outcome.png'),fullPage:true})
    await restore();expect(await allOutcomeBytes(page)).toEqual(before)
    const dest=await clean(target),targetBefore=await allOutcomeBytes(dest)
    await upload(dest,path);await expect(backupStatus(dest)).toContainText('Импорт остановлен');expect(await allOutcomeBytes(dest)).toEqual(targetBefore)
    // If even the outcome bytes cannot be read, the emergency cup is still useful,
    // with an explicit omission warning rather than fabricated recovery data.
    await fault(['brewmate.logs.v1',aa.key]);const omittedPending=page.waitForEvent('download')
    await backupRegion(page).getByRole('button',{name:'Скачать копию',exact:true}).click()
    const omitted=await omittedPending;expect(omitted.suggestedFilename()).toMatch(/brewmate-memory-.*\.json$/)
    const omittedPath=info.outputPath('emergency-outcome-unavailable.json');await omitted.saveAs(omittedPath)
    const memory=JSON.parse(await readFile(omittedPath,'utf8'));expect(memory.logs).toEqual(JSON.parse(before['brewmate.logs.v1']!));expect(memory).not.toHaveProperty('temperatureOutcomes')
    await expect(backupStatus(page)).toContainText('полнота копии не подтверждена');await expect(backupStatus(page)).toContainText('результаты сравнения Enso не удалось прочитать')
    await restore();expect(await allOutcomeBytes(page)).toEqual(before)
  }finally{await context.close();await target.close()}
})
