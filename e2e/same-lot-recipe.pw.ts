import {methodSteps} from '../src/beans/engine'
import {openBeanContext} from './bean-disclosures'
import type {Recipe} from '../src/types'
import { expect, test } from '@playwright/test'

const bean = { id: 'lot-a', name: 'Руанда Киву', roastDate: '2026-12-01', createdAt: 10 }
const cup = {
  id: 'good-cup', title: 'Утренний V60', beanId: bean.id, beanName: bean.name, beanRoastDate: bean.roastDate,
  method: 'v60', doseG: 15, waterG: 243, tempC: 92, steps: [{ duration: 45, pourTo: 40 }, { duration: 90, pourTo: 243 }],
  createdAt: 1000, startedAt: 100, durationS: 135,
}
const wrong = { ...cup, id: 'same-name', beanId: 'lot-b', waterG: 250, tempC: 96, startedAt: 500 }

test.use({ serviceWorkers: 'block' })

for (const stale of [false, true]) {
  test(`repeats only the saved plan for this V60 lot${stale ? ' and rechecks it before writing' : ''}`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 844 })
    await page.addInitScript(({ bean, cup, wrong }) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([wrong, cup]))
      for (const log of [wrong, cup]) {
        localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([log.id, log.createdAt]), 'Повторить')
      }
    }, { bean, cup, wrong })
    await page.goto('/#/beans/lot-a')
    await page.getByRole('button', { name: 'V60', exact: true }).click()
    await page.getByRole('button', { name: '18 г', exact: true }).click()
    const card = page.getByRole('region', { name: 'Рецепт из журнала для этой партии' })
    await expect(card).toHaveCount(0)
    await page.getByRole('button', { name: '15 г', exact: true }).click()
    await expect(card).toContainText('243 г воды · 92 °C')
    await expect(card.getByRole('link', { name: 'Открыть исходную чашку' })).toHaveAttribute('href', '#/journal/good-cup')
    if (stale) await page.evaluate(wrong => localStorage.setItem('brewmate.logs.v1', JSON.stringify([wrong])), wrong)
    await card.getByRole('button', { name: 'Заварить по плану из журнала' }).click()
    if (stale) {
      await expect(page.getByRole('alert')).toContainText('Чашка или настройки изменились')
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toEqual([])
      return
    }
    await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeVisible()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toMatchObject([
      { beanId: bean.id, doseG: 15, waterG: 243, tempC: 92, steps: cup.steps },
    ])
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([wrong, cup])
  })
}

for (const scenario of ['bean','grinder','verdict','cancel-and-confirm','matched','lock-busy'] as const) {
  test(`same-lot water repeat verifies context after delayed choice: ${scenario}`, async ({page,context}) => {
    const home = { id:'comandante-c40', label:'Дом', profileId:'01234567-1234-4321-8123-456789abcdef' }
    const waterA = {name:'План A',gh:0}
    const waterB = {name:'Чашка B',gh:20}
    const source = {...cup,id:'water-cup',grind:{size:'medium',setting:'23 клика',grinder:home},waterPlan:waterA,
      waterSnapshot:scenario==='matched'?waterA:waterB}
    await context.addInitScript(({bean,source,home})=>{
      if(localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([source]))
      localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:home,calibration:{}}))
      localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([source.id,source.createdAt]),'Повторить')
    },{bean,source,home})
    await page.setViewportSize({width:320,height:844})
    await page.goto('/#/beans/lot-a')
    await page.getByRole('button',{name:'V60',exact:true}).click()
    await page.getByRole('button',{name:'15 г',exact:true}).click()
    const card=page.getByRole('region',{name:'Рецепт из журнала для этой партии'})
    await card.getByRole('button',{name:'Заварить по плану из журнала'}).click()
    const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
    const recipes=()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]'))
    if(scenario==='matched') {
      await expect(dialog).toHaveCount(0)
      await expect(page.getByRole('timer')).toHaveText('0:00')
      expect(await recipes()).toMatchObject([{waterPlan:waterA}])
      return
    }
    await expect(dialog).toBeVisible()
    expect(await recipes()).toEqual([])
    if(scenario==='cancel-and-confirm') {
      await dialog.getByRole('button',{name:'Отмена',exact:true}).click()
      await expect(dialog).toHaveCount(0)
      expect(await recipes()).toEqual([])
      await card.getByRole('button',{name:'Заварить по плану из журнала'}).click()
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      expect(await recipes()).toMatchObject([{waterPlan:waterB}])
      expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([source])
      return
    }
    const other=await context.newPage()
    await other.goto('/')
    if(scenario==='lock-busy') {
      await other.evaluate(async()=>{
        let entered!:()=>void
        const ready=new Promise<void>(resolve=>{entered=resolve})
        void navigator.locks.request('brewmate:bean-recipe-create:v1',()=>new Promise<void>(resolve=>{
          Object.assign(window,{releaseWaterFixtureLock:resolve})
          entered()
        }))
        await ready
      })
      await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
      await expect(dialog.getByRole('alert')).toContainText('В другой вкладке уже сохраняется рецепт')
      expect(await recipes()).toEqual([])
      await other.evaluate(()=>(window as unknown as {releaseWaterFixtureLock:()=>void}).releaseWaterFixtureLock())
      await other.close()
      await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      expect(await recipes()).toMatchObject([{waterPlan:waterB}])
      return
    }
    await other.evaluate(({scenario,bean,source,home})=>{
      if(scenario==='bean')localStorage.setItem('brewmate.beans.v1',JSON.stringify([{...bean,roastDate:'2026-12-02'}]))
      if(scenario==='grinder')localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:{...home,label:'Работа',profileId:'01234567-1234-4321-8123-456789abcdee'},calibration:{}}))
      if(scenario==='verdict')localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([source.id,source.createdAt]),'Не повторять')
    },{scenario,bean,source,home})
    await other.close()
    await dialog.getByRole('button',{name:/^Вода чашки:/}).click()
    await expect(dialog.getByRole('alert')).toContainText(scenario==='bean'?'Партия изменилась':'Чашка или настройки изменились')
    expect(await recipes()).toEqual([])
    await expect(dialog).toBeVisible()
  })
}

