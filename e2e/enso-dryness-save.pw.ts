import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { expect,test,type Page } from '@playwright/test'
import type { BrewLog,Recipe } from '../src/types'
import { freshOutcomeComparison } from '../src/brewlog/backupTemperatureOutcomes'
import { canonicalOutcomeWitness } from '../src/brewlog/temperatureOutcome'

const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const lot={id:'dry-save-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'dry-save-plan',title:'V60 · сухость QA',method:'v60',doseG:15,waterG:250,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,
  grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}
const fixedKeys=['brewmate.logs.v1','brewmate.recipes.v1','brewmate.deleted.v1','brewmate.extraction-records.v1','brewmate.grinder.v1','brewmate.beans.v1','brewmate.water-profiles.v1']
const prefixes=['brewmate.temperature-outcome.','brewmate.observation.','brewmate.decision.v1.','brewmate.trial-source.v1.']
const snapshot=(page:Page)=>page.evaluate(({fixedKeys,prefixes})=>Object.fromEntries([...new Set([...fixedKeys,...Object.keys(localStorage).filter(key=>prefixes.some(prefix=>key.startsWith(prefix)))])].sort().map(key=>[key,localStorage.getItem(key)])),{fixedKeys,prefixes})
const anchor=(v:BrewLog)=>({logId:v.id,createdAt:v.createdAt,startedAt:v.startedAt})
const tuple=(v:BrewLog)=>[v.id,v.createdAt,v.startedAt]
const dryHistory=(page:Page)=>page.getByRole('region',{name:'Сохранённый результат сравнения сухости',exact:true})
const bitterHistory=(page:Page)=>page.getByRole('region',{name:'Сохранённый результат сравнения',exact:true})
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const dryVerdict=(page:Page)=>panel(page).getByRole('group',{name:/сухость.*исходной чашк/i})
const save=(page:Page)=>button(page,'Сохранить результат')
const outcomeKeys=(raw:Record<string,string|null>)=>Object.keys(raw).filter(key=>key.startsWith('brewmate.temperature-outcome.'))
const backup=(page:Page)=>page.getByRole('region',{name:'Резервная копия'})
async function settings(page:Page){await page.goto('/#/settings');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()}
async function download(page:Page,path:string){await settings(page);const pending=page.waitForEvent('download');await backup(page).getByRole('button',{name:'Скачать копию',exact:true}).click();await (await pending).saveAs(path);return JSON.parse(await readFile(path,'utf8'))}
// Actual writes, including transient write+rollback, are counted. The ordinary
// session taste draft is outside this protected journal/outcome audit.
async function watch(page:Page){await page.evaluate(({fixedKeys,prefixes})=>{
  const writes:string[]=[];const set=Storage.prototype.setItem,remove=Storage.prototype.removeItem,clear=Storage.prototype.clear
  const relevant=(key:string)=>fixedKeys.includes(key)||prefixes.some(prefix=>key.startsWith(prefix))
  Storage.prototype.setItem=function(key,value){if(relevant(key))writes.push('set:'+key);return set.call(this,key,value)}
  Storage.prototype.removeItem=function(key){if(relevant(key))writes.push('remove:'+key);return remove.call(this,key)}
  Storage.prototype.clear=function(){writes.push('clear');return clear.call(this)}
  Object.assign(window,{__dryWriteAudit:writes,__restoreDryAudit:()=>{Storage.prototype.setItem=set;Storage.prototype.removeItem=remove;Storage.prototype.clear=clear}})
},{fixedKeys,prefixes})}
const writes=(page:Page)=>page.evaluate(()=>(window as unknown as {__dryWriteAudit:string[]}).__dryWriteAudit)
const unwatch=(page:Page)=>page.evaluate(()=>(window as unknown as {__restoreDryAudit:()=>void}).__restoreDryAudit())
async function goal(page:Page,name:'Меньше горечи'|'Меньше сухости'){
  if(await button(page,'Да').isVisible())await button(page,'Да').click()
  if(!await button(page,name).isVisible())await panel(page).locator('.guided-goal-choice > summary').click()
  await button(page,name).click()
  if(await button(page,'Равномерно').isVisible())await button(page,'Равномерно').click()
  await expect(button(page,'Слив: равномерно · изменить')).toBeVisible()
}
async function noUnsolicitedPlan(page:Page){
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  await expect(button(page,'Попробовать этот вариант')).toHaveCount(0)
  await expect(panel(page).getByRole('button',{name:/Проверить и повторить|Попробовать.*°C|вернуться к исходному плану.*°C|повторить удачный план.*°C|^Повторить исходный план$/i})).toHaveCount(0)
}
async function noNewAdvice(page:Page){
  await noUnsolicitedPlan(page)
  await expect(panel(page).locator('details.taste-manual > summary')).toBeVisible()
}
async function captureSaveTarget(page:Page,path:string){
  const card=panel(page).locator('.dryness-review')
  await card.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}))
  const measured=await card.evaluate(el=>{
    const selected=el.querySelector('button[aria-pressed=true]')!,peer=el.querySelector('button[aria-pressed=false]')!
    const pick=getComputedStyle(selected),other=getComputedStyle(peer)
    const luminance=(value:string)=>{const channels=(value.match(/[\d.]+/g)??[]).slice(0,3).map(Number).map(n=>n/255).map(n=>n<=0.04045?n/12.92:((n+0.055)/1.055)**2.4);return channels[0]*0.2126+channels[1]*0.7152+channels[2]*0.0722}
    const a=luminance(pick.color),b=luminance(pick.backgroundColor),contrast=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05)
    const controls=[...el.querySelectorAll('button:not(:disabled)')].map(button=>{const r=button.getBoundingClientRect(),at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {name:button.textContent,h:r.height,w:r.width,hit:!!at&&button.contains(at)}})
    const r=el.getBoundingClientRect(),top=document.elementFromPoint(r.x+r.width/2,r.top+2),bottom=document.elementFromPoint(r.x+r.width/2,r.bottom-2)
    const save=el.querySelector('.dry-save')!,skip=save.nextElementSibling!,gap=skip.getBoundingClientRect().top-save.getBoundingClientRect().bottom
    return {selected:selected.textContent,selectedBg:pick.backgroundColor,selectedFg:pick.color,unselectedBg:other.backgroundColor,contrast,controls,gap,cardHeight:r.height,whole:r.top>=0&&r.bottom<=innerHeight&&!!top&&el.contains(top)&&!!bottom&&el.contains(bottom)}
  })
  console.log(JSON.stringify({kind:'dry-save-card',...measured}))
  expect(measured.selectedBg).not.toBe(measured.unselectedBg);expect(measured.contrast).toBeGreaterThanOrEqual(4.5)
  expect(measured.whole).toBe(true);expect(measured.gap).toBeGreaterThanOrEqual(6)
  expect(measured.controls).toHaveLength(7)
  for(const control of measured.controls){expect(control.h).toBeGreaterThanOrEqual(44);expect(control.w).toBeGreaterThanOrEqual(44);expect(control.hit).toBe(true)}
  await page.screenshot({path})
}
async function preparePair(page:Page,width:number,firstGoal:'Меньше горечи'|'Меньше сухости'){
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,lot,water})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]));localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
  },{plan,lot,water})
  const brew=async()=>{
    await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a');await page.clock.fastForward(1_000)
    await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(180_000);await expect(page.getByRole('timer')).toHaveText('3:00')
    await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  }
  await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click();await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1_000)
  await brew()
  // Synthetic personal note in a genuinely saved source, before the next trial.
  await page.evaluate(()=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows[0].notes='PRIVATE-DRY-OUTCOME-MARKER';localStorage.setItem(key,JSON.stringify(rows))})
  await page.reload();await goal(page,firstGoal);await expect(panel(page).locator('.guided-values')).toContainText('92 °C')
  const sourceBefore=await snapshot(page),[source]=JSON.parse(sourceBefore['brewmate.logs.v1']!) as BrewLog[]
  await button(page,'Попробовать этот вариант').click();await brew();await goal(page,firstGoal)
  const before=await snapshot(page),[child,oldSource]=JSON.parse(before['brewmate.logs.v1']!) as BrewLog[]
  expect(JSON.stringify(oldSource)).toBe(JSON.stringify(source));expect([source.tempC,child.tempC,source.durationS,child.durationS]).toEqual([93,92,180,180])
  expect(child.id).not.toBe(source.id);expect(child.startedAt-source.createdAt).toBe(1000)
  expect(child).toMatchObject({doseG:source.doseG,waterG:source.waterG,steps:source.steps,grind:source.grind,beanId:source.beanId,beanRoastDate:source.beanRoastDate,waterPlan:source.waterPlan,waterSnapshot:source.waterSnapshot})
  expect(before['brewmate.trial-source.v1.'+child.recipeId]).toBe(JSON.stringify([source.id,source.createdAt]));expect(outcomeKeys(before)).toEqual([])
  expect(JSON.parse(before['brewmate.recipes.v1']!)).toHaveLength(2)
  return {source,child,before}
}
async function confirmDry(page:Page,label:'Меньше'|'Так же'|'Больше'|'Не знаю'){
  await noNewAdvice(page);await expect(dryVerdict(page)).toHaveCount(0)
  await button(page,'Подтверждаю условия').click();await expect(dryVerdict(page)).toBeVisible()
  await expect(dryVerdict(page).getByRole('button',{pressed:true})).toHaveCount(0)
  const choice=dryVerdict(page).getByRole('button',{name:label,exact:true});await choice.click();await expect(choice).toHaveAttribute('aria-pressed','true')
}
function verifyDry(raw:Record<string,string|null>,source:BrewLog,child:BrewLog,result:'better'|'worse'|'same'|'unknown'){
  const key='brewmate.temperature-outcome.v2.'+JSON.stringify([tuple(source),tuple(child),'astringent'])
  const value=raw[key];expect(value).toBeTruthy();const outer=JSON.parse(value!),record=JSON.parse(outer.recordRaw)
  expect(outer).toMatchObject({version:1,lifecycle:'active'})
  expect(record).toMatchObject({version:2,source:'user_reported',pair:{source:anchor(source),child:anchor(child),goal:'astringent'},confirmed:true,result,
    answers:{flow:'normal',finish:null,pourCount:null,pouringDurationS:null},witness:{algorithm:'SHA-256',schema:2}})
  expect(record.witness.digest).toMatch(/^[a-f0-9]{64}$/)
  expect(value).not.toContain('PRIVATE-DRY-OUTCOME-MARKER');expect(value).not.toContain('Профиль A');expect(value).not.toContain('tempC')
  const map=new Map(Object.entries(raw).filter((entry):entry is[string,string]=>entry[1]!==null))
  const fresh=freshOutcomeComparison(record.pair,record.answers,map);expect(fresh).toBeDefined()
  const canonical=canonicalOutcomeWitness(fresh!.basis);expect(canonical).toBeDefined()
  expect(record.witness.digest).toBe(createHash('sha256').update(canonical!,'utf8').digest('hex'))
  return {key,raw:value!}
}

