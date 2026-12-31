import {expect,test,type Page,type Locator,type TestInfo} from '@playwright/test'
import {writeFile} from 'node:fs/promises'
import type {BrewLog,Recipe} from '../src/types'

// Proposed visual acceptance only. Real timer/save/linked review; no seeded
// outcomes or forced actor transform. Durable strength/sweetness have explicit Save; incomplete sweetness remains transient.
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:30,tds:100}
const lot={id:'review-cue-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'review-cue-plan',title:'V60 · cue QA',method:'v60',doseG:15,waterG:250,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}
const snapshot=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)!])))
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const actor=(page:Page)=>page.locator('[data-living-enso]')
const dock=(page:Page)=>page.getByRole('button',{name:'Enso: перейти к текущей подсказке',exact:true})
const nav=(page:Page)=>page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button')
const prefix='brewmate.temperature-outcome.v3.'
type Goal='strength'|'sweetness'
async function notice(page:Page){const a=page.getByRole('button',{name:'Понятно',exact:true});if(await a.isVisible())await a.click()}
async function pair(page:Page,goal:Goal,width:number,ambiguousGrind=false){
  const activePlan=ambiguousGrind?{...plan,grind:{...plan.grind!,setting:'примерно 24 клика'}}:plan
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,lot,water})=>{
    localStorage.setItem('brewmate.skillLevel.v1','enthusiast')
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
  },{plan:activePlan,lot,water})
  await page.goto('/#/recipes');await notice(page);await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  async function brew(){
    await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a')
    await page.clock.fastForward(1000);await page.getByRole('button',{name:'Старт',exact:true}).click()
    await page.clock.fastForward(180000);await expect(page.getByRole('timer')).toHaveText('3:00')
    await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    await button(page,'Да').click();await button(page,goal==='strength'?'Меньше крепости':'Больше сладости').click()
    await button(page,'Равномерно').click()
    if(goal==='strength'){await button(page,'Сохранить ответы').click();await expect(panel(page).getByText('Ответы сохранены.',{exact:true})).toBeVisible()}
  }
  await brew()
  if(goal==='strength'){
    await expect(panel(page).locator('.guided-values')).toContainText(/14[.,]3 г/);await button(page,'Попробовать этот вариант').click()
  }else{
    await panel(page).locator('details.taste-manual > summary').click()
    await panel(page).getByLabel('Что изменить').selectOption('tempC')
    await panel(page).getByLabel('Новая температура воды, °C').fill('94')
    await button(page,'Создать пробу с новой температурой').click()
  }
  await brew();await page.clock.resume();await notice(page)
  const before=await snapshot(page),[c,s]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
  expect([s.doseG,c.doseG,s.tempC,c.tempC,s.durationS,c.durationS]).toEqual(goal==='strength'?[15,14.3,93,93,180,180]:[15,15,93,94,180,180])
  expect(c.waterSnapshot).toEqual(s.waterSnapshot)
  expect(before['brewmate.trial-source.v1.'+c.recipeId]).toBe(JSON.stringify([s.id,s.createdAt]))
  expect(Object.keys(before).filter(k=>k.startsWith('brewmate.temperature-outcome.'))).toEqual([])
  return {before,c,s}
}
async function noProposal(page:Page){await expect(panel(page).locator('.guided-values')).toHaveCount(0);await expect(button(page,'Попробовать этот вариант')).toHaveCount(0);await expect(panel(page).locator('details.taste-manual > summary')).toBeVisible()}