for (const width of [320, 390]) {
  test(`beans audit preserves selected method and dose when opening full passport and returning at ${width}px`, async ({page}, info) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.goto('/#/')
    const b = (name: string) => page.getByRole('button', {name, exact:true})
    await b('Ввести вручную').click()
    await page.getByLabel('Название зерна').fill('Проверка выбора')
    await b('Подтвердить зерно').click()
    await page.getByLabel('Способ заваривания').selectOption('v60')
    if (!await b('18 г').isVisible()) await page.getByText('Доза кофе · 15 г', {exact:true}).click()
    await b('18 г').click()
    await expect(page.getByRole('region',{name:'Стартовый рецепт'})).toContainText('18 г кофе · 288 г воды')
    await page.screenshot({path:info.outputPath('starter.png'),fullPage:true})
    const lotUrl = page.url()
    await b('Все настройки зерна').click()
    await expect(b('V60')).toHaveAttribute('aria-pressed','true')
    await expect(b('18 г')).toHaveAttribute('aria-pressed','true')
    await expect(page.getByRole('heading',{name:'V60 · 18 г кофе'})).toBeVisible()
    await b('Готово').click()
    await page.evaluate(url => {location.hash = new URL(url).hash}, lotUrl)
    await expect(b('V60')).toHaveAttribute('aria-pressed','true')
    await expect(b('18 г')).toHaveAttribute('aria-pressed','true')
    // This is in-document selection, not saved recipe data. Reload does not persist it.
    await page.reload()
    await expect(b('V60')).toHaveAttribute('aria-pressed','false')
    await expect(b('18 г')).toHaveAttribute('aria-pressed','false')
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') || '[]'))).toEqual([])
  })

  test(`beans audit different dose shows reference only at ${width}px`, async ({page}, info) => {
    await page.setViewportSize({width,height:width===320?568:844})
    await page.addInitScript(({bean,cup,wrong}) => {
      if (localStorage.getItem('brewmate.beans.v1')) return
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup,wrong]))
      for (const item of [cup,wrong]) localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([item.id,item.createdAt]),'Повторить')
    },{bean,cup,wrong})
    await page.goto('/#/beans/lot-a')
    const b = (name:string) => page.getByRole('button',{name,exact:true})
    await b('V60').click()
    await b('18 г').click()
    const card = page.getByRole('region',{name:'Стартовый план'})
    await card.getByText('Почему такой план',{exact:true}).click()
    await card.scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('different-dose.png'),fullPage:true})
    await expect(page.getByRole('region',{name:'Рецепт из журнала для этой партии'})).toHaveCount(0)
    const hint = page.getByRole('note',{name:'Другая доза в журнале'})
    await expect(hint).toContainText('15 г')
    await expect(hint).toContainText('18 г')
    await expect(hint.getByRole('link',{name:'Открыть чашку'})).toHaveAttribute('href','#/journal/good-cup')
    await expect(hint.getByRole('button')).toHaveCount(0)
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]'))).toEqual([])
    await b('15 г').click()
    await expect(hint).toHaveCount(0)
    await expect(page.getByRole('region',{name:'Рецепт из журнала для этой партии'})).toContainText('243 г воды · 92 °C')
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([cup,wrong])
  })
}

