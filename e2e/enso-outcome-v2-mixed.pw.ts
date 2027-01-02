import { readFile,writeFile } from 'node:fs/promises'
import { expect,test,type Page } from '@playwright/test'
import type { BrewLog,Recipe } from '../src/types'
import {freshOutcomeComparison,storedOutcomeRaw} from '../src/brewlog/backupTemperatureOutcomes'
import {planOutcomeSave} from '../src/brewlog/temperatureOutcome'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const lot={id:'opaque-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'opaque-plan',title:'V60 · совместимость',method:'v60',doseG:15,waterG:250,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,
  grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}
const fixedKeys=['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.extraction-records.v1','brewmate.grinder.v1','brewmate.beans.v1','brewmate.water-profiles.v1']
const prefixes=['brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.v1.','brewmate.trial-source.v1.']
const snapshot=(page:Page)=>page.evaluate(({fixedKeys,prefixes})=>Object.fromEntries([...new Set([...fixedKeys,...Object.keys(localStorage).filter(key=>prefixes.some(prefix=>key.startsWith(prefix)))])].sort().map(key=>[key,localStorage.getItem(key)])),{fixedKeys,prefixes})
const backup=(page:Page)=>page.getByRole('region',{name:'Резервная копия'})
const status=(page:Page)=>backup(page).getByRole('status')
async function settings(page:Page){await page.goto('/#/settings');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()}
async function download(page:Page,path:string){await settings(page);const pending=page.waitForEvent('download');await backup(page).getByRole('button',{name:'Скачать копию',exact:true}).click();await (await pending).saveAs(path);return JSON.parse(await readFile(path,'utf8'))}
async function upload(page:Page,path:string){await backup(page).locator('input[type=file]').setInputFiles(path)}
// Catch transient writes too: snapshot equality alone would miss a write+rollback.
async function watchProtectedWrites(page:Page){await page.evaluate(({fixedKeys,prefixes})=>{
  const writes:string[]=[]; const set=Storage.prototype.setItem,remove=Storage.prototype.removeItem,clear=Storage.prototype.clear
  const relevant=(key:string)=>fixedKeys.includes(key)||prefixes.some(prefix=>key.startsWith(prefix))
  Storage.prototype.setItem=function(key,value){if(relevant(key))writes.push('set:'+key);return set.call(this,key,value)}
  Storage.prototype.removeItem=function(key){if(relevant(key))writes.push('remove:'+key);return remove.call(this,key)}
  Storage.prototype.clear=function(){writes.push('clear');return clear.call(this)}
  Object.assign(window,{__opaqueWriteAudit:writes,__restoreOpaqueAudit:()=>{Storage.prototype.setItem=set;Storage.prototype.removeItem=remove;Storage.prototype.clear=clear}})
},{fixedKeys,prefixes})}
const writes=(page:Page)=>page.evaluate(()=>(window as unknown as {__opaqueWriteAudit:string[]}).__opaqueWriteAudit)
const unwatch=(page:Page)=>page.evaluate(()=>(window as unknown as {__restoreOpaqueAudit:()=>void}).__restoreOpaqueAudit())