test('dry explicit save creates an independent V2 beside real V1, then actual mixed backup reopens both',async({page,browser},info)=>{
  test.setTimeout(60_000)
  const {source,child,before}=await preparePair(page,320,'Меньше горечи')
  // Real separate, explicitly confirmed bitter goal on this synthetic pair.
  await button(page,'Подтверждаю условия').click();await button(page,'Больше').click();await save(page).click()
  await expect(bitterHistory(page)).toContainText('Меньше горечи')
  const withBitter=await snapshot(page),[bitterKey]=outcomeKeys(withBitter)
  expect(bitterKey).toBe('brewmate.temperature-outcome.v1.'+JSON.stringify([tuple(source),tuple(child),'bitter']))
  expect(withBitter).toEqual({...before,[bitterKey]:withBitter[bitterKey]})
  const bitter={key:bitterKey,raw:withBitter[bitterKey]!}
  await goal(page,'Меньше сухости');await watch(page)
  await confirmDry(page,'Меньше');expect(await snapshot(page)).toEqual(withBitter);expect(await writes(page)).toEqual([])
  await expect(save(page)).toBeEnabled();await captureSaveTarget(page,info.outputPath('dry-before-save-320-viewport.png'));await save(page).click()
  await expect(dryHistory(page)).toContainText('Меньше сухости');await expect(dryHistory(page)).toContainText('Меньше')
  await expect(save(page)).toBeDisabled();await expect(panel(page).locator('.dryness-review')).not.toContainText('Пока ничего не записано')
  const stored=await snapshot(page),dry=verifyDry(stored,source,child,'better')
  expect(stored).toEqual({...withBitter,[dry.key]:dry.raw});expect(await writes(page)).toEqual(['set:'+dry.key]);await unwatch(page)
  await noNewAdvice(page);await page.screenshot({path:info.outputPath('dry-actual-saved-320.png'),fullPage:true})
  await page.reload();await expect(dryHistory(page)).toContainText('Меньше сухости');await expect(bitterHistory(page)).toContainText('Меньше горечи')
  await expect(bitterHistory(page)).not.toContainText('Меньше сухости');await expect(dryVerdict(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(stored);await noUnsolicitedPlan(page)
  const path=info.outputPath('actual-mixed-dry-v3.json'),data=await download(page,path)
  expect(data).toMatchObject({app:'brewmate-measurements-backup',version:3,data:{temperatureOutcomes:{version:1,active:[bitter,dry],archived:[],recovery:[]}}})
  expect(await snapshot(page)).toEqual(stored)
  const target=await browser.newContext({viewport:{width:390,height:844},acceptDownloads:true})
  try{
    const dest=await target.newPage();await settings(dest);await backup(dest).locator('input[type=file]').setInputFiles(path)
    await expect(backup(dest).getByRole('status')).toContainText('Результаты сравнения Enso: добавлено 2, уже сохранено 0')
    const restored=await snapshot(dest);expect(restored[dry.key]).toBe(dry.raw);expect(restored[bitter.key]).toBe(bitter.raw)
    await dest.goto('/#/journal/'+child.id);await expect(dryHistory(dest)).toContainText('Меньше сухости');await expect(bitterHistory(dest)).toContainText('Меньше горечи')
    await expect(dryVerdict(dest)).toHaveCount(0);await noUnsolicitedPlan(dest);await dest.reload();await expect(dryHistory(dest)).toContainText('Меньше сухости');expect(await snapshot(dest)).toEqual(restored);await noUnsolicitedPlan(dest)
    await dest.screenshot({path:info.outputPath('mixed-dry-restored-390.png'),fullPage:true})
    const again=await download(dest,info.outputPath('actual-mixed-dry-roundtrip-v3.json'))
    expect(again.data.temperatureOutcomes).toEqual(data.data.temperatureOutcomes);expect(again.data.logs).toEqual(data.data.logs)
    const prior=await snapshot(dest);await watch(dest);await backup(dest).locator('input[type=file]').setInputFiles(path)
    await expect(backup(dest).getByRole('status')).toContainText('Результаты сравнения Enso: добавлено 0, уже сохранено 2')
    expect(await snapshot(dest)).toEqual(prior);expect((await writes(dest)).filter(value=>value.includes('brewmate.temperature-outcome.'))).toEqual([]);await unwatch(dest)
    // A historical V2 must not silently authorize generic advice if the
    // original trial link disappeared before this fresh route was opened.
    const link='brewmate.trial-source.v1.'+child.recipeId
    await dest.evaluate(key=>localStorage.removeItem(key),link)
    const lost={...prior};delete lost[link];expect(await snapshot(dest)).toEqual(lost)
    await dest.goto('/#/journal/'+child.id);await expect(dryHistory(dest)).toContainText('Меньше сухости')
    await goal(dest,'Меньше сухости');await noNewAdvice(dest);await expect(dryVerdict(dest)).toHaveCount(0);expect(await snapshot(dest)).toEqual(lost)
    await dest.evaluate(({key,raw})=>localStorage.setItem(key,raw!),{key:link,raw:prior[link]});expect(await snapshot(dest)).toEqual(prior)
  }finally{await target.close()}
})

test('dry unknown is only stored on explicit Save, same retry is idempotent and a conflicting result never replaces it',async({page},info)=>{
  const {source,child,before}=await preparePair(page,390,'Меньше сухости');await watch(page)
  await button(page,'Не могу подтвердить условия').click();await expect(dryVerdict(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
  await confirmDry(page,'Не знаю');await button(page,'Не сравнивать сейчас').click();await expect(dryVerdict(page)).toHaveCount(0)
  expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
  await button(page,'Сравнить снова').click();await confirmDry(page,'Не знаю');await expect(save(page)).toBeEnabled();await captureSaveTarget(page,info.outputPath('dry-before-save-390-viewport.png'));await save(page).click()
  await expect(dryHistory(page)).toContainText('Не знаю');await expect(save(page)).toBeDisabled()
  const stored=await snapshot(page),dry=verifyDry(stored,source,child,'unknown')
  expect(stored).toEqual({...before,[dry.key]:dry.raw});expect(await writes(page)).toEqual(['set:'+dry.key]);await unwatch(page)
  await page.reload();await expect(dryHistory(page)).toContainText('Не знаю');await expect(dryVerdict(page)).toHaveCount(0);await noUnsolicitedPlan(page)
  await goal(page,'Меньше сухости');await watch(page);await confirmDry(page,'Не знаю');await save(page).click()
  await expect(save(page)).toBeDisabled();expect(await snapshot(page)).toEqual(stored);expect(await writes(page)).toEqual([])
  await button(page,'Условия подтверждены · Изменить').click();await confirmDry(page,'Меньше');await save(page).click()
  await expect(panel(page).getByRole('alert')).toContainText(/уже сохранён другой результат.*не меняю/i)
  await expect(dryHistory(page)).toContainText('Не знаю');expect(await snapshot(page)).toEqual(stored);expect(await writes(page)).toEqual([]);await unwatch(page)
  await page.screenshot({path:info.outputPath('dry-conflicting-verdict-rejected.png'),fullPage:true})
})

test('dry explicit Save refuses a same-tab child modification during the real V2 witness hash without any outcome write',async({page})=>{
  const {child,before}=await preparePair(page,320,'Меньше сухости');await confirmDry(page,'Меньше');expect(await snapshot(page)).toEqual(before)
  await expect(save(page)).toBeEnabled();await watch(page)
  await page.evaluate(()=>{
    const original=crypto.subtle.digest.bind(crypto.subtle),gate=window as Window&{releaseDryHash?:()=>void}
    crypto.subtle.digest=async(algorithm,data)=>{
      const raw=new TextDecoder().decode(data)
      if(raw.includes('brewmate.temperature-outcome-witness')&&raw.includes('astringent')){
        crypto.subtle.digest=original;await new Promise<void>(resolve=>{gate.releaseDryHash=resolve})
      }
      return original(algorithm,data)
    }
  })
  await save(page).click();await expect.poll(()=>page.evaluate(()=>!!(window as Window&{releaseDryHash?:()=>void}).releaseDryHash)).toBe(true)
  await page.evaluate(id=>{const key='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(key)!);rows.find((row:{id:string})=>row.id===id).notes='QA · changed during digest';localStorage.setItem(key,JSON.stringify(rows))},child.id)
  const changed=await snapshot(page);expect(changed).toEqual({...before,'brewmate.logs.v1':changed['brewmate.logs.v1']})
  await page.evaluate(()=>(window as Window&{releaseDryHash?:()=>void}).releaseDryHash!())
  await expect(panel(page).getByRole('alert')).toContainText(/изменилось|не сохранён/);expect(await snapshot(page)).toEqual(changed)
  expect(await writes(page)).toEqual(['set:brewmate.logs.v1']);await expect(dryHistory(page)).toHaveCount(0);await unwatch(page)
  await expect(dryVerdict(page)).toHaveCount(0);await noUnsolicitedPlan(page)
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
})

test('dry Save write failure never shows success before verified readback; explicit retry writes exactly once',async({page})=>{
  const {source,child,before}=await preparePair(page,390,'Меньше сухости');await confirmDry(page,'Так же')
  await expect(save(page)).toBeEnabled();await watch(page)
  // One synthetic storage failure before any V2 write. Never claim success on
  // the exception; the real adapter must read back the retained storage.
  await page.evaluate(()=>{
    const original=Storage.prototype.setItem
    Storage.prototype.setItem=function(key,value){
      if(key.startsWith('brewmate.temperature-outcome.v2.')){
        Storage.prototype.setItem=original
        throw new DOMException('QA · before write','QuotaExceededError')
      }
      return original.call(this,key,value)
    }
  })
  await save(page).click()
  await expect(panel(page).getByRole('alert')).toContainText(/Не удалось подтвердить запись результата|не сохранён/)
  await expect(dryHistory(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before);expect(await writes(page)).toEqual([])
  await expect(save(page)).toBeEnabled();await save(page).click()
  await expect(dryHistory(page)).toContainText('Так же');await expect(save(page)).toBeDisabled()
  const stored=await snapshot(page),dry=verifyDry(stored,source,child,'same')
  expect(stored).toEqual({...before,[dry.key]:dry.raw});expect(await writes(page)).toEqual(['set:'+dry.key]);await unwatch(page)
})


test('dry Save post-write readback throw retains one exact V2 but no success until explicit verified idempotent retry',async({page})=>{
  const {source,child,before}=await preparePair(page,390,'Меньше сухости');await confirmDry(page,'Меньше')
  await expect(save(page)).toBeEnabled();await watch(page)
  // The actual set succeeds once. Fail only the next readback of that key,
  // never block other dependency reads or roll back the committed bytes.
  await page.evaluate(()=>{
    const set=Storage.prototype.setItem,get=Storage.prototype.getItem
    Storage.prototype.setItem=function(key,value){
      const answer=set.call(this,key,value)
      if(key.startsWith('brewmate.temperature-outcome.v2.')){
        Storage.prototype.setItem=set
        Storage.prototype.getItem=function(candidate){
          if(candidate===key){Storage.prototype.getItem=get;throw new DOMException('QA · during readback','InvalidStateError')}
          return get.call(this,candidate)
        }
      }
      return answer
    }
  })
  await save(page).click()
  await expect(panel(page).getByRole('alert')).toContainText('Не удалось подтвердить запись результата')
  await expect(dryHistory(page)).toHaveCount(0);await expect(save(page)).toBeEnabled()
  const committed=await snapshot(page),dry=verifyDry(committed,source,child,'better')
  expect(committed).toEqual({...before,[dry.key]:dry.raw});expect(await writes(page)).toEqual(['set:'+dry.key])
  await save(page).click();await expect(dryHistory(page)).toContainText('Меньше сухости');await expect(save(page)).toBeDisabled()
  expect(await snapshot(page)).toEqual(committed);expect(await writes(page)).toEqual(['set:'+dry.key]);await unwatch(page)
})