for (const width of [320, 390]) test(`journal grind stays with the selected brew through start at ${width}px`, async ({page}, info) => {
  const home = { id:'comandante-c40', label:'Дом', profileId:'01234567-1234-4321-8123-456789abcdef' }
  const source = { ...cup, grind:{size:'medium', setting:'23 клика', grinder:home} }
  await page.setViewportSize({width, height:width === 320 ? 568 : 844})
  await page.addInitScript(({bean,source,home}) => {
    if (localStorage.getItem('brewmate.beans.v1')) return
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([source]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({grinder:home,
      calibration:{medium:'27 кликов', medium_fine:'27 кликов', medium_coarse:'27 кликов'}}))
    localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([source.id,source.createdAt]), 'Повторить')
  }, {bean,source,home})
  await page.goto('/#/beans')
  const study = process.env.VITE_BM_RECIPE_STUDY === '1'
  await page.getByText(bean.name,{exact:true}).click()
  if (study) {
    await expect(page.locator('html')).toHaveAttribute('data-recipe-study','recipe32')
    await page.getByLabel('Метод заваривания').selectOption('v60')
  } else await page.getByRole('button',{name:'V60',exact:true}).click()

  const group = page.getByRole('group',{name:'Помол из журнала'})
  const grind = group.getByText('Comandante C40 · 23 клика · средний',{exact:true})
  const brew = group.getByRole('button',{name:'Заварить по плану из журнала'})
  await expect(grind).toBeVisible()
  await expect(group).not.toContainText('27 кликов')
  await expect(page.getByRole('region',{name:'Стартовый план'}).getByText('27 кликов',{exact:true})).toBeVisible()
  const shot = (name:string) => page.screenshot({path:info.outputPath(name+'.png')})
  if (study) {
    // Navigate the form as a keyboard user. No locator click before checking the viewport.
    for (let i=0; i<12 && !await brew.evaluate(el=>el===document.activeElement); i++) await page.keyboard.press('Tab')
    await expect(brew).toBeFocused()
    await expect.poll(()=>group.evaluate(async el=>{
      const y = scrollY
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
      if (y !== scrollY) return false
      const bottom = document.querySelector('.tabs')!.getBoundingClientRect().top
      return [el.querySelector('strong')!,el.querySelector('button')!].every(node=>{
        const r=node.getBoundingClientRect()
        return r.top>=0 && r.bottom<=bottom && r.left>=0 && r.right<=innerWidth &&
          [r.top+2,r.top+r.height/2,r.bottom-2].every(py=>node.contains(document.elementFromPoint(r.left+r.width/2,py)))
      })
    })).toBe(true)
    await shot('selected-plan')
  }
  await brew.click()
  const start=page.getByRole('button',{name:'Старт',exact:true})
  await expect(start).toBeEnabled()
  await expect(page.locator('.timer-summary').getByText(/23 клика/)).toBeVisible()
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toMatchObject([
    {grind:source.grind, doseG:15, waterG:243, tempC:92},
  ])
  await shot('ready')
  await start.click()
  await expect(page.getByRole('button',{name:'Пауза',exact:true})).toBeVisible()
  await expect(page.getByRole('timer')).not.toHaveText('0:00')
  await shot('running')
})