test('protected V3 mixed genuine bitter and validated dry import/re-export with exact bytes',async({browser},info)=>{
  test.setTimeout(60_000)
  const source=await browser.newContext({viewport:{width:320,height:844},acceptDownloads:true}),target=await browser.newContext({viewport:{width:320,height:844},acceptDownloads:true})
  try{
    const src=await source.newPage(),dest=await target.newPage()
    await src.addInitScript(({plan,lot,water})=>{
      if(localStorage.getItem('brewmate.recipes.v1'))return
      localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]));localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
      localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    },{plan,lot,water})
    const decision=src.getByRole('region',{name:'Быстрая оценка'}),button=(name:string)=>decision.getByRole('button',{name,exact:true})
    const brew=async()=>{
      await src.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a');await src.clock.fastForward(1_000)
      await src.getByRole('button',{name:'Старт',exact:true}).click();await src.clock.fastForward(180_000);await expect(src.getByRole('timer')).toHaveText('3:00')
      await src.getByRole('button',{name:/Записать в журнал/}).click();await expect(src).toHaveURL(/#\/journal\/[^/]+$/)
      await button('Да').click();await button('Меньше горечи').click();await button('Равномерно').click()
    }
    await src.goto('/#/recipes');const notice=src.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
    await src.getByText(plan.title,{exact:true}).click();await src.clock.install();await src.clock.pauseAt((await src.evaluate(()=>Date.now()))+1_000)
    await brew();await expect(decision.locator('.guided-values')).toContainText('92 °C');await button('Попробовать этот вариант').click();await brew()
    await button('Подтверждаю условия').click();await button('Меньше').click();await button('Сохранить результат').click()
    await expect(decision.getByRole('region',{name:'Сохранённый результат сравнения',exact:true})).toContainText('Меньше горечи')
    const sourceBefore=await snapshot(src),[c,s]=JSON.parse(sourceBefore['brewmate.logs.v1']!) as BrewLog[]
    expect([s.tempC,c.tempC,s.durationS,c.durationS]).toEqual([93,92,180,180]);expect(c.startedAt-s.createdAt).toBe(1000)
    const v1keys=Object.keys(sourceBefore).filter(key=>key.startsWith('brewmate.temperature-outcome.v1.'));expect(v1keys).toHaveLength(1)
    const bitter={key:v1keys[0],raw:sourceBefore[v1keys[0]]!}
    const original=await download(src,info.outputPath('real-bitter-v1-v3.json'))
    expect(original.data.temperatureOutcomes).toEqual({version:1,active:[bitter],archived:[],recovery:[]})
    // Synthetic explicit dry attestation for a future UI, no app save wiring.
    // The real production comparator and kernel generate this valid fixture;
    // no fabricated witness/digest and no mutation of original UI source.
    const anchor=(cup:BrewLog)=>({logId:cup.id,createdAt:cup.createdAt,startedAt:cup.startedAt})
    const pair={source:anchor(s),child:anchor(c),goal:'astringent' as const}
    const answers={flow:'normal' as const,finish:null,pourCount:null,pouringDurationS:null}
    const proof=new Map(Object.entries(sourceBefore).filter((entry):entry is [string,string]=>entry[1]!==null))
    const comparison=freshOutcomeComparison(pair,answers,proof);expect(comparison).toBeDefined()
    const prepared=await planOutcomeSave({basis:comparison!.basis,result:'same',confirmed:true,recordedAt:c.createdAt+1,expectedRaw:null},globalThis.crypto.subtle)
    if(prepared.kind!=='write')throw Error('valid dry fixture missing')
    const dry={key:prepared.key,raw:storedOutcomeRaw(prepared.raw,'active')}
    expect(JSON.parse(prepared.raw)).toMatchObject({version:2,pair,witness:{schema:2},result:'same'})
    expect(dry.key).not.toBe(bitter.key);expect(await snapshot(src)).toEqual(sourceBefore)
    const mixed={...original,data:{...original.data,temperatureOutcomes:{version:1,active:[bitter,dry],archived:[],recovery:[]}}}
    const path=info.outputPath('mixed-valid-v3.json');await writeFile(path,JSON.stringify(mixed,null,2))
    await writeFile(info.outputPath('valid-dry-entry.json'),JSON.stringify(dry,null,2))
    await settings(dest);const pristine=await snapshot(dest)
    const bad=structuredClone(mixed),outer=JSON.parse(dry.raw),inner=JSON.parse(outer.recordRaw)
    inner.witness.digest=JSON.parse(JSON.parse(bitter.raw).recordRaw).witness.digest;outer.recordRaw=JSON.stringify(inner);bad.data.temperatureOutcomes.active[1].raw=JSON.stringify(outer)
    const badPath=info.outputPath('mixed-borrowed-digest.json');await writeFile(badPath,JSON.stringify(bad))
    await watchProtectedWrites(dest);await upload(dest,badPath);await expect(status(dest)).toContainText('Импорт остановлен');expect(await snapshot(dest)).toEqual(pristine);expect(await writes(dest)).toEqual([]);await unwatch(dest)
    await upload(dest,path);await expect(status(dest)).toContainText('Результаты сравнения Enso: добавлено 2, уже сохранено 0')
    const restored=await snapshot(dest);expect(restored[bitter.key]).toBe(bitter.raw);expect(restored[dry.key]).toBe(dry.raw)
    await dest.reload();await settings(dest)
    const roundtrip=await download(dest,info.outputPath('mixed-roundtrip-v3.json'))
    expect(roundtrip.data.temperatureOutcomes).toEqual(mixed.data.temperatureOutcomes);expect(roundtrip.data.logs).toEqual(mixed.data.logs)
    const beforeDuplicate=await snapshot(dest)
    await watchProtectedWrites(dest);await upload(dest,path);await expect(status(dest)).toContainText('Результаты сравнения Enso: добавлено 0, уже сохранено 2');expect(await snapshot(dest)).toEqual(beforeDuplicate);expect((await writes(dest)).filter(value=>value.includes('brewmate.temperature-outcome.'))).toEqual([]);await unwatch(dest)
    await dest.screenshot({path:info.outputPath('mixed-restored.png'),fullPage:true})
    await dest.goto('/#/journal/'+c.id)
    await expect(dest.getByRole('region',{name:'Сохранённый результат сравнения',exact:true})).toContainText('Меньше горечи')
    await expect(dest.getByRole('region',{name:'Сохранённый результат сравнения',exact:true})).not.toContainText('Меньше сухости')
    await expect(dest.getByRole('region',{name:'Сохранённый результат сравнения сухости',exact:true})).toContainText('Меньше сухости')
    await expect(dest.getByRole('region',{name:'Сохранённый результат сравнения сухости',exact:true})).toContainText('Так же')
    await expect(dest.getByRole('region',{name:'Сохранённый результат сравнения сухости',exact:true})).not.toContainText('Меньше горечи')
    await dest.screenshot({path:info.outputPath('history-goals-distinct.png'),fullPage:true})
    expect(await snapshot(dest)).toEqual(beforeDuplicate)
  }finally{await source.close();await target.close()}
})
