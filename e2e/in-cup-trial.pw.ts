import { expect, test, type Page } from '@playwright/test'
import { decisionKey, sourceKey } from '../src/brewlog/cupDecision'
import type { BrewLog, Recipe } from '../src/types'
const v60: BrewLog = {id:'in-cup-v60',title:'Исходная V60',method:'v60',doseG:20,waterG:300,tempC:93,
  steps:[{duration:30,pourTo:60},{duration:130,pourTo:300}],startedAt:1700000000000,createdAt:1700000000200,durationS:160}
const sw: BrewLog = {...v60,id:'in-cup-switch',title:'Исходная Switch',method:'hario-switch',doseG:23,waterG:383,
  steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}]}
const section = (page: Page) => page.getByRole('region',{name:'Быстрая оценка'})
const goals = (page: Page) => section(page).getByRole('group',{name:'Что хочется улучшить'})
async function openGoalChoice(page: Page) {
  if (!(await goals(page).isVisible())) {
    await section(page).locator('.guided-goal-choice > summary').click()
    await expect(goals(page)).toBeVisible()
  }
}
const now = (page:Page) => section(page).getByText('Проверить прямо сейчас · если чашка ещё есть',{exact:true})
const intensity = (page:Page) => section(page).getByRole('button',{name:'Вся чашка слишком интенсивная',exact:true})
const instructions = (page:Page) => section(page).getByText(/100 г готового напитка.*5 г той же воды/)
const raw = (page:Page,log:BrewLog) => page.evaluate(key=>({
  log:localStorage.getItem('brewmate.logs.v1'),
  recipes:localStorage.getItem('brewmate.recipes.v1'),
  measurements:localStorage.getItem('brewmate.extraction-records.v1'),
  decision:localStorage.getItem(key),
  links:Object.keys(localStorage).filter(key=>key.startsWith('brewmate.trial-source.')).sort(),
}),decisionKey(log))
async function open(page:Page,context:import('@playwright/test').BrowserContext,baseURL:string,log:BrewLog,width:number) {
 const forbidden:string[]=[]
 await context.route('**/*',route=>{const url=new URL(route.request().url());if(url.origin!==new URL(baseURL).origin||url.pathname.startsWith('/api/')){forbidden.push(url.href);return route.abort()}return route.continue()})
 await context.addInitScript(log=>{
   if(localStorage.getItem('brewmate.logs.v1'))return
   localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]))
   localStorage.setItem('brewmate.recipes.v1','[]')
   localStorage.setItem('brewmate.extraction-records.v1',JSON.stringify([{version:1,id:'preserve-tds-record',logId:log.id,cupAnchor:{createdAt:log.createdAt,startedAt:log.startedAt},measurement:{version:1,readings:[{source:'manual',instrument:'difluid-r2',tdsPercent:1.5,recordedAtMs:log.createdAt}],selectedReadingIndex:0}}]))
 },log)
 await page.setViewportSize({width,height:width===320?568:844})
 await page.goto('/#/journal/'+log.id)
 await expect(section(page)).toBeVisible()
 const notice=page.getByRole('button',{name:'Понятно',exact:true})
 if(await notice.isVisible()) await notice.click()
 await section(page).getByRole('button',{name:'Да',exact:true}).click()
 return forbidden
}
for (const width of [320,390]) for (const log of [v60,sw]) test(`in-cup explicit intensity ${log.method} ${width}`, async({page,context,baseURL},info)=>{
 const forbidden=await open(page,context,baseURL!,log,width)
 const before=await raw(page,log)
 await expect(now(page)).toHaveCount(0)
 await goals(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
 const next=section(page).getByRole('button',{name:'Попробовать этот вариант',exact:true})
 if(log.method==='v60') await expect(next).toBeVisible()
 else { await expect(next).toBeVisible();await expect(section(page)).toContainText('вода 383 г');await expect(section(page)).not.toContainText('402 г') }
 await expect(now(page)).toBeVisible()
 await expect(instructions(page)).toBeHidden()
 await now(page).press('Enter')
 await expect(instructions(page)).toBeVisible()
 await expect(instructions(page)).toContainText('похожей температуре')
 expect(await raw(page,log)).toEqual(before)
 expect(page.url()).toContain('/journal/'+log.id)
 await expect(page.getByRole('timer')).toHaveCount(0)
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
 await now(page).scrollIntoViewIfNeeded()
 await page.screenshot({path:info.outputPath('in-cup-open.png')})
 await now(page).click()
 await expect(instructions(page)).toBeHidden()
 expect(await raw(page,log)).toEqual(before)
 await openGoalChoice(page)
 await section(page).getByRole('button',{name:'Нет',exact:true}).click()
 await expect(now(page)).toHaveCount(0)
 expect(await raw(page,log)).toEqual(before)
 await section(page).getByRole('button',{name:'Да',exact:true}).click()
 await goals(page).getByRole('button',{name:'Меньше крепости',exact:true}).click()
 await expect(instructions(page)).toBeHidden()
 if(log.method==='v60'){
   await next.click()
   await expect(page).toHaveURL(/#\/brew\//)
   const [recipe]=await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
   expect(recipe).toMatchObject({method:'v60',doseG:19,waterG:300,tempC:93,steps:log.steps})
   expect(await page.evaluate(k=>localStorage.getItem(k),sourceKey(recipe.id))).toBe(JSON.stringify([log.id,log.createdAt]))
   const after=await raw(page,log)
   expect([after.log,after.measurements,after.decision]).toEqual([before.log,before.measurements,before.decision])
 }else expect(await raw(page,log)).toEqual(before)
 expect(forbidden).toEqual([])
})
for (const width of [320,390]) test(`in-cup clarification never infers intensity ${width}`,async({page,context,baseURL})=>{
 const forbidden=await open(page,context,baseURL!,v60,width)
 const before=await raw(page,v60)
 const choose=async(name:string)=>{await openGoalChoice(page);await goals(page).getByRole('button',{name,exact:true}).click()}
 await choose('Мягче кислотность')
 await expect(now(page)).toHaveCount(0)
 await expect(intensity(page)).toHaveCount(0)
 await section(page).getByRole('button',{name:'Мягкая',exact:true}).click()
 await expect(now(page)).toHaveCount(0)
 await expect(intensity(page)).toHaveCount(0)
 await choose('Мягче кислотность')
 await choose('Мягче кислотность')
 await section(page).getByRole('button',{name:'Резкая',exact:true}).click()
 await expect(intensity(page)).toBeVisible()
 await expect(now(page)).toHaveCount(0)
 await intensity(page).click()
 await now(page).click()
 await expect(instructions(page)).toBeVisible()
 await expect(instructions(page)).toContainText('кислотность')
 await intensity(page).click()
 await expect(now(page)).toHaveCount(0)
 expect(await raw(page,v60)).toEqual(before)
 for(const goal of ['Больше сладости','Меньше горечи']){
   await choose(goal)
   await expect(intensity(page)).toHaveAttribute('aria-pressed','false')
   await expect(now(page)).toHaveCount(0)
   await intensity(page).click()
   await now(page).click()
   await expect(instructions(page)).toBeVisible()
   expect(await raw(page,v60)).toEqual(before)
 }
 for(const goal of ['Меньше сухости','Плотнее тело']){
   await choose(goal)
   await expect(now(page)).toHaveCount(0)
   await expect(intensity(page)).toHaveCount(0)
 }
 expect(await raw(page,v60)).toEqual(before)
 expect(forbidden).toEqual([])
})

// A received recipe must complete the cup loop through the real UI, not just open its timer.
for (const width of [320,390]) for (const method of ['v60','hario-switch'] as const) test(`shared recipe to local cup and Enso · ${method} · ${width}px`, async ({page,browser,baseURL},info) => {
  const viewport = {width,height:width===320 ? 568 : 844}
  await page.setViewportSize(viewport)
  const author = {
    id:'author-only-id',title:`Образец ${method}`,method,doseG:15,waterG:250,tempC:93,createdAt:1,
    steps:method==='v60' ? [{duration:30,pourTo:45,note:'author-only note'},{duration:120,pourTo:250}] :
      [{duration:80,pourTo:250,valve:'closed',note:'author-only note'},{duration:50,pourTo:250,valve:'open'}],
    grind:{setting:'5.8',grinder:{id:'custom',label:'Чужая кофемолка'}},
  }
  await page.addInitScript(recipe => {
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
    Object.defineProperty(navigator,'share',{value:undefined})
    Object.defineProperty(navigator,'clipboard',{value:undefined})
  },author)
  await page.goto('/#/recipes')
  await page.getByRole('button',{name:'Поделиться',exact:true}).click()
  await page.getByText('Скопировать ссылку',{exact:true}).click()
  const url=await page.getByLabel('Ссылка на рецепт').inputValue()
  const recipient=await browser.newContext({baseURL,viewport})
  try {
    const other=await recipient.newPage()
    const button=(name:string)=>other.getByRole('button',{name,exact:true})
    const recipes=()=>other.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')??'[]') as Recipe[])
    const logs=()=>other.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')??'[]') as BrewLog[])
    const shot=async(name:string)=>{
      expect(await other.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await other.screenshot({path:info.outputPath(name+'.png')})
    }
    await other.goto(url)
    await expect(other.getByRole('heading',{name:author.title})).toBeVisible()
    expect(await recipes()).toEqual([])
    await button('Сохранить себе').click()
    await expect(other.getByRole('link',{name:'Зерно и кофемолка'})).toBeVisible()
    const [imported]=await recipes()
    expect(imported.id).not.toBe(author.id)
    expect(imported.grind).toBeUndefined()
    expect(JSON.stringify(imported)).not.toContain('author-only note')
    await shot('01-received')
    await other.getByRole('link',{name:'Зерно и кофемолка'}).click()
    await expect(other.getByRole('heading',{name:'Зерно и кофемолка'})).toBeVisible()
    if(await button('Понятно').isVisible()) await button('Понятно').click()
    await button('Добавить зерно').click()
    await other.getByLabel('Название зерна').fill('Моя Руанда')
    await button('Добавить и выбрать').click()
    await expect(other.getByLabel('Зерно',{exact:true})).toBeVisible()
    await button('Выбрать кофемолку').click()
    await other.getByLabel('Модель для рецепта').fill('Drogheria')
    await button('Eureka Drogheria MCD4').click()
    await other.getByLabel('Настройка',{exact:true}).fill('6.1')
    await shot('02-local-setup')
    await button('Сохранить и открыть').click()
    await expect(button('Старт')).toBeEnabled()
    const [local]=await recipes()
    expect(local).toMatchObject({id:imported.id,method,grind:{grinder:{id:'eureka-drogheria'},setting:'6.1'},planOrigin:{source:'Рецепт по ссылке'}})
    expect(local.beanId).toBeTruthy()
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toEqual([author])
    await other.evaluate(()=>navigator.serviceWorker.ready.then(()=>undefined))
    await expect.poll(()=>other.evaluate(()=>Boolean(navigator.serviceWorker.controller)),{timeout:15000}).toBe(true)
    await recipient.setOffline(true)
    await other.reload()
    await expect(button('Старт')).toBeEnabled()
    await other.clock.install()
    await button('Старт').click()
    await shot('03-offline-timer')
    if(method==='hario-switch') {
      const timer=other.getByRole('region',{name:'Таймер заваривания'})
      await expect(timer.getByText('Клапан: закрой вручную',{exact:true})).toBeVisible()
      await other.clock.fastForward(81000)
      await expect(timer.getByText('Клапан: открой вручную',{exact:true})).toBeVisible()
      await other.clock.fastForward(100000)
      // Switch measures the actual drain until the user's explicit finish.
      await expect(button('Завершить заваривание')).toBeEnabled()
      await button('Завершить заваривание').click()
    } else await other.clock.fastForward(181000)
    await other.getByRole('button',{name:/Записать в журнал/}).click()
    await expect(other).toHaveURL(/#\/journal\/[^/]+$/)
    const [cup]=await logs()
    expect(cup).toMatchObject({recipeId:local.id,beanId:local.beanId,method,grind:{setting:'6.1',grinder:{id:'eureka-drogheria'}}})
    await shot('04-saved-cup')
    await expect(section(other)).toBeVisible()
    const yes = section(other).getByRole('button',{name:'Да',exact:true})
    const no = section(other).getByRole('button',{name:'Нет',exact:true})
    await expect(yes).toBeEnabled()
    await expect(no).toBeEnabled()
    if (await other.evaluate(() => document.documentElement.dataset.recipeStudy === 'recipe32')) {
      const tastes = other.getByRole('group',{name:'Вкус',exact:true})
      await expect(tastes.getByRole('button',{pressed:true})).toHaveCount(0)
      // Neither optional answer visually preempts flavor on a fresh saved cup.
      const backgrounds = await Promise.all([yes,no].map(control => control.evaluate(el => getComputedStyle(el).backgroundColor)))
      expect(backgrounds[0]).toBe(backgrounds[1])
    }
    await yes.click()
    await openGoalChoice(other)
    await goals(other).getByRole('button',{name:'Меньше крепости',exact:true}).click()
    const next=section(other).getByRole('button',{name:'Попробовать этот вариант',exact:true})
    await expect(next).toBeVisible()
    if (await other.evaluate(() => document.documentElement.dataset.recipeStudy === 'recipe32')) {
      const card = section(other).locator('.guided-proposal')
      await expect(card.getByText('Enso предлагает',{exact:true})).toHaveCount(0)
      await expect(card.getByRole('heading',{name:'Уменьши дозу'})).toBeVisible()
      await expect(card.getByText(/Залив не увеличиваем|вместимость не подтверждена/i)).toHaveCount(0)
      await expect(card.locator('.study-trial-check')).toHaveText('Сравни вкус и крепость. Проба, не диагноз экстракции.')
      await expect(card.locator('.guided-locked-essential')).toContainText('вода')
      if (method === 'hario-switch') {
        await expect(card.locator('.guided-locked-essential')).toContainText('шаги и клапан')
        await expect(card.locator('.guided-locked-essential')).toContainText('помол (план, не факт)')
      }
    }
    await shot('05-enso')
    await next.click()
    await expect(other).toHaveURL(/#\/brew\//)
    const updated=await recipes()
    expect(updated).toHaveLength(2)
    expect(updated.find(r=>r.id===local.id)).toEqual(local)
    expect(await logs()).toEqual([cup])
    const trial=updated.find(r=>r.id!==local.id)!
    expect(trial).toMatchObject({method,beanId:local.beanId,waterG:local.waterG,steps:local.steps})
    expect(await other.evaluate(k=>localStorage.getItem(k),sourceKey(trial.id))).toBe(JSON.stringify([cup.id,cup.createdAt]))
    const startNext = button('Старт')
    await expect(startNext).toBeEnabled()
    if (method === 'hario-switch' && await other.evaluate(() => document.documentElement.dataset.recipeStudy === 'recipe32')) {
      const capacity = other.getByRole('note', {name:'Вместимость Switch'})
      await expect(capacity).toContainText('250 г воды')
      await expect(capacity).toContainText('14.3 г кофе')
      await expect(capacity.getByRole('button', {name:'Изменить дозу'})).toBeVisible()
      // Do not scroll or use force: the warning and Start must fit and be hittable together.
      const viewportFit = async () => {
        const [startBox, capacityBox, navigationBox] = await Promise.all([
          startNext.boundingBox(), capacity.boundingBox(), other.getByRole('navigation', {name:'Основная навигация'}).boundingBox(),
        ])
        if (!startBox || !capacityBox || !navigationBox) return false
        const hit = await startNext.evaluate(el => {
          const box = el.getBoundingClientRect()
          return el.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2))
        })
        return hit && startBox.height >= 44 && capacityBox.y >= 0 && capacityBox.y + capacityBox.height <= startBox.y + 1
          && startBox.y + startBox.height <= navigationBox.y - 4
      }
      await expect.poll(viewportFit).toBe(true)
    }
    await shot('06-next-trial')
    await startNext.click()
    await expect(button('Пауза')).toBeVisible()
    if (method === 'hario-switch' && await other.evaluate(() => document.documentElement.dataset.recipeStudy === 'recipe32')) {
      await expect(other.getByRole('progressbar', {name:'Время по плану'})).toBeVisible()
      await expect(other.getByRole('region',{name:'Таймер заваривания'}).locator('.now').getByText('Клапан: закрой вручную',{exact:true})).toBeVisible()
    }
    await shot('07-running-next-trial')
  } finally { await recipient.close() }
})

// A marked taste becomes the goal only on an explicit «Да», and Enso stays beside that advice.
for (const {width,wideFont} of [{width:320,wideFont:false},{width:390,wideFont:false},{width:320,wideFont:true}]) test(`weak Switch cup gets automatic advice ${width}${wideFont?' · wider system font':''}`,async({page,context,baseURL},info)=>{
 const forbidden=await open(page,context,baseURL!,sw,width)
 // A wider Linux fallback reproduced the CI overlap in both engines.
 // Do not change text sizes or scroll to the CTA before measuring.
 if (wideFont) await page.addStyleTag({content:'html, body, .cup-decision, .cup-decision * { font-family: "DejaVu Sans", sans-serif !important }'})
 await section(page).getByRole('button',{name:'Нет',exact:true}).click()
 await page.getByRole('button',{name:'Водянисто',exact:true}).click()
 await section(page).getByRole('button',{name:'Да',exact:true}).click()
 await expect(section(page)).toContainText('Цель: Плотнее тело')
 await expect(section(page).getByRole('group',{name:'Что было на самом деле'})).toHaveCount(0)
 await expect(section(page).getByText(/Сопоставимое время не подтверждено/)).toBeVisible()
 const next=section(page).getByRole('button',{name:'Попробовать этот вариант',exact:true})
 await expect(next).toBeInViewport({ratio:1})
 const bottom=async()=>{const box=(await next.boundingBox())!;return box.y+box.height}
 expect(await bottom()).toBeLessThanOrEqual((await page.getByRole('navigation').last().boundingBox())!.y)
 const proposal = section(page).locator('.guided-proposal')
 await expect(proposal).toContainText('383 → 364 г · 383 → 364 г')
 await expect(proposal).toContainText('Закрытый залив: 383 → 364 г')
 await expect(proposal).toContainText('время шагов и клапан')
 for (const action of [next, proposal.getByRole('button',{name:'Не сейчас',exact:true})]) {
   const box = (await action.boundingBox())!
   expect(box.height).toBeGreaterThanOrEqual(44)
   expect(box.y + box.height).toBeLessThanOrEqual((await page.getByRole('navigation').last().boundingBox())!.y)
   expect(await action.evaluate(el => {
     const box = el.getBoundingClientRect()
     return el.contains(document.elementFromPoint(box.x + box.width/2, box.y + box.height/2))
   })).toBe(true)
 }
 expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
 // Enso is drawn only in recipe-study builds.
 if(await page.evaluate(()=>document.documentElement.dataset.recipeStudy==='recipe32')){
   await page.waitForTimeout(7000)
   await expect(page.locator('.living-enso')).toBeInViewport()
 }
 await page.screenshot({path:info.outputPath('weak-advice.png')})
 // The deployed variant has a disclosure; the baseline build exposes the
 // same action directly. Exercise the real control in either build.
 const changeMark=section(page).getByRole('button',{name:'Доработать',exact:true})
 if(!(await changeMark.isVisible())) await section(page).locator('.guided-stored-decision > summary').click()
 await expect(changeMark).toBeVisible()
 await changeMark.click()
 await page.reload()
 await expect(goals(page)).toBeVisible()
 await expect(section(page).locator('.guided-goal-choice > summary')).toBeHidden()
 expect(forbidden).toEqual([])
})

// Study saved cup: the measurement task follows taste/Enso directly, keeps
// saved readings visible, and never invents EY from an unconfirmed plan dose.
for (const width of [320, 390]) test(`study saved cup measurement is a direct visible continuation ${width}`, async ({ page }, info) => {
  test.skip(process.env.VITE_BM_RECIPE_STUDY !== '1', 'Production Recipe32 measurement surface')
  const journal = 'brewmate.logs.v1', measurements = 'brewmate.extraction-records.v1'
  const cup = {
    ...v60, id: `study-measure-v60-${width}`, title: 'V60 измерение', steps: [{ duration: 45, pourTo: 45 }, { duration: 105, pourTo: 250 }],
  }
  await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
  await page.addInitScript(({ journal, measurements, cup }) => {
    if (localStorage.getItem('study-measure-seeded')) return
    localStorage.setItem(journal, JSON.stringify([cup]))
    localStorage.setItem(measurements, '[]')
    localStorage.setItem('study-measure-seeded', 'true')
  }, { journal, measurements, cup })
  // Headless Chromium exposes requestDevice without a real adapter; check the unsupported branch explicitly.
  await page.addInitScript(() => Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: undefined }))
  const errors: string[] = []
  page.on('pageerror', error => errors.push(String(error)))
  await page.goto('/#/journal/' + cup.id)
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const panel = page.getByRole('region', { name: 'Замер TDS и EY', exact: true })
  await expect(panel).toBeVisible()
  await expect(panel.getByText('Замеры TDS и EY не сохранены.', { exact: true })).toBeVisible()
  await expect(page.getByText('Измерения TDS и EY', { exact: true })).toHaveCount(0)
  await expect(page.getByText(/Замеры TDS напитка не сохранены/)).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Добавить замер',exact:true})).toHaveCount(1)
  await panel.scrollIntoViewIfNeeded()
  await expect(page.locator('[data-living-enso]')).toBeInViewport()
  await page.screenshot({path: info.outputPath('measurement-initial.png')})
  const add=panel.getByRole('button',{name:'Добавить замер',exact:true})
  const tds = panel.getByLabel('TDS напитка, %', { exact: true })
  await expect(tds).toBeHidden({timeout:1500})
  await expect(add).toBeVisible()
  await add.click()
  await expect(tds).toBeVisible()
  await expect(tds).toBeFocused()
  await page.screenshot({path: info.outputPath('measurement-form.png')})
  const submit = panel.getByRole('button', { name: 'Сохранить замер', exact: true })
  await tds.fill('0')
  await submit.click()
  await expect(panel.getByRole('alert')).toContainText('Проверьте TDS')
  await panel.getByRole('button',{name:'Свернуть',exact:true}).click()
  await expect(add).toBeFocused()
  await expect(panel.getByText('Черновик не сохранён.',{exact:true})).toBeVisible()
  await expect(tds).toBeHidden()
  await add.click()
  await expect(tds).toHaveValue('0')
  await expect(panel.getByRole('alert')).toContainText('Проверьте TDS')
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]').length, measurements)).toBe(0)
  await tds.fill('1,4')
  await page.evaluate(key => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function(k, v) {
      if (k !== key) return write.call(this, k, v)
      Storage.prototype.setItem = write
      throw new DOMException('Full', 'QuotaExceededError')
    }
  }, measurements)
  await submit.click()
  await expect(panel.getByRole('alert')).toHaveText('Не удалось подтвердить сохранение. Данные остались в форме.')
  await expect(tds).toHaveValue('1,4')
  await expect(tds).toBeVisible()
  await page.screenshot({path: info.outputPath('measurement-error.png')})
  await submit.click()
  await expect(panel.getByRole('list', { name: 'Сохранённые замеры' })).toContainText('Замер 1: TDS 1,4% (Другой рефрактометр, вручную); EY не рассчитано')
  await expect(panel.locator('.extraction-reading-value strong')).toHaveText('1,4%')
  await expect(tds).toBeHidden()
  await expect(add).toBeFocused()
  await expect(panel.getByRole('status')).toContainText('Замер сохранён')
  await expect(panel.getByText('Для EY нужны фактическая сухая доза и масса напитка без тары.',{exact:true})).toHaveCount(1)
  await expect(page.getByText(/TDS сохранён, рассчитанного EY/)).toHaveCount(0)
  await page.screenshot({path: info.outputPath('measurement-saved.png')})
  await page.reload()
  const reloaded = page.getByRole('region', { name: 'Замер TDS и EY', exact: true })
  await expect(reloaded.getByRole('list', { name: 'Сохранённые замеры' })).toContainText('Замер 1: TDS 1,4% (Другой рефрактометр, вручную); EY не рассчитано')
  const tds2 = reloaded.getByLabel('TDS напитка, %', { exact: true })
  const submit2 = reloaded.getByRole('button', { name: 'Сохранить замер', exact: true })
  const add2 = reloaded.getByRole('button',{name:'Добавить замер',exact:true})
  await expect(tds2).toBeHidden()
  await add2.click()
  await expect(tds2).toHaveValue('')
  await tds2.fill('1,6')
  await reloaded.getByText(/^Рассчитать EY/).click()
  const dose = reloaded.getByLabel('Фактическая доза, г (необязательно)', { exact: true })
  const mass = reloaded.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true })
  await expect(dose).toHaveValue('')
  await mass.fill('225')
  await page.evaluate(key => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function(k, v) {
      if (k !== key) return write.call(this, k, v)
      Storage.prototype.setItem = write
      write.call(this, k, v)
      // Also lose the new immediate readback so this remains an uncertain
      // write, rather than a now-confirmable successful observation.
      const read = Storage.prototype.getItem
      Storage.prototype.getItem = function(readKey) {
        if (readKey === key) { Storage.prototype.getItem = read; throw new DOMException('Readback unavailable', 'SecurityError') }
        return read.call(this, readKey)
      }
      throw new DOMException('Acknowledgement lost', 'QuotaExceededError')
    }
  }, measurements)
  await submit2.click()
  await expect(reloaded.getByRole('alert')).toHaveText('Не удалось подтвердить сохранение. Данные остались в форме.')
  await expect(tds2).toHaveValue('1,6')
  await expect(mass).toHaveValue('225')
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]').length, measurements)).toBe(2)
  await submit2.click()
  await expect(reloaded.getByRole('list', { name: 'Сохранённые замеры' }).locator('li').filter({ hasText: 'Замер 2:' })).toContainText('EY не рассчитано')
  await expect(reloaded.getByText('Для EY нужна фактическая сухая доза.',{exact:true})).toBeVisible()
  await expect(tds2).toBeHidden()
  await add2.click()
  await expect(tds2).toHaveValue('')
  await tds2.fill('1,7')
  await dose.fill('14')
  await mass.fill('200')
  await submit2.click()
  await expect(reloaded.getByRole('list', { name: 'Сохранённые замеры' }).locator('li').filter({ hasText: 'Замер 3:' })).toContainText('расчётный EY 24,29%')
  await expect(reloaded.getByRole('listitem').filter({hasText:'Замер 3:'})).not.toContainText('Для EY')
  await page.screenshot({path: info.outputPath('measurement-ey.png')})
  const rows = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), measurements)
  expect(rows).toHaveLength(3)
  expect(rows[1].measurement.actualDryDose).toBeUndefined()
  expect(rows[1].measurement.beverageMass.grams).toBe(225)
  expect(rows[2].measurement.actualDryDose.grams).toBe(14)
  expect(rows[2].measurement.beverageMass.grams).toBe(200)
  await add2.click()
  await reloaded.getByText('DiFluid R2 по Bluetooth', { exact: true }).click()
  await expect(reloaded.getByText('Здесь Bluetooth недоступен. Введите TDS вручную. На iPhone для подключения можно открыть BrewMate в Bluefy.', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  expect(errors).toEqual([])
  await page.screenshot({ path: info.outputPath(`study-measure-${width}.png`), fullPage: true })
})