{
const bean={id:'dot-qa-lot',name:'QA same lot',roastDate:'2026-12-01',createdAt:1}
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Моя вода QA',gh:60,alkalinity:30,tds:100}
for(const {method,setting,eligible} of [
 {method:'v60',setting:'24 клика',eligible:true},
 {method:'moccamaster',setting:'24 клика',eligible:true},
 {method:'moccamaster',setting:'примерно 24 клика',eligible:false},
 {method:'moccamaster',setting:'не знаю',eligible:false},
] as const) test(method+' machine exact history: previous successful cup from real timer · '+setting,async({page},info)=>{
 const dose=method==='v60'?15:55,waterG=method==='v60'?243:950
 const steps=method==='v60'?[{duration:45,pourTo:45},{duration:135,pourTo:waterG}]:methodSteps(method,dose,waterG,{bloom:0,moccamasterMode:'standard'})
 const plan:Recipe={id:'dot-qa-plan',title:'QA earlier brew',method,doseG:dose,waterG,tempC:93,steps,beanId:bean.id,beanRoastDate:bean.roastDate,grind:{size:'medium',setting,grinder},waterPlan:water,createdAt:1}
 await page.setViewportSize({width:390,height:844})
 await page.addInitScript(({bean,plan,grinder,water})=>{if(localStorage.getItem('brewmate.recipes.v1'))return;localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]));localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{medium:'27 кликов',medium_fine:'27 кликов',medium_coarse:'27 кликов'}}));localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'qa'}]))},{bean,plan,grinder,water})
 await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
 await page.getByText(plan.title,{exact:true}).click();await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:qa');await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
 await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(steps.reduce((a,b)=>a+b.duration,0)*1000)
 const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click();await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
 const repeat=page.getByRole('button',{name:'Повторить',exact:true});if(!await repeat.isVisible())await page.getByText('Дополнить запись',{exact:false}).first().click();await repeat.click()
 const snapshot=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>['brewmate.recipes.v1','brewmate.logs.v1','brewmate.beans.v1','brewmate.water-profiles.v1','brewmate.grinder.v1'].includes(k)||k.startsWith('brewmate.decision.v1.')).sort().map(k=>[k,localStorage.getItem(k)])))
 const before=await snapshot(),[cup]=JSON.parse(before['brewmate.logs.v1']!);expect(cup).toMatchObject({method,doseG:dose,waterG,tempC:93,waterSnapshot:water,waterPlan:water,grind:plan.grind});expect(before['brewmate.decision.v1.'+JSON.stringify([cup.id,cup.createdAt])]).toBe('Повторить')
 await page.goto('/#/beans/'+bean.id);await page.reload();const methodSelect=page.getByRole('combobox',{name:'Метод заваривания',exact:true});if(await methodSelect.isVisible())await methodSelect.selectOption(method);else await page.getByRole('button',{name:method==='v60'?'V60':'Moccamaster',exact:true}).click();await page.getByRole('textbox',{name:'Своя доза, г'}).fill(String(dose))
 await openBeanContext(page);await page.getByLabel('Плановая вода',{exact:true}).selectOption('profile:qa');if(method==='moccamaster')await page.getByLabel('Штатный цикл без предсмачивания').check()
 const card=page.getByRole('region',{name:'Рецепт из журнала для этой партии'});console.log(JSON.stringify({method,cupId:cup.id,dose,sourceWater:cup.waterG,recordedWater:cup.waterSnapshot,cardCount:await card.count(),rawUnchanged:JSON.stringify(await snapshot())===JSON.stringify(before)}));await page.screenshot({path:info.outputPath('same-lot.png'),fullPage:true});expect(await snapshot()).toEqual(before)
 if(!eligible){await expect(card).toHaveCount(0);expect(await snapshot()).toEqual(before);return}
 await expect(card).toContainText(`${waterG} г воды`);await expect(card).toContainText('24 клика')
 if(method==='moccamaster'){
  await page.getByLabel('С ручным предсмачиванием',{exact:true}).check();await expect(card).toHaveCount(0)
  await page.getByLabel('Штатный цикл без предсмачивания').check();await expect(card).toBeVisible()
  await page.getByLabel('Плановая вода',{exact:true}).selectOption('');await expect(card).toHaveCount(0);await page.getByLabel('Плановая вода',{exact:true}).selectOption('profile:qa');await expect(card).toBeVisible()
  await page.getByRole('textbox',{name:'Своя доза, г'}).fill('60');await expect(card).toHaveCount(0);await page.getByRole('textbox',{name:'Своя доза, г'}).fill('55');await expect(card).toBeVisible()
  expect(await snapshot()).toEqual(before)
 }
 await card.getByRole('button',{name:'Заварить по плану из журнала'}).click();await expect(page.getByRole('timer')).toHaveText('0:00');await expect(page.getByRole('combobox',{name:/Вода для этой чашки/})).toHaveValue('')
 const after=await snapshot(),recipes=JSON.parse(after['brewmate.recipes.v1']!);expect(after['brewmate.logs.v1']).toBe(before['brewmate.logs.v1']);expect(recipes).toHaveLength(2);expect(recipes.find((r:Recipe)=>r.id!==plan.id)).toMatchObject({method,doseG:dose,waterG,tempC:93,steps,grind:plan.grind,waterPlan:water});expect(recipes.find((r:Recipe)=>r.id===plan.id)).toEqual(plan)

})

}