async function observeActive(page:Page,card:Locator,heading:Locator,stage:string,info:TestInfo,before:Record<string,string>){
  await expect(heading).toBeVisible();await heading.scrollIntoViewIfNeeded()
  await expect(actor(page)).toHaveCount(1);await expect(actor(page)).toBeVisible();await expect(nav(page)).toHaveCount(4)
  const target=card.locator('[data-enso-target]')
  const evidence=await card.evaluate(el=>{
    const rig=document.querySelector<HTMLElement>('[data-living-enso]')
    return {heading:el.querySelector('h3')?.textContent,targets:[...el.querySelectorAll('[data-enso-target]')].map(n=>n.textContent),placement:rig?.dataset.ensoPlacement,actorCount:document.querySelectorAll('[data-living-enso]').length,cardText:el.textContent,
      viewport:{w:innerWidth,h:innerHeight}}
  })
  await page.screenshot({path:info.outputPath(stage+'-viewport.png')})
  await writeFile(info.outputPath(stage+'.json'),JSON.stringify(evidence,null,2))
  console.log(JSON.stringify({kind:'linked-review-cue',stage,...evidence}))
  // Keep the witness moving through every real phase even on the expected RED.
  // Never synthesize a cue or force focus to pretend a target exists.
  await expect.soft(target,stage+' current comparison must own one semantic target').toHaveCount(1,{timeout:1000})
  if(await target.count()===1){
    expect(await heading.evaluate(n=>n.hasAttribute('data-enso-target'))).toBe(true)
    // Future GREEN only: use natural frames, no fake transform or clock.
    const motion=await card.evaluate(async el=>{
      const rig=document.querySelector<HTMLElement>('[data-living-enso]')
      const rect=(n:Element|null)=>n?.getBoundingClientRect()
      const tabs=document.querySelector('.tabs.bmux-live-tabs')
      const top=document.querySelector('.study-masthead:not(.today-study-badge)')
      const clash=(a:DOMRect|undefined,b:DOMRect|undefined)=>!!a&&!!b&&a.width>.5&&a.height>.5&&b.width>.5&&b.height>.5&&a.left<b.right-.5&&a.right>b.left+.5&&a.top<b.bottom-.5&&a.bottom>b.top+.5
      let start:number|undefined,anchorFrames=0,overlap=false,outside=false
      let firstOverlap:unknown=null
      const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches
      await new Promise<void>(resolve=>{
        const sample=(t:number)=>{
          start??=t
          const ring=rect(rig?.querySelector('.ring-core')??null),legs=rect(rig?.querySelector('#walking-legs')??null)
          const mast=rect(top),bottom=Math.min(innerHeight,rect(tabs)?.top??innerHeight)
          const safeTop=mast&&mast.top>=-.5&&mast.top<innerHeight/2?Math.max(0,mast.bottom):0
          const controls=[...el.querySelectorAll('button')].map(n=>({label:n.textContent,rect:rect(n)}))
          for(const bound of [ring,legs])if(bound&&bound.width>.5&&bound.height>.5){
            const clashes=controls.filter(b=>clash(bound,b.rect))
            if(!firstOverlap&&(clash(bound,rect(tabs))||clashes.length))firstOverlap={placement:rig?.dataset.ensoPlacement,t:t-start,bound:bound.toJSON(),controls:clashes.map(b=>({label:b.label,rect:b.rect?.toJSON()}))}
            overlap||=clash(bound,rect(tabs))||clashes.length>0
            if(rig?.dataset.ensoPlacement==='anchor')outside||=bound.left<-.5||bound.right>innerWidth+.5||bound.top<safeTop-.5||bound.bottom>bottom+.5
          }
          if(rig?.dataset.ensoPlacement==='anchor')anchorFrames++
          if(t-start>=(reduced?900:5000))resolve();else requestAnimationFrame(sample)
        };requestAnimationFrame(sample)
      })
      return {anchorFrames,overlap,outside,reduced,firstOverlap}
    })
    await writeFile(info.outputPath(stage+'-motion.json'),JSON.stringify(motion,null,2))
    console.log(JSON.stringify({kind:'linked-review-cue-motion',stage,...motion}))
    expect(motion.anchorFrames).toBeGreaterThan(0);expect(motion.overlap).toBe(false);expect(motion.outside).toBe(false)
    // Focus through the existing dock only; never activate a recipe/Save action.
    await page.evaluate(()=>window.scrollTo(0,0))
    if(!await dock(page).isVisible())await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
    await expect(dock(page)).toBeVisible();await dock(page).focus();await dock(page).press('Enter')
    expect(await heading.evaluate(n=>document.activeElement===n)).toBe(true)
    for(const control of await card.getByRole('button').all()){
      await control.scrollIntoViewIfNeeded()
      const hit=await control.evaluate(n=>{const r=n.getBoundingClientRect();return {w:r.width,h:r.height,hit:n.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}})
      expect(hit.w).toBeGreaterThanOrEqual(44);expect(hit.h).toBeGreaterThanOrEqual(44);expect(hit.hit).toBe(true)
    }
  }
  await noProposal(page);expect(await snapshot(page)).toEqual(before)
}
async function neutral(page:Page,card:Locator,before:Record<string,string>){
  await expect(card.locator('[data-enso-target]')).toHaveCount(0);await expect(actor(page)).toHaveCount(1);await expect(nav(page)).toHaveCount(4)
  await noProposal(page);expect(await snapshot(page)).toEqual(before)
}
for(const [goal,width] of [['strength',320],['sweetness',390]] as const)for(const reduced of [false,true])test('linked '+goal+' live cue · '+width+' · '+(reduced?'reduced':'natural'),async({page},info)=>{
  test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Living Enso belongs to Study ON; OFF is not a failure')
  test.setTimeout(60_000)
  await page.emulateMedia({reducedMotion:reduced?'reduce':'no-preference'})
  const {before,c,s}=await pair(page,goal,width)
  const review=panel(page).locator('.dryness-review')
  await expect(review).toHaveCount(1);await expect(review.getByRole('button',{name:'Подтверждаю условия',exact:true})).toBeVisible()
  await observeActive(page,review,review.getByRole('heading'),goal+'-conditions',info,before)
  await button(page,'Не могу подтвердить условия').click();await neutral(page,review,before)
  await button(page,'Подтверждаю условия').click()
  await observeActive(page,review,review.getByRole('heading'),goal+'-verdict',info,before)
  await button(page,'Не сравнивать сейчас').click();await neutral(page,review,before)
  await button(page,'Сравнить снова').click();await button(page,'Подтверждаю условия').click()
  await review.getByRole('button',{name:'Не знаю',exact:true}).click()
  if(goal==='sweetness'){
    // Unknown remains a neutral visual cue. Two exact, explicitly selected
    // timer water/grind records now permit an opt-in V6 Save, not auto-write.
    for(const row of [s,c]){
      expect(row.waterSnapshot).toEqual(water);expect(row.grind?.setting).toBe('24 клика')
      expect(row.provenance?.fields?.waterSnapshot).toEqual({kind:'user_selected',context:'brew_context',capturedAtMs:row.createdAt})
    }
    await expect(button(page,'Сохранить результат')).toBeVisible();await neutral(page,review,before)
    await page.screenshot({path:info.outputPath('sweetness-durable-unknown-viewport.png')})
    const key='brewmate.temperature-outcome.v6.'+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'v60','tempC','low-sweetness'])
    await button(page,'Сохранить результат').click()
    const history=panel(page).getByRole('region',{name:'Сохранённый результат сравнения сладости V60'})
    await expect(history).toContainText('Сладость не удалось сравнить');await expect(history.locator('[data-enso-target]')).toHaveCount(0)
    const after=await snapshot(page),raw=after[key];expect(after).toEqual({...before,[key]:raw})
    expect(JSON.parse(JSON.parse(raw).recordRaw)).toMatchObject({version:6,result:'unknown',source:'user_reported',pair:{method:'v60',axis:'tempC',goal:'low-sweetness'}})
    await noProposal(page);await expect(actor(page)).toHaveCount(1);await expect(nav(page)).toHaveCount(4);return
  }
  await expect(button(page,'Сохранить результат')).toBeVisible()
  await observeActive(page,review,review.getByRole('heading'),'strength-save-ready',info,before)
  const key=prefix+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'doseG','too-strong'])
  await page.evaluate(k=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key===k)throw Error('synthetic quota');return set.call(this,key,value)};Object.assign(window,{__restoreCueSave:()=>{Storage.prototype.setItem=set}})},key)
  await button(page,'Сохранить результат').click();await expect(panel(page).getByRole('alert')).toContainText('Не удалось подтвердить запись')
  await neutral(page,review,before)
  await page.evaluate(()=>(window as unknown as {__restoreCueSave:()=>void}).__restoreCueSave())
  await button(page,'Сохранить результат').click()
  const history=panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости'})
  await expect(history).toContainText('Не знаю');await expect(history.locator('[data-enso-target]')).toHaveCount(0)
  const after=await snapshot(page),raw=after[key];expect(after).toEqual({...before,[key]:raw})
  expect(JSON.parse(JSON.parse(raw).recordRaw)).toMatchObject({version:3,result:'unknown',source:'user_reported'})
  await noProposal(page);await expect(actor(page)).toHaveCount(1);await expect(nav(page)).toHaveCount(4)
})