{
const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const plan = { id: 'mocca-tds-plan', title: 'Moccamaster · TDS', method: 'moccamaster', doseG: 55, waterG: 950, tempC: 93,
  grind: { size: 'medium_coarse', grinder, setting: '24 клика' }, steps: [{ duration: 360, pourTo: 950 }], createdAt: 1 }

const panelOf = (page: Page) => page.getByRole('region', { name: 'Быстрая оценка' })
const offer = (page: Page) => panelOf(page).getByText('Проверить прямо сейчас · если чашка ещё есть', { exact: true })
const snapshot = (page: Page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)])))

async function measure(page: Page, tds: string, instrument?: 'difluid-r2'|'other-refractometer') {
  if(instrument)await page.getByRole('combobox',{name:'Рефрактометр',exact:true}).selectOption(instrument)
  await page.getByLabel('TDS напитка, %').fill(tds)
  const masses = page.locator('details.extraction-masses')
  if (!(await masses.getAttribute('open') !== null)) await masses.locator('summary').click()
  await page.locator('input[name=dryDose]').fill('55')
  await page.locator('input[name=beverageMass]').fill('900')
  await page.locator('form button[type=submit]').click()
}
const records = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.extraction-records.v1') ?? '[]').length)

async function brew(page: Page, readings: string[], width=390, instruments?: ('difluid-r2'|'other-refractometer')[]) {
  await page.setViewportSize({ width, height: width===320?568:844 })
  await page.addInitScript(({ plan, grinder }) => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
  }, { plan, grinder })
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(plan.title, { exact: true }).click()
  await page.clock.install()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.fastForward(360_000)
  await expect(page.getByRole('timer')).toHaveText('6:00')
  const finish = page.getByRole('button', { name: 'Завершить заваривание', exact: true })
  if (await finish.isVisible()) await finish.click()
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  if (readings.length) {
    const disclosure=page.getByText('Измерения TDS и EY', { exact: true });if(await disclosure.isVisible())await disclosure.click()
    for (const [i, tds] of readings.entries()) {
      const add=page.getByRole('button',{name:'Добавить замер',exact:true});if(await add.isVisible())await add.click()
      await measure(page, tds, instruments?.[i])
      await expect.poll(() => records(page)).toBe(i + 1)
    }
    if (readings[0] === '1,73') await expect(page.locator('body')).toContainText('28,31')
  }
  await panelOf(page).getByRole('button', { name: 'Да', exact: true }).click()
}
async function pick(page: Page, goal: string) {
  const button = panelOf(page).getByRole('button', { name: goal, exact: true })
  if (!(await button.isVisible())) await panelOf(page).locator('.guided-goal-choice > summary').click()
  await button.click()
}