{
  for(const scenario of ['missing-water','other-grinder','other-mode','other-dose','switch','unsupported'] as const) {
    test('historical recipe cannot bypass core same-lot scope · '+scenario, async({page},info)=>{
      const {createBrewLogProvenance,updateBrewLogWithProvenance}=await import('../src/brewlog/provenance')
      const home={id:'timemore-c3-esp',label:'Дом',profileId:'11111111-1111-4111-8111-111111111111'}
      const foreign={...home,label:'Работа',profileId:'22222222-2222-4222-8222-222222222222'}
      const water={name:'Моя вода QA',gh:60,alkalinity:30,tds:100}
      const method=scenario==='switch'?'hario-switch':scenario==='unsupported'?'aero':'moccamaster'
      const dose=method==='moccamaster'?55:15,waterG=method==='moccamaster'?950:250
      const steps=methodSteps(method,dose,waterG,{bloom:scenario==='other-mode'?35:0,moccamasterMode:scenario==='other-mode'?'manual-prewet':'standard'})
      const raw={...cup,id:'prior-success',recipeId:'prior-plan',method,doseG:dose,waterG,tempC:93,steps,
        grind:{size:'medium' as const,setting:'24 клика',grinder:scenario==='other-grinder'?foreign:home},
        ...(method==='aero'?{}:{waterPlan:water,waterSnapshot:water})}
      const source=updateBrewLogWithProvenance({...raw,provenance:createBrewLogProvenance(raw,raw.createdAt)}, {rating:5,taste:'balanced'},raw.createdAt+1)
      await page.setViewportSize({width:390,height:844})
      await page.addInitScript(({bean,source,home,water})=>{
        if(localStorage.getItem('brewmate.beans.v1'))return
        localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
        localStorage.setItem('brewmate.logs.v1',JSON.stringify([source]))
        localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:home,calibration:{medium:'27 кликов',medium_fine:'27 кликов',medium_coarse:'27 кликов'}}))
        localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'qa'}]))
      },{bean,source,home,water})
      await page.goto('/#/beans/'+bean.id)
      const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
      const methodSelect=page.getByRole('combobox',{name:'Метод заваривания',exact:true})
      if(await methodSelect.isVisible())await methodSelect.selectOption(method)
      else await page.getByRole('button',{name:method==='moccamaster'?'Moccamaster':method==='hario-switch'?'Hario Switch':'Аэропресс',exact:true}).click()
      await page.getByRole('textbox',{name:'Своя доза, г'}).fill(String(scenario==='other-dose'?60:dose))
      if(method==='moccamaster')await page.getByLabel('Штатный цикл без предсмачивания').check()
      const context=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>['brewmate.recipes.v1','brewmate.logs.v1','brewmate.beans.v1','brewmate.water-profiles.v1','brewmate.grinder.v1','brewmate.extraction-records.v1'].includes(k)||k.startsWith('brewmate.decision.v1.')||k.startsWith('brewmate.trial-source.v1.')).sort().map(k=>[k,localStorage.getItem(k)])))
      const before=await context()
      const card=page.getByRole('region',{name:'Рецепт из журнала для этой партии'})
      const alternate=page.getByRole('button',{name:'Использовать исторический рецепт',exact:true})
      await expect(card).toHaveCount(0)
      await expect(page.getByRole('button',{name:'Создать рецепт',exact:true})).toBeEnabled()
      console.log(JSON.stringify({scenario,legacyCount:await alternate.count(),strictCount:await card.count(),rawUnchanged:JSON.stringify(await context())===JSON.stringify(before)}))
      await page.screenshot({path:info.outputPath('missing-named-water.png'),fullPage:true})
      expect(await context()).toEqual(before)
      if(scenario==='unsupported'){
        await expect(alternate).toBeVisible()
        return
      }
      await expect(alternate).toHaveCount(0)
      await openBeanContext(page)
      await page.getByLabel('Плановая вода',{exact:true}).selectOption('profile:qa')
      if(scenario==='missing-water'||scenario==='switch'){
        await expect(card).toBeVisible()
        await expect(card).toContainText('24 клика')
      }else if(scenario==='other-dose'){
        await expect(card).toHaveCount(0)
        const hint=page.getByRole('note',{name:'Другая доза в журнале'})
        await expect(hint).toContainText('55 г')
        await expect(hint).toContainText('60 г')
        await expect(hint.getByRole('button')).toHaveCount(0)
      }else{
        await expect(card).toHaveCount(0)
        if(scenario==='other-mode'){
          await page.getByLabel('С ручным предсмачиванием',{exact:true}).check()
          await expect(card).toBeVisible()
        }
      }
      await expect(alternate).toHaveCount(0)
      expect(await context()).toEqual(before)
      await page.screenshot({path:info.outputPath('explicit-named-water.png'),fullPage:true})
    })
  }
}

