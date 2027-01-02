import { expect,test,type Page,type Locator,type TestInfo } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import type { BrewLog,Recipe } from '../src/types'

// Product witness only: existing routes and real semantic rig, no artwork,
// runtime styling, forced transforms or synthetic stored sensory outcomes.
const raw=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)!])))
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const nav=(page:Page)=>page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button')
const dock=(page:Page)=>page.getByRole('button',{name:'Enso: перейти к текущей подсказке',exact:true})
const actor=(page:Page)=>page.locator('[data-living-enso]')
const memory=(page:Page)=>panel(page).getByRole('region',{name:'Предыдущая сопоставимая проба'})
const seedSkill='enthusiast'
const notice=async(page:Page)=>{const a=page.getByRole('button',{name:'Понятно',exact:true});if(await a.isVisible())await a.click()}

// Measure actual viewport geometry and natural animation frames. A safe dock
// is not a failure if the current question/action owns its semantic target.
async function recordCue(page:Page,card:Locator,heading:Locator,stage:string,info:TestInfo,before:Record<string,string>,reduced:boolean){
  await expect(card).toBeVisible();await expect(heading).toBeVisible()
  await heading.scrollIntoViewIfNeeded()
  await expect(nav(page)).toHaveCount(4);await expect(actor(page)).toHaveCount(1);await expect(actor(page)).toBeVisible()
  const pointerCapture=reduced?Promise.resolve(false):page.locator('[data-living-enso] #held-pointer').waitFor({state:'visible',timeout:5200}).then(async()=>{await page.screenshot({path:info.outputPath(stage+'-natural-pointer-viewport.png')});return true},()=>false)
  const evidence=await card.evaluate(async el=>{
    const rect=(node:Element|null)=>{if(!node)return null;const r=node.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height,right:r.right,bottom:r.bottom}}
    const rig=document.querySelector<HTMLElement>('[data-living-enso]')
    const top=document.querySelector('.study-masthead:not(.today-study-badge)')
    const tabs=document.querySelector('.tabs.bmux-live-tabs')
    const targets=[...el.querySelectorAll<HTMLElement>('[data-enso-target]')]
    const allTargets=[...document.querySelectorAll<HTMLElement>('[data-enso-target]')].filter(n=>n.getClientRects().length>0).map(n=>({text:n.textContent,rect:rect(n),withinCard:el.contains(n)}))
    const buttons=[...el.querySelectorAll<HTMLButtonElement>('button')].filter(n=>n.getClientRects().length>0).map(n=>{const r=n.getBoundingClientRect();const visible=r.top>=0&&r.bottom<=innerHeight;const hit=visible?n.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2)):null;return {text:n.textContent,rect:rect(n),hit}})
    const intersects=(a:ReturnType<typeof rect>,b:ReturnType<typeof rect>)=>!!a&&!!b&&a.w>.5&&a.h>.5&&b.w>.5&&b.h>.5&&a.x<b.right-.5&&a.right>b.x+.5&&a.y<b.bottom-.5&&a.bottom>b.y+.5
    const frames:{t:number;placement:string|null;transform:string;rect:ReturnType<typeof rect>;ring:ReturnType<typeof rect>;legs:ReturnType<typeof rect>;overlap:boolean;running:number}[]=[]
    const duration=matchMedia('(prefers-reduced-motion: reduce)').matches?900:5000
    await new Promise<void>(resolve=>{let start:number|undefined;const sample=(t:number)=>{start??=t;const ring=rect(rig?.querySelector('.ring-core')??null),legs=rect(rig?.querySelector('#walking-legs')??null);frames.push({t:t-start,placement:rig?.dataset.ensoPlacement??null,transform:rig?getComputedStyle(rig).transform:'',rect:rect(rig??null),ring,legs,overlap:[ring,legs].some(bound=>intersects(bound,rect(tabs))||buttons.some(b=>intersects(bound,b.rect))),running:rig?.getAnimations({subtree:true}).filter(a=>a.playState==='running').length??0});if(t-start>=duration)resolve();else requestAnimationFrame(sample)};requestAnimationFrame(sample)})
    const masthead=rect(top),navRect=rect(tabs),safeTop=masthead&&masthead.y>=-.5&&masthead.y<innerHeight/2?Math.max(0,masthead.bottom):0,safeBottom=Math.min(innerHeight,navRect?.y??innerHeight)
    const outside=(r:ReturnType<typeof rect>)=>!!r&&r.w>.5&&r.h>.5&&(r.x<-.5||r.right>innerWidth+.5||r.y<safeTop-.5||r.bottom>safeBottom+.5)
    return {viewport:{w:innerWidth,h:innerHeight},card:rect(el),masthead,nav:navRect,actorCount:document.querySelectorAll('[data-living-enso]').length,targetCount:targets.length,targets:targets.map(n=>({text:n.textContent,rect:rect(n)})),allTargets,buttons,frames:frames.filter((_,i)=>i===0||i===frames.length-1||i%8===0),allFrameOverlap:frames.some(f=>f.overlap),allAnchorBoundsViolation:frames.some(f=>f.placement==='anchor'&&(outside(f.ring)||outside(f.legs))),anchorFrames:frames.filter(f=>f.placement==='anchor').length,transformCount:new Set(frames.map(f=>f.transform)).size,runningFrames:frames.filter(f=>f.running>0).length,dockAction:[...document.querySelectorAll<HTMLButtonElement>('.living-enso-dock-action')].map(n=>({visible:!n.hidden&&n.getClientRects().length>0,disabled:n.disabled}))}
  })
  const pointerVisible=await pointerCapture
  await page.screenshot({path:info.outputPath(stage+'-viewport.png')})
  await writeFile(info.outputPath(stage+'.json'),JSON.stringify({...evidence,reduced,pointerVisible},null,2))
  // Scroll to a different actual part of the page, then keyboard-activate
  // the existing stationary dock; do not activate any recipe action.
  await page.evaluate(()=>window.scrollTo(0,0));await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve())))
  if(!await dock(page).isVisible())await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
  await expect(dock(page)).toBeVisible();await expect(dock(page)).toBeEnabled()
  await dock(page).focus();await dock(page).press('Enter')
  const focus=await card.evaluate(el=>({inside:el.contains(document.activeElement),target:document.activeElement?.hasAttribute('data-enso-target'),text:document.activeElement?.textContent?.trim().slice(0,200)}))
  await page.screenshot({path:info.outputPath(stage+'-dock-focus-viewport.png')})
  const hits=[]
  for(const control of await card.getByRole('button').all()){
    await control.scrollIntoViewIfNeeded();hits.push(await control.evaluate(n=>{const r=n.getBoundingClientRect();return {text:n.textContent,w:r.width,h:r.height,hit:n.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))}}))
  }
  expect(await raw(page),'cue and dock focus must not write product data').toEqual(before)
  await writeFile(info.outputPath(stage+'.json'),JSON.stringify({...evidence,focus,hits,reduced,pointerVisible},null,2))
  console.log(JSON.stringify({kind:'guided-enso-cue',stage,viewport:evidence.viewport,targetCount:evidence.targetCount,card:evidence.card,placement:evidence.frames.at(-1)?.placement,anchorFrames:evidence.anchorFrames,transformCount:evidence.transformCount,runningFrames:evidence.runningFrames,overlap:evidence.allFrameOverlap,anchorBoundsViolation:evidence.allAnchorBoundsViolation,pointerVisible,focus,hits,reduced,rawUnchanged:true}))
  expect(evidence.targetCount,'current visible decision owns a semantic cue target').toBe(1)
  expect(evidence.anchorFrames,'current heading is visibly indicated when space permits').toBeGreaterThan(0)
  expect(evidence.allFrameOverlap,'painted ring/legs stay off actions and bottom navigation').toBe(false)
  expect(evidence.allAnchorBoundsViolation,'anchored visible ring/legs stay in viewport below masthead and above navigation').toBe(false)
  expect(focus).toMatchObject({inside:true,target:true})
  for(const hit of hits){expect(hit.w).toBeGreaterThanOrEqual(44);expect(hit.h).toBeGreaterThanOrEqual(44);expect(hit.hit).toBe(true)}
  expect(evidence.card!.h,'compact decision at narrow viewport').toBeLessThanOrEqual(stage==='body-question'?(evidence.viewport.w===320?240:180):245)
  if(reduced){expect(evidence.runningFrames).toBe(0);expect(evidence.transformCount).toBe(1)}
  else expect(evidence.runningFrames,'fresh natural gesture, not a forced transform').toBeGreaterThan(0)
}