// The original transient/no-Save contract still applies to an ambiguous
// real grinder setting, despite equal strings and explicit water selection.
test('linked sweetness ambiguous grinder stays neutral and transient',async({page},info)=>{
  test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Living Enso belongs to Study ON; OFF is not a failure')
  await page.emulateMedia({reducedMotion:'reduce'})
  const {before,c,s}=await pair(page,'sweetness',390,true),review=panel(page).locator('.dryness-review')
  for(const row of [s,c])expect(row.grind?.setting).toBe('примерно 24 клика')
  await button(page,'Подтверждаю условия').click();await review.getByRole('button',{name:'Не знаю',exact:true}).click()
  await expect(button(page,'Сохранить результат')).toHaveCount(0);await expect(review).toContainText('Оценка временная, не записана.')
  await neutral(page,review,before)
  await page.screenshot({path:info.outputPath('sweetness-transient-viewport.png')})
})

// The V3 memory engine is separately accepted. This witness only verifies
// where the actor points during a real, saved personal-history decision.
for(const [answer,width] of [['Меньше',390],['Не знаю',320]] as const)test('linked strength memory cue · '+answer+' · '+width,async({page},info)=>{
  test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Living Enso belongs to Study ON; OFF is not a failure')
  test.setTimeout(60_000)
  const {s,c}=await pair(page,'strength',width)
  await button(page,'Подтверждаю условия').click()
  await panel(page).locator('.dryness-review').getByRole('button',{name:answer,exact:true}).click()
  await button(page,'Сохранить результат').click()
  await expect(panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости'})).toBeVisible()
  const saved=await snapshot(page),key=prefix+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'doseG','too-strong'])
  expect(JSON.parse(JSON.parse(saved[key]).recordRaw).result).toBe(answer==='Меньше'?'better':'unknown')
  await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  await page.goto('/#/journal/'+s.id);await button(page,'Создать рецепт').click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a')
  await page.clock.fastForward(1000);await page.getByRole('button',{name:'Старт',exact:true}).click()
  await page.clock.fastForward(180000);await expect(page.getByRole('timer')).toHaveText('3:00')
  await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  await page.clock.resume();await notice(page)
  const before=await snapshot(page),[n]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
  expect(before['brewmate.trial-source.v1.'+n.recipeId]).toBe(JSON.stringify([s.id,s.createdAt,'repeat']))
  expect([n.doseG,n.durationS]).toEqual([15,180]);expect(before[key]).toBe(saved[key])
  await button(page,'Да').click();await button(page,'Меньше крепости').click();await button(page,'Равномерно').click()
  const card=panel(page).getByRole('region',{name:'Предыдущая сопоставимая проба'})
  await expect(card).toBeVisible()
  if(answer==='Не знаю'){
    await expect(card.getByRole('button')).toHaveCount(0)
    await neutral(page,card,before)
    await expect(actor(page)).toHaveAttribute('data-enso-placement','dock')
    await page.screenshot({path:info.outputPath('strength-memory-neutral.png')});return
  }
  await expect(card.getByRole('button',{name:'Да, сопоставимы',exact:true})).toBeVisible()
  await observeActive(page,card,card.getByRole('heading'),'strength-memory-conditions',info,before)
  await card.getByRole('button',{name:'Да, сопоставимы',exact:true}).click()
  await expect(card.getByRole('button',{name:/^Попробовать 14[.,]3 г$/})).toBeVisible()
  await observeActive(page,card,card.getByRole('heading'),'strength-memory-action',info,before)
  await card.getByRole('button',{name:'Не сейчас',exact:true}).click()
  await expect(card).toHaveCount(0);await expect(actor(page)).toHaveAttribute('data-enso-placement','dock')
  expect(await snapshot(page)).toEqual(before)
})