{
  for(const scenario of ['foreign-grinder','mode-dose','deleted-source','v60','switch','unsupported'] as const) {
    test('saved dial-in profile is reference without exact core context · '+scenario, async({page},info)=>{
      const {createBrewLogProvenance,updateBrewLogWithProvenance}=await import('../src/brewlog/provenance')
      const {assessTrialEvidenceConfidence}=await import('../src/beans/dialIn')
      const {profileFromRepeatableEvidence}=await import('../src/beans/dialInProfile')
      const home={id:'timemore-c3-esp',label:'Дом',profileId:'11111111-1111-4111-8111-111111111111'}
      const foreign={...home,label:'Работа',profileId:'22222222-2222-4222-8222-222222222222'}
      const water={name:'Моя вода QA',gh:60,alkalinity:30,tds:100}
      const method=scenario==='switch'?'hario-switch':scenario==='v60'?'v60':scenario==='unsupported'?'aero':'moccamaster'
      const dose=method==='moccamaster'?55:15,waterG=method==='moccamaster'?950:250
      const grinder=scenario==='foreign-grinder'||scenario==='v60'||scenario==='switch'?foreign:home
      const steps=methodSteps(method,dose,waterG,{bloom:method==='moccamaster'?35:0,moccamasterMode:'manual-prewet'})
      const durationS=steps.reduce((n,s)=>n+s.duration,0)
      const seed={...cup,id:'baseline',recipeId:'baseline-plan',method,doseG:dose,waterG,tempC:93,steps,durationS,
        startedAt:1,createdAt:1+durationS*1000,waterTdsBand:'medium' as const,
        grind:{size:'medium' as const,setting:'23 клика',grinder},
        ...(method==='aero'?{}:{waterPlan:water,waterSnapshot:water})}
      const baseline=updateBrewLogWithProvenance({...seed,provenance:createBrewLogProvenance(seed,seed.createdAt)},{taste:'sour',rating:3},seed.createdAt+1)
      const trials=[1,2,3].map(i=>{
        const startedAt=seed.createdAt+i*1000000,createdAt=startedAt+durationS*1000
        const trial={...seed,id:'trial-'+i,recipeId:'trial-plan-'+i,startedAt,createdAt,
          grind:{...seed.grind,setting:'24 клика'},trial:{sourceLogId:baseline.id,variable:'grind' as const,baselineTaste:'sour' as const}}
        return updateBrewLogWithProvenance({...trial,provenance:createBrewLogProvenance(trial,createdAt)},{taste:'balanced',rating:5},createdAt+1)
      })
      const last=trials[2]
      const confidence=assessTrialEvidenceConfidence(baseline,trials,last)
      expect(confidence).toMatchObject({status:'repeatable',ratedTrials:3,balancedTrials:3})
      const saved=profileFromRepeatableEvidence(last,confidence,last.createdAt+2)!
      expect(saved).toMatchObject({sourceLogId:last.id,grinderId:grinder.id,grinderSetting:'24 клика',positiveTrials:3,totalTrials:3})
      expect(saved).not.toHaveProperty('waterPlan')
      expect(saved).not.toHaveProperty('profileId')
      const logs=scenario==='deleted-source'?[baseline,...trials.slice(0,2)]:[baseline,...trials]
      await page.setViewportSize({width:390,height:844})
      await page.addInitScript(({bean,logs,home,water,saved})=>{
        if(localStorage.getItem('brewmate.beans.v1'))return
        localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
        localStorage.setItem('brewmate.logs.v1',JSON.stringify(logs))
        localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:home,calibration:{medium:'27 кликов',medium_fine:'27 кликов',medium_coarse:'27 кликов'}}))
        localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'qa'}]))
        localStorage.setItem('brewmate.dial-in-profiles.v1',JSON.stringify([saved]))
      },{bean,logs,home,water,saved})
      await page.goto('/#/beans/'+bean.id)
      const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
      const raw=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>['brewmate.recipes.v1','brewmate.logs.v1','brewmate.beans.v1','brewmate.water-profiles.v1','brewmate.grinder.v1','brewmate.dial-in-profiles.v1','brewmate.extraction-records.v1'].includes(k)||k.startsWith('brewmate.decision.v1.')||k.startsWith('brewmate.trial-source.v1.')).sort().map(k=>[k,localStorage.getItem(k)])))
      const before=await raw()
      const methodSelect=page.getByRole('combobox',{name:'Метод заваривания',exact:true})
      if(await methodSelect.isVisible())await methodSelect.selectOption(method)
      else await page.getByRole('button',{name:method==='moccamaster'?'Moccamaster':method==='hario-switch'?'Hario Switch':method==='v60'?'V60':'Аэропресс',exact:true}).click()
      await page.getByRole('textbox',{name:'Своя доза, г'}).fill(String(method==='moccamaster'?60:dose))
      if(method==='moccamaster')await page.getByLabel('Штатный цикл без предсмачивания').check()
      await openBeanContext(page)
      await page.getByRole('button',{name:/Средний TDS/}).click()
      const card=page.getByRole('region',{name:'Рецепт из журнала для этой партии'})
      const apply=page.getByRole('button',{name:'Использовать этот профиль для рецепта',exact:true})
      const title=page.getByText('Сохранённый профиль · '+(method==='moccamaster'?'Moccamaster':method==='v60'?'V60':method==='hario-switch'?'Hario Switch':'Аэропресс'),{exact:true})
      await expect(title).toBeVisible()
      await expect(card).toHaveCount(0)
      const sourceLink=page.getByRole('link',{name:'Открыть пробу в журнале'})
      if(scenario==='deleted-source'){
        await expect(sourceLink).toHaveCount(0)
        await expect(page.getByText('Проба, по которой сохранён профиль, недоступна на этом устройстве.')).toBeVisible()
      }else await expect(sourceLink).toHaveAttribute('href','#/journal/'+last.id)
      expect(await raw()).toEqual(before)
      console.log(JSON.stringify({scenario,legacyApply:await apply.count(),strictCount:await card.count(),rawUnchanged:true,profile:saved}))
      await title.scrollIntoViewIfNeeded()
      await page.screenshot({path:info.outputPath('profile.png'),fullPage:true})
      if(scenario==='unsupported'){
        await expect(apply).toBeVisible()
        return
      }
      await expect(apply).toHaveCount(0)
      await expect(page.getByText(/Сохранённый профиль — только ориентир/)).toBeVisible()
      await expect(page.getByRole('button',{name:'Создать рецепт',exact:true})).toBeEnabled()
      // These actual light history cards sit inside the Study dark starter.
      // Test their visible text, not the dark parent's color or an assumed palette.
      if(scenario==='foreign-grinder'){
        const starter=page.locator('.compact-brew-card')
        await expect(starter.locator(':scope > .card')).toHaveCount(2)
        for(const width of [320,390]) for(const colorScheme of ['light','dark'] as const){
          await page.setViewportSize({width,height:844})
          await page.emulateMedia({colorScheme})
          const samples=await starter.evaluate(root=>{
            type Pixel=[number,number,number,number]
            const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1
            const ctx=canvas.getContext('2d')!
            const pixel=(value:string):Pixel=>{
              ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1)
              const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;return [r,g,b,a/255]
            }
            const over=(top:Pixel,bottom:Pixel):Pixel=>{
              const a=top[3]+bottom[3]*(1-top[3])
              return a===0?[0,0,0,0]:[0,1,2].map(i=>(top[i]*top[3]+bottom[i]*bottom[3]*(1-top[3]))/a).concat(a) as Pixel
            }
            const backdrop=(el:Element):Pixel=>over(pixel(getComputedStyle(el).backgroundColor),el.parentElement?backdrop(el.parentElement):[255,255,255,1])
            const luminance=(value:Pixel)=>value.slice(0,3).map(v=>{
              const s=v/255;return s<=0.04045?s/12.92:((s+0.055)/1.055)**2.4
            }).reduce((n,c,i)=>n+c*[0.2126,0.7152,0.0722][i],0)
            const paint=(el:Element)=>{
              const css=getComputedStyle(el),bg=backdrop(el),fg=over(pixel(css.color),bg)
              const [hi,lo]=[luminance(fg),luminance(bg)].sort((x,y)=>y-x)
              return {text:el.textContent?.trim(),fg:css.color,bg:css.backgroundColor,ratio:(hi+0.05)/(lo+0.05)}
            }
            return {
              study:document.documentElement.getAttribute('data-recipe-study'),
              parent:paint(root),parentTitle:paint(root.querySelector(':scope > h3')!),
              parentSmall:paint(root.querySelector(':scope > .small')!),
              cards:Array.from(root.querySelectorAll(':scope > .card'),panel=>({
                panel:paint(panel),title:paint(panel.querySelector(':scope > b')!),
                text:Array.from(panel.querySelectorAll(':scope > :is(div,b,h3)'),paint),
              })),
              sourceLink:paint(root.querySelector(':scope > .card .btn.secondary')!),
            }
          })
          console.log(JSON.stringify({contrastWidth:width,colorScheme,samples}))
          await starter.locator(':scope > .card').first().scrollIntoViewIfNeeded()
          await page.screenshot({path:info.outputPath('contrast-'+width+'-'+colorScheme+'.png'),fullPage:true})
          for(const [index,panel] of samples.cards.entries()){
            expect.soft(panel.panel.ratio,'history panel '+index).toBeGreaterThanOrEqual(4.5)
            expect.soft(panel.title.ratio,'history heading '+index).toBeGreaterThanOrEqual(4.5)
            for(const text of panel.text)expect.soft(text.ratio,text.text).toBeGreaterThanOrEqual(4.5)
          }
          expect(samples.cards[0].text.some(t=>t.text?.includes('Сохранённый профиль — только ориентир'))).toBe(true)
          expect(samples.cards[1].title.text).toBe('Данные твоих завариваний')
          expect.soft(samples.parentTitle.ratio).toBeGreaterThanOrEqual(4.5)
          expect.soft(samples.parentSmall.ratio).toBeGreaterThanOrEqual(4.5)
          expect.soft(samples.sourceLink.ratio).toBeGreaterThanOrEqual(4.5)
          if(samples.study==='recipe32'){
            expect(samples.cards.map(p=>p.panel.bg)).toEqual(['rgb(249, 246, 236)','rgb(249, 246, 236)'])
            expect(samples.parent.bg).toBe('rgb(24, 33, 31)')
            expect(samples.parentTitle.fg).toBe('rgb(247, 245, 234)')
            expect(samples.parentSmall.fg).toBe('rgb(247, 245, 234)')
            expect(samples.sourceLink.fg).toBe('rgb(247, 245, 234)')
            expect(samples.sourceLink.bg).toBe('rgb(37, 52, 46)')
          }
          expect(await raw()).toEqual(before)
        }
      }
      // A matched original trial is still available through the strict path,
      // with actual named water, the original dose and exact machine mode.
      if(scenario==='mode-dose'){
        await page.getByLabel('Плановая вода',{exact:true}).selectOption('profile:qa')
        await page.getByLabel('С ручным предсмачиванием',{exact:true}).check()
        const hint=page.getByRole('note',{name:'Другая доза в журнале'})
        await expect(hint).toContainText('55 г')
        await expect(hint).toContainText('60 г')
        await expect(hint.getByRole('button')).toHaveCount(0)
        await page.getByRole('textbox',{name:'Своя доза, г'}).fill('55')
        await expect(card).toContainText('950 г воды')
        await expect(card).toContainText('24 клика')
        await expect(card.getByRole('link',{name:'Открыть исходную чашку'})).toHaveAttribute('href','#/journal/'+last.id)
        await expect(apply).toHaveCount(0)
        expect(await raw()).toEqual(before)
        await page.screenshot({path:info.outputPath('exact-source.png'),fullPage:true})
      }
      expect(await raw()).toEqual(before)
    })
  }
}