for(const width of [320,390])for(const reduced of [false,true]){
  const height=width===320?568:844,mode=reduced?'reduced':'normal'
  test('Enso cue opportunity · body clarification · '+width+' · '+mode,async({page},info)=>{
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Living Enso is Recipe32 ON only')
    await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:reduced?'reduce':'no-preference'})
    const plan:Recipe={id:'cue-switch',title:'Switch · cue QA',method:'hario-switch',doseG:15,waterG:250,tempC:92,createdAt:1,grind:{size:'medium'},steps:[{duration:120,pourTo:250,valve:'closed'},{duration:60,pourTo:250,valve:'open'}]}
    await page.addInitScript(({plan,seedSkill})=>{if(!localStorage.getItem('brewmate.recipes.v1'))localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]));localStorage.setItem('brewmate.skillLevel.v1',seedSkill)},{plan,seedSkill})
    await page.goto('/#/recipes');await notice(page);await page.getByText(plan.title,{exact:true}).click()
    await page.clock.install();await page.clock.pauseAt(await page.evaluate(()=>Date.now())+1000)
    await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(121_000)
    await expect(page.locator('.steps [aria-current="step"]')).toContainText('Клапан: открой вручную')
    await page.clock.fastForward(59_000);await expect(page.getByRole('timer')).toHaveText('3:00')
    await page.getByRole('button',{name:'Завершить заваривание',exact:true}).click();await page.getByRole('button',{name:/Записать в журнал/i}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    await page.clock.resume();await notice(page)
    const before=await raw(page),[cup]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[];expect(cup).toMatchObject({method:'hario-switch',durationS:180,recipeId:plan.id})
    await button(page,'Да').click();await panel(page).locator('details.taste-liked > summary').click();await button(page,'Крепость').click()
    await panel(page).locator('details.taste-liked > summary').click();await button(page,'Плотнее тело').click()
    const card=panel(page).locator('fieldset.body-strength-choice');await expect(card).toBeVisible();await expect(card.getByRole('button')).toHaveCount(4)
    await expect(panel(page).locator('.guided-values')).toHaveCount(0)
    await recordCue(page,card,card.locator('legend'),'body-question',info,before,reduced)
    await card.getByRole('button',{name:'Не сейчас',exact:true}).click();await expect(card).toHaveCount(0)
    await expect(actor(page)).toHaveAttribute('data-enso-placement','dock');await expect(dock(page)).toHaveCount(0)
    expect(await raw(page)).toEqual(before)
  })

  for(const result of (width===390&&!reduced?['better','unknown']:['better']))test('Enso cue opportunity · memory '+result+' · '+width+' · '+mode,async({page},info)=>{
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Living Enso is Recipe32 ON only');test.setTimeout(60_000)
    await page.setViewportSize({width,height});await page.emulateMedia({reducedMotion:reduced?'reduce':'no-preference'})
    const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
    const water={name:'Профиль A',gh:60,alkalinity:30,tds:100};const lot={id:'cue-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
    const plan:Recipe={id:'cue-v60',title:'V60 · cue QA',method:'v60',doseG:15,waterG:250,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}
    await page.addInitScript(({plan,lot,water,seedSkill})=>{localStorage.setItem('brewmate.skillLevel.v1',seedSkill);if(localStorage.getItem('brewmate.recipes.v1'))return;localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]));localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]));localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))},{plan,lot,water,seedSkill})
    const brew=async()=>{await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a');await page.clock.fastForward(1000);await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(180_000);await expect(page.getByRole('timer')).toHaveText('3:00');await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)}
    const dryGoal=async()=>{if(await button(page,'Да').isVisible())await button(page,'Да').click();if(!await button(page,'Меньше сухости').isVisible())await panel(page).locator('.guided-goal-choice > summary').click();await button(page,'Меньше сухости').click();if(await button(page,'Равномерно').isVisible())await button(page,'Равномерно').click();await expect(button(page,'Слив: равномерно · изменить')).toBeVisible()}
    await page.goto('/#/recipes');await notice(page);await page.getByText(plan.title,{exact:true}).click();await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
    await brew();await dryGoal();await expect(panel(page).locator('.guided-values')).toContainText('92 °C');const [s]=JSON.parse((await raw(page))['brewmate.logs.v1']) as BrewLog[]
    await button(page,'Попробовать этот вариант').click();await brew();const [c]=JSON.parse((await raw(page))['brewmate.logs.v1']) as BrewLog[]
    expect([s.tempC,c.tempC,s.durationS,c.durationS]).toEqual([93,92,180,180]);await dryGoal();await button(page,'Подтверждаю условия').click();await panel(page).getByRole('group',{name:/сухость.*исходной чашк/i}).getByRole('button',{name:result==='better'?'Меньше':'Не знаю',exact:true}).click();await button(page,'Сохранить результат').click();await expect(page.getByRole('region',{name:'Сохранённый результат сравнения сухости',exact:true})).toBeVisible()
    const saved=await raw(page);const outcome=Object.keys(saved).filter(k=>k.startsWith('brewmate.temperature-outcome.v2.'));expect(outcome).toHaveLength(1)
    await page.goto('/#/journal/'+s.id);await button(page,'Создать рецепт').click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/);const [repeat]=JSON.parse((await raw(page))['brewmate.recipes.v1']) as Recipe[];expect((await raw(page))['brewmate.trial-source.v1.'+repeat.id]).toBe(JSON.stringify([s.id,s.createdAt,'repeat']))
    await brew();const before=await raw(page),[n]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[];expect(new Set([n.id,c.id,s.id]).size).toBe(3);expect(n.tempC).toBe(93);expect(before[outcome[0]]).toBe(saved[outcome[0]])
    await page.clock.resume();await notice(page);await dryGoal();const card=memory(page);await expect(card).toBeVisible()
    if(result==='unknown'){await expect(card).toContainText('В прошлой пробе сухость не удалось сравнить.');await expect(card.locator('[data-enso-target]')).toHaveCount(0);await expect(card.getByRole('button')).toHaveCount(0);await expect(actor(page)).toHaveAttribute('data-enso-placement','dock');await expect(button(page,'Попробовать 92 °C')).toHaveCount(0);expect(await raw(page)).toEqual(before);await page.screenshot({path:info.outputPath('neutral-dock-viewport.png')});return}
    await expect(card.getByRole('button',{name:'Да, сопоставимы',exact:true})).toBeVisible()
    await expect(button(page,'Попробовать 92 °C')).toHaveCount(0)
    await recordCue(page,card,card.locator('h3'),'memory-confirmation',info,before,reduced)
    await card.getByRole('button',{name:'Да, сопоставимы',exact:true}).click();await expect(button(page,'Попробовать 92 °C')).toBeVisible()
    await recordCue(page,card,card.locator('h3'),'memory-action',info,before,reduced)
    // Deliberately decline rather than create a recipe; quiet dock and exact
    // persistent bytes after the real optional choice.
    await card.getByRole('button',{name:'Не сейчас',exact:true}).click();await expect(card).toHaveCount(0)
    await expect(actor(page)).toHaveAttribute('data-enso-placement','dock');await expect(dock(page)).toHaveCount(0)
    expect(await raw(page)).toEqual(before)
  })
}