test('Moccamaster dryness · baseline: dryness stays dryness, grind trial, dose and water untouched', async ({ page }) => {
  await brew(page, ['1,73'])
  await pick(page, 'Меньше сухости')
  await expect(panelOf(page)).toContainText('Цель: Меньше сухости')
  await expect(panelOf(page)).toContainText('Попробуй помол чуть крупнее')
  await expect(panelOf(page)).toContainText('доза 55 г · вода 950 г')
})

test('Moccamaster dryness · baseline: the in-cup surface exists for «Меньше крепости»', async ({ page }) => {
  await brew(page, ['1,73'])
  await pick(page, 'Меньше крепости')
  await expect(offer(page)).toBeVisible()
})

for (const [name, readings] of [['TDS 1,73', ['1,73']], ['no measurement', []], ['conflicting readings', ['1,73', '1,20']]] as const) {
  test('Moccamaster dryness · contract: voluntary dilution for dryness · ' + name, async ({ page }) => {
    await brew(page, [...readings])
    await pick(page, 'Меньше сухости')
    await expect(panelOf(page)).toContainText('Попробуй помол чуть крупнее')
    const before = await snapshot(page)
    await expect(offer(page)).toBeVisible()
    const dilution=panelOf(page).getByText(/100 г готового напитка.*15 г той же воды/);await expect(dilution).toBeHidden()
    await offer(page).click();await expect(dilution).toBeVisible()
    await expect(panelOf(page)).toContainText(/готового напитка[^]*той же воды/)
    await expect(panelOf(page)).toContainText('похожей температуре')
    await expect(dilution).toContainText('сухость и крепость')
    await expect(panelOf(page)).toContainText('Уже состоявшаяся экстракция не меняется')
    const prediction=panelOf(page).getByText(/Записанный TDS.*после разбавления примерно/)
    if(readings.length===1){await expect(prediction).toContainText('1,73%');await expect(prediction).toContainText('1,50%');await expect(prediction).toContainText('не замер')}
    else{await expect(prediction).toHaveCount(0);await expect(panelOf(page)).toContainText('TDS разбавленной порции не рассчитываю')}
    const why=panelOf(page).getByText('Почему так?',{exact:true});await why.click();await expect(panelOf(page).getByRole('link',{name:/Batali/})).toBeVisible()
    expect(await snapshot(page)).toEqual(before)
    const likedSummary=panelOf(page).locator('details.taste-liked > summary');if(!await likedSummary.isVisible())await panelOf(page).locator('.guided-goal-choice > summary').click();if(!await panelOf(page).getByRole('button',{name:'Крепость',exact:true}).isVisible())await likedSummary.click();await panelOf(page).getByRole('button',{name:'Крепость',exact:true}).click();await expect(offer(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
  })
}

for(const width of [320,390]) test(`Moccamaster metrology · conflicting mixed instruments · ${width}px`,async({page},info)=>{
  test.setTimeout(30000)
  await brew(page,['1,40','1,55','1,32'],width,['difluid-r2','difluid-r2','other-refractometer'])
  const before=await snapshot(page)
  const stored=JSON.parse(before['brewmate.extraction-records.v1']!)
  expect(stored.map((r:{measurement:{readings:{instrument:string;tdsPercent:number}[]}})=>r.measurement.readings[0])).toEqual([
    expect.objectContaining({instrument:'difluid-r2',tdsPercent:1.4}),
    expect.objectContaining({instrument:'difluid-r2',tdsPercent:1.55}),
    expect.objectContaining({instrument:'other-refractometer',tdsPercent:1.32}),
  ])
  const list=page.getByRole('list',{name:'Сохранённые замеры'})
  await expect(list).toContainText('1,4%')
  await expect(list).toContainText('1,55%')
  await expect(list).toContainText('1,32%')
  await expect(list).toContainText('DiFluid R2, вручную')
  await expect(list).toContainText('Другой рефрактометр, вручную')
  await pick(page,'Меньше сухости')
  await expect(offer(page)).toBeVisible()
  await offer(page).click()
  await expect(panelOf(page)).toContainText('Несколько замеров: не выбираю автоматически.')
  await expect(panelOf(page).getByText(/Записанный TDS.*после разбавления примерно/)).toHaveCount(0)
  await expect(panelOf(page)).toContainText('Это проба концентрации, не диагноз сухости.')
  expect(await snapshot(page)).toEqual(before)
  const hint=page.getByText('Перепроверить замер DiFluid R2',{exact:true})
  await expect(hint).toBeVisible()
  await expect(hint.locator('..')).not.toHaveAttribute('open','')
  await hint.focus()
  await page.keyboard.press('Enter')
  const help=hint.locator('..')
  await expect(help).toHaveAttribute('open','')
  await expect(help).toContainText('чистую воду комнатной температуры')
  await expect(help).toContainText('не менее 3 секунд')
  await expect(help.getByRole('link',{name:'Руководство DiFluid R2'})).toHaveAttribute('href','https://digitizefluid.com/blogs/difluid-resources/r2-extract-user-manual')
  await help.scrollIntoViewIfNeeded()
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth)).toBe(0)
  await help.screenshot({path:info.outputPath('measurement-help.png')})
  expect(await snapshot(page)).toEqual(before)
  await page.reload()
  expect(await snapshot(page)).toEqual(before)
})

test('Moccamaster dryness · control: liked strength, no dilution offer', async ({ page }) => {
  await brew(page, ['1,73'])
  await panelOf(page).locator('details.taste-liked > summary').click()
  await panelOf(page).getByRole('button', { name: 'Крепость', exact: true }).click()
  await pick(page, 'Меньше сухости')
  await expect(panelOf(page)).toContainText('Цель: Меньше сухости')
  await expect(offer(page)).toHaveCount(0)
})


}
