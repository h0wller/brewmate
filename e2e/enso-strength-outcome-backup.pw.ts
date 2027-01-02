import {readFile,writeFile} from 'node:fs/promises'
import {expect,test,type Page} from '@playwright/test'
import type {BrewLog} from '../src/types'
import {createBrewLogProvenance} from '../src/brewlog/provenance'
import {repeatPlanFromLog} from '../src/brewlog/repeatPlan'
import {sourceKey} from '../src/brewlog/cupDecision'
import {brewObservationKey} from '../src/brewlog/brewObservation'
import {planOutcomeSave} from '../src/brewlog/temperatureOutcome'
import {storedOutcomeRaw} from '../src/brewlog/backupTemperatureOutcomes'
import {freshStrengthOutcome,planStrengthOutcomeSave,type StrengthPair} from '../src/brewlog/strengthOutcome'

// Entire source fixture is synthetic. The actual accepted comparison kernel
// prepares a valid record from exact saved reports; no Save UI yet exists.
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:30,tds:100}
const lot={id:'bean',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
function cup(id:string,doseG:number,tempC:number,createdAt:number):BrewLog{
  const row:BrewLog={id,recipeId:'recipe-'+id,title:'V60',method:'v60',beanId:lot.id,beanRoastDate:lot.roastDate,
    doseG,waterG:250,tempC,grind:{grinder,setting:'24 клика',size:'medium'},waterSnapshot:water,waterPlan:water,
    steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],
    createdAt,updatedAt:createdAt,startedAt:createdAt-180000,durationS:180}
  return {...row,provenance:createBrewLogProvenance(row,createdAt)}
}
const s=cup('s',15,93,1700000000000),c=cup('c',14.3,93,s.createdAt+181000)
const a=cup('a',15,93,c.createdAt+181000),b=cup('b',15,92,a.createdAt+181000)
const logs=[b,a,c,s]
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const link=(v:BrewLog)=>JSON.stringify([v.id,v.createdAt])
const pair:StrengthPair={source:anchor(s),child:anchor(c),axis:'doseG',goal:'too-strong'}
const answers={flow:'normal' as const,finish:'with-timer' as const,pourCount:3,pouringDurationS:180}
const observation=(row:BrewLog)=>JSON.stringify({version:1,source:'user_reported',recordedAtMs:row.createdAt,
  cup:anchor(row),context:{method:'v60',recipeId:row.recipeId,durationS:row.durationS,durationSource:row.provenance?.fields?.durationS??null},answers})
