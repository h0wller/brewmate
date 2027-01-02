import {readFile} from 'node:fs/promises'
import {expect,test,type Page} from '@playwright/test'
import {stableJson} from '../src/sync/merge'
import {createBrewLogProvenance} from '../src/brewlog/provenance'
import {outcomeDigest} from '../src/brewlog/temperatureOutcome'
import {sourceKey} from '../src/brewlog/cupDecision'
import type {BrewLog} from '../src/types'

const key='brewmate.espresso-shots.v1',bagKey='brewmate.bag-ledger.v1'
const context={version:1,lot:{id:'lot',name:'Тест',createdAt:1,roastDate:'2025-02-01'},water:{id:'water',name:'Вода',gh:70},machine:'M',basket:'B',temperatureC:92,pressureBar:9,
  grind:{grinder:{id:'eureka-drogheria',label:'Моя',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'5.1'}}
const source={id:'r9-source',recordedAt:100,source:'user_reported',doseG:18,beverageG:36,seconds:28,tdsPercent:9,context}
const changed={...source,id:'r9-grind',recordedAt:200,seconds:26,tdsPercent:9.5,context:{...context,grind:{...context.grind,setting:'5.2'}}}
const other={...source,id:'r9-output',recordedAt:250,beverageG:33.8}
const trial={...source,id:'r9-sharp',recordedAt:300,beverageG:37,seconds:null,tdsPercent:null,trialOf:{contract:'espresso-output-v1',shotId:source.id,recordedAt:100,expectedOutputG:37.8}}
const {context:_unused,...contextless}=source
const legacy={...contextless,id:'r9-legacy',recordedAt:50}
const goal={version:1,sourceId:source.id,childId:other.id,pair:stableJson([source,other]),goal:'sweetness',preserve:'strength',verdict:'better',preserved:'unknown',preparationAndTastingConfirmed:true,onlyOutputChanged:true}
const sharp={version:1,goal:'sharp',childId:trial.id,pair:stableJson([source,trial]),preparationAndTastingConfirmed:true,onlyOutputChanged:true,sharpness:'less',pleasant:'preserved'}
const observation={version:1,sourceId:source.id,childId:changed.id,pair:stableJson([source,changed]),changed:'grind',goal:'sweetness',preserve:'strength',verdict:'better',preserved:'preserved',preparationAndTastingConfirmed:true}
const wire={version:5,shots:[legacy,source,changed,other,trial],outcomes:[sharp],goalObservations:[goal],grindObservations:[observation]}
const raw=JSON.stringify(wire)
const ledger=JSON.stringify([{kind:'open',bag:'A',bean:'lot',initialMg:30000},{kind:'espresso',bag:'A',revision:0,shotId:source.id,recordedAt:100,bean:'lot',lotCreatedAt:1,actualMg:18000}])
const old=JSON.stringify({version:4,shots:[legacy,source,other,trial],outcomes:[sharp],goalObservations:[goal]})
const snapshot=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
const settings=(page:Page)=>page.getByRole('region',{name:'Резервная копия'})
const dismiss=async(page:Page)=>{const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()}
const download=async(page:Page,path:string)=>{await page.goto('/#/settings');const pending=page.waitForEvent('download');await settings(page).getByRole('button',{name:'Скачать копию',exact:true}).click();await(await pending).saveAs(path);return JSON.parse(await readFile(path,'utf8'))}
const importFile=async(page:Page,file:unknown)=>settings(page).locator('input[type=file]').setInputFiles({name:'synthetic-reader.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(file))})

// Synthetic but validated existing V8 filter observation: the witness is made
// with the production kernel, never a forged checksum or a product writer.
async function temperatureFixture(){
  const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'},water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
  const cup=(id:string,doseG:number,createdAt:number):BrewLog=>{const row:BrewLog={id,recipeId:'recipe-'+id,title:'Moccamaster',method:'moccamaster',beanId:'bean',beanRoastDate:'2026-10-10',doseG,waterG:500,tempC:0,grind:{grinder,setting:'24 клика',size:'medium'},waterPlan:water,waterSnapshot:water,steps:[{duration:300,pourTo:500}],createdAt,updatedAt:createdAt,startedAt:createdAt-300000,durationS:300};return {...row,provenance:createBrewLogProvenance(row,row.createdAt)}}
  const s=cup('r9-mocca-source',30,1700000000000),c=cup('r9-mocca-child',31,s.createdAt+301000),anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
  const link=sourceKey(c.recipeId!),linkRaw=JSON.stringify([s.id,s.createdAt])
  const outcomeKey='brewmate.temperature-outcome.v8.'+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'moccamaster','doseG','low-sweetness'])
  const facts={version:8,source:'user_reported',pair:{source:anchor(s),child:anchor(c),method:'moccamaster',axis:'doseG',goal:'low-sweetness'},confirmed:true,result:'better',aroma:'preserved',recordedAt:c.createdAt+1,answers:{sourceGoalConfirmed:true,samePreparationConfirmed:true}}
  const canonical=stableJson(['moccamaster-sweetness-v8',outcomeKey,facts,s,c,grinder,linkRaw,null,null,null,null])
  const recordRaw=JSON.stringify({...facts,witness:{algorithm:'SHA-256',schema:8,digest:await outcomeDigest(canonical,globalThis.crypto.subtle)}})
  const outcomeRaw=JSON.stringify({version:1,lifecycle:'active',recordRaw})
  return {outcomeKey,outcomeRaw,logs:[c,s],recipes:[c,s].map(row=>({...row,id:row.recipeId})),profile:{grinder,calibration:{}},link,linkRaw}
}

for(const width of [320,390])test('R9 reader V5 · mixed protected backup restore and exact retry '+width,async({browser},info)=>{
  test.setTimeout(80000)
  const ctx=await browser.newContext({viewport:{width,height:740},acceptDownloads:true}),target=await browser.newContext({viewport:{width,height:740},acceptDownloads:true})
  const temp=width===390?await temperatureFixture():null
  try{
    const page=await ctx.newPage(),dest=await target.newPage()
    await page.goto('/#/journal');await dismiss(page)
    await page.evaluate(({key,raw,bagKey,ledger,temp})=>{
      localStorage.setItem(key,raw)
      if(temp){localStorage.setItem(bagKey,ledger);localStorage.setItem('brewmate.logs.v1',JSON.stringify(temp.logs));localStorage.setItem('brewmate.recipes.v1',JSON.stringify(temp.recipes));localStorage.setItem('brewmate.grinder.v1',JSON.stringify(temp.profile));localStorage.setItem(temp.link,temp.linkRaw);localStorage.setItem(temp.outcomeKey,temp.outcomeRaw)}
    },{key,raw,bagKey,ledger,temp})
    const before=await snapshot(page);await page.reload()
    const verify=async(p:Page)=>{
      const section=p.locator('.espresso-journal');await expect(section.locator(':scope > details')).toHaveCount(5)
      const row=section.locator(':scope > details').filter({has:p.getByRole('region',{name:'Сохранённые наблюдения по помолу',includeHidden:true})})
      await row.locator('summary').click();const memory=row.getByRole('region',{name:'Сохранённые наблюдения по помолу'})
      await expect(memory).toContainText('5.1 → 5.2');await expect(memory).toContainText('Больше сладости: Лучше');await expect(memory).toContainText('Сохранить крепость на вкус: Сохранилась');await expect(memory).toContainText('не новый рецепт')
      const saved=await snapshot(p),url=p.url()
      await expect(memory.getByRole('button')).toHaveCount(1)
      await memory.getByRole('button',{name:'Проверить повтор помола',exact:true}).click()
      await expect(memory).toContainText('Начни с контрольной чашки без переноса настроек')
      await expect(memory.getByRole('group',{name:'Повторить личную пробу'})).toHaveCount(0)
      await expect(memory.getByRole('button')).toHaveCount(0)
      expect(p.url()).toBe(url)
      expect(await snapshot(p)).toEqual(saved)
      await expect(row.getByRole('button',{name:'Начать с этого шота'})).toHaveCount(0)
      expect(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
    }
    await verify(page);expect((await snapshot(page))[key]).toBe(raw);expect((await snapshot(page))[bagKey]).toBe(before[bagKey])
    const file=await download(page,info.outputPath('r9-origin.json'));expect(file).toMatchObject({version:width===390?8:7,espressoShots:raw});if(temp){expect(file.ledger).toBe(ledger);const inner=JSON.parse(file.wire);expect(inner.data.temperatureOutcomes.active).toContainEqual({key:temp.outcomeKey,raw:temp.outcomeRaw})}
    await dest.goto('/#/settings');await dismiss(dest);const pristine=await snapshot(dest)
    // Unknown new journal in legacy envelope, malformed new pair, and invalid ledger all reject before any write.
    const badEnvelope={...file,version:width===390?6:5}
    for(const invalid of [badEnvelope,{...file,espressoShots:JSON.stringify({...wire,grindObservations:[{...observation,changed:'output'}]})},...(temp?[{...file,ledger:ledger.replace('18000','17900')}]:[])]){
      await importFile(dest,invalid);await expect(settings(dest).getByRole('status')).toContainText('❌ Импорт');expect(await snapshot(dest)).toEqual(pristine)
    }
    await importFile(dest,file);await expect(settings(dest).getByRole('status')).toContainText('Импорт завершён');const restored=await snapshot(dest);expect(restored[key]).toBe(raw);if(temp){expect(restored[bagKey]).toBe(ledger);expect(restored[temp.outcomeKey]).toBe(temp.outcomeRaw)}
    const conflict={...file,espressoShots:JSON.stringify({...wire,grindObservations:[{...observation,verdict:'worse'}]})}
    await importFile(dest,conflict);await expect(settings(dest).getByRole('status')).toContainText('уже сохранён другой результат');expect(await snapshot(dest)).toEqual(restored)
    // A compatible legacy-only import and an exact new-file retry cannot erase V5.
    const older={...file,version:width===390?6:5,espressoShots:old}
    await importFile(dest,older);await expect(settings(dest).getByRole('status')).toContainText('Импорт завершён');expect(await snapshot(dest)).toEqual(restored)
    await importFile(dest,file);await expect(settings(dest).getByRole('status')).toContainText('Импорт завершён');expect(await snapshot(dest)).toEqual(restored)
    const extra={...file,espressoShots:JSON.stringify({...wire,grindObservations:[observation,{...observation,goal:'dry',preserve:'sweetness',verdict:'same',preserved:'unknown'}]})}
    await dest.evaluate(key=>{const original=Storage.prototype.setItem;let attempts=0;Object.assign(window,{__r9Attempts:()=>attempts,__r9Restore:()=>{Storage.prototype.setItem=original}});Storage.prototype.setItem=function(k,v){if(k===key){attempts++;throw Error('synthetic quota')}return original.call(this,k,v)}},key)
    await importFile(dest,extra);await expect(settings(dest).getByRole('status')).toContainText('журнал эспрессо не подтверждён');expect(await dest.evaluate(()=>(window as unknown as {__r9Attempts:()=>number}).__r9Attempts())).toBe(1);expect(await snapshot(dest)).toEqual(restored)
    await dest.evaluate(()=>(window as unknown as {__r9Restore:()=>void}).__r9Restore())
    await dest.goto('/#/journal');await dest.reload();await verify(dest);expect(await snapshot(dest)).toEqual(restored)
    const again=await download(dest,info.outputPath('r9-roundtrip.json'));expect(again.version).toBe(file.version);expect(again.espressoShots).toBe(raw);if(temp){expect(again.ledger).toBe(ledger);expect(JSON.parse(again.wire).data.temperatureOutcomes).toEqual(JSON.parse(file.wire).data.temperatureOutcomes)}
  }finally{await ctx.close();await target.close()}
})