const fixed=['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.extraction-records.v1','brewmate.grinder.v1','brewmate.beans.v1','brewmate.water-profiles.v1']
const prefixes=['brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.v1.','brewmate.trial-source.v1.']
const snapshot=(page:Page)=>page.evaluate(({fixed,prefixes})=>Object.fromEntries([...new Set([...fixed,...Object.keys(localStorage).filter(key=>prefixes.some(prefix=>key.startsWith(prefix)))])].sort().map(key=>[key,localStorage.getItem(key)])),{fixed,prefixes})
const backup=(page:Page)=>page.getByRole('region',{name:'Резервная копия'})
const status=(page:Page)=>backup(page).getByRole('status')
async function settings(page:Page){await page.goto('/#/settings');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()}
async function download(page:Page,path:string){const pending=page.waitForEvent('download');await backup(page).getByRole('button',{name:'Скачать копию',exact:true}).click();await (await pending).saveAs(path);return JSON.parse(await readFile(path,'utf8'))}
async function upload(page:Page,path:string){await backup(page).locator('input[type=file]').setInputFiles(path)}
async function watch(page:Page,failKey?:string){await page.evaluate(({fixed,prefixes,failKey})=>{
  const writes:string[]=[];const set=Storage.prototype.setItem,remove=Storage.prototype.removeItem,clear=Storage.prototype.clear
  const relevant=(key:string)=>fixed.includes(key)||prefixes.some(prefix=>key.startsWith(prefix))
  Storage.prototype.setItem=function(key,value){if(relevant(key))writes.push('set:'+key);if(key===failKey)throw Error('synthetic quota');return set.call(this,key,value)}
  Storage.prototype.removeItem=function(key){if(relevant(key))writes.push('remove:'+key);return remove.call(this,key)}
  Storage.prototype.clear=function(){writes.push('clear');return clear.call(this)}
  Object.assign(window,{__strengthBackupAudit:writes,__restoreStrengthAudit:()=>{Storage.prototype.setItem=set;Storage.prototype.removeItem=remove;Storage.prototype.clear=clear}})
},{fixed,prefixes,failKey})}
const writes=(page:Page)=>page.evaluate(()=>(window as unknown as {__strengthBackupAudit:string[]}).__strengthBackupAudit)
const unwatch=(page:Page)=>page.evaluate(()=>(window as unknown as {__restoreStrengthAudit:()=>void}).__restoreStrengthAudit())
test('Settings mixed V1/V2/V3 strength fixture full copy, fresh restore, conflict and partial refusal',async({browser},info)=>{
  test.setTimeout(60_000)
  const map=new Map([[fixed[0],JSON.stringify(logs)],[fixed[1],JSON.stringify(logs.map(row=>({...repeatPlanFromLog(row)!,id:row.recipeId})))],
    [fixed[2],'{}'],[fixed[4],JSON.stringify({grinder,calibration:{}})],[fixed[5],JSON.stringify([lot])],
    [fixed[6],JSON.stringify([{...water,id:'a'}])],[sourceKey(c.recipeId!),link(s)],[sourceKey(b.recipeId!),link(a)],
    [brewObservationKey(s)!,observation(s)],[brewObservationKey(c)!,observation(c)]])
  const entries:{key:string;raw:string}[]=[]
  for(const goal of ['bitter','astringent'] as const){
    const prepared=await planOutcomeSave({basis:{pair:{source:anchor(a),child:anchor(b),goal},sourceRow:JSON.stringify(a),childRow:JSON.stringify(b),
      sourcePlan:JSON.stringify(repeatPlanFromLog(a)),childPlan:JSON.stringify(repeatPlanFromLog(b)),link:link(a),sourceDecision:null,childDecision:null,
      sourceObservation:null,childObservation:null,answers},result:'better',confirmed:true,recordedAt:b.createdAt+1,expectedRaw:null},crypto.subtle)
    if(prepared.kind!=='write')throw Error('legacy fixture')
    entries.push({key:prepared.key,raw:storedOutcomeRaw(prepared.raw,'active')})
  }
  const fresh=freshStrengthOutcome(pair,answers,map);expect(fresh).toBeDefined()
  const prepared=await planStrengthOutcomeSave({pair,answers,confirmed:true,confirmation:fresh!.confirmation,result:'unknown',recordedAt:c.createdAt+1,expectedRaw:null},map,crypto.subtle)
  if(prepared.kind!=='write')throw Error('strength fixture')
  const strength={key:prepared.key,raw:'  '+JSON.stringify({version:1,lifecycle:'active',recordRaw:prepared.raw},null,2)+'\n'}
  entries.push(strength);for(const entry of entries)map.set(entry.key,entry.raw)
  const contexts=await Promise.all([0,1,2].map(()=>browser.newContext({viewport:{width:320,height:844},acceptDownloads:true})))
  try{
    const [source,target,partial]=await Promise.all(contexts.map(ctx=>ctx.newPage()))
    await source.addInitScript(entries=>{if(localStorage.getItem('brewmate.logs.v1'))return;for(const [k,v] of entries)localStorage.setItem(k,v)},[...map])
    await settings(source);const before=await snapshot(source),path=info.outputPath('mixed-strength-full-copy.json')
    const exported=await download(source,path)
    expect(exported.version).toBe(3)
    expect(exported.data.temperatureOutcomes).toEqual({version:1,active:entries,archived:[],recovery:[]})
    expect(exported.data.logs).toEqual(logs)
    expect(await snapshot(source)).toEqual(before)
    await settings(target);const pristine=await snapshot(target)
    expect(JSON.parse(pristine[fixed[0]]??'[]')).toEqual([])
    for(const entry of entries)expect(pristine[entry.key]).toBeUndefined()
    const bad=structuredClone(exported),outer=JSON.parse(strength.raw),inner=JSON.parse(outer.recordRaw)
    inner.witness.digest='f'.repeat(64);outer.recordRaw=JSON.stringify(inner);bad.data.temperatureOutcomes.active[2].raw=JSON.stringify(outer)
    const badPath=info.outputPath('invalid-strength-digest.json');await writeFile(badPath,JSON.stringify(bad))
    await watch(target);await upload(target,badPath);await expect(status(target)).toContainText('Импорт остановлен')
    expect(await snapshot(target)).toEqual(pristine);expect(await writes(target)).toEqual([]);await unwatch(target)
    await upload(target,path);await expect(status(target)).toContainText('Результаты сравнения Enso: добавлено 3, уже сохранено 0')
    const restored=await snapshot(target)
    expect(JSON.parse(restored[fixed[0]]!)).toEqual(logs)
    for(const entry of entries)expect(restored[entry.key]).toBe(entry.raw)
    expect(restored[brewObservationKey(s)!]).toBe(observation(s));expect(restored[brewObservationKey(c)!]).toBe(observation(c))
    await target.reload();await settings(target)
    const roundtrip=await download(target,info.outputPath('mixed-strength-reexport.json'))
    expect(roundtrip.data.temperatureOutcomes).toEqual(exported.data.temperatureOutcomes)
    expect(roundtrip.data.logs).toEqual(exported.data.logs)
    const beforeDuplicate=await snapshot(target)
    await watch(target);await upload(target,path);await expect(status(target)).toContainText('Результаты сравнения Enso: добавлено 0, уже сохранено 3')
    expect(await snapshot(target)).toEqual(beforeDuplicate);expect((await writes(target)).filter(w=>w.includes('brewmate.temperature-outcome.'))).toEqual([]);await unwatch(target)
    await target.screenshot({path:info.outputPath('mixed-strength-restored.png'),fullPage:true})
    // Same-key valid but different literal local raw, exact conflict must refuse.
    await target.evaluate(({key,raw})=>localStorage.setItem(key,raw+' '),strength)
    const conflicting=await snapshot(target)
    await watch(target);await upload(target,path);await expect(status(target)).toContainText('Импорт остановлен')
    expect(await snapshot(target)).toEqual(conflicting);expect(await writes(target)).toEqual([]);await unwatch(target)
    // Inject a failed observation write after core restore; outcome phase must
    // not run or report success. Retry the original file after clearing fault.
    await settings(partial);await watch(partial,brewObservationKey(c)!)
    await upload(partial,path);await expect(status(partial)).toContainText('наблюдения Enso: подтверждено')
    expect(await status(partial).textContent()).not.toContain('Результаты сравнения Enso: добавлено')
    expect((await writes(partial)).filter(w=>w.includes('brewmate.temperature-outcome.'))).toEqual([])
    const partialRaw=await snapshot(partial);expect(JSON.parse(partialRaw[fixed[0]]!)).toEqual(logs)
    for(const entry of entries)expect(partialRaw[entry.key]).toBeUndefined()
    await unwatch(partial);await upload(partial,path);await expect(status(partial)).toContainText('Результаты сравнения Enso: добавлено 3, уже сохранено 0')
    const recovered=await snapshot(partial);for(const entry of entries)expect(recovered[entry.key]).toBe(entry.raw)
  }finally{await Promise.all(contexts.map(ctx=>ctx.close()))}
})
