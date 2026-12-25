import { chromium, expect, test, webkit, type Locator, type Page, type TestInfo } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const button = (page:Page,name:string) => page.getByRole('button',{name,exact:true})
const recipes = (page:Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]') as Recipe[])
const cups = (page:Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]') as BrewLog[])

async function frame(page:Page,info:TestInfo,name:string,anchor:Locator) {
  await anchor.evaluate(element => element.scrollIntoView({block:'start'}))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width)
  await page.screenshot({path:info.outputPath(name+'.png')})
}

async function checkTimer(page:Page,dose:number,water:number,temp:number) {
  await expect(button(page,'Старт')).toBeEnabled()
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await expect(page.getByRole('combobox',{name:/Вода для этой чашки/})).toHaveValue('')
  const plan = page.getByRole('region',{name:'План рецепта'})
  await expect(plan).toContainText(dose+' г кофе')
  await expect(plan).toContainText(water+' г воды')
  await expect(plan).toContainText(temp+' °C')
  await expect(plan.getByRole('listitem')).toContainText([/2:00.*закрой вручную/,/открой вручную/])
}

async function brew(page:Page) {
  await button(page,'Старт').click()
  const step = page.locator('.steps [aria-current="step"]')
  await expect(step).toContainText('Клапан: закрой вручную')
  await page.clock.fastForward(121_000)
  await expect(step).toContainText('Клапан: открой вручную')
  await page.clock.fastForward(61_000)
  await button(page, 'Завершить заваривание').click()
  await page.getByRole('button',{name:/Записать в журнал/}).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  await expect(page.getByText('Вода чашки · не указана',{exact:true})).toBeVisible()
}

async function openManual(page: Page) {
  const field = page.getByRole('combobox', { name: 'Что изменить' })
  if (!(await field.isVisible())) await page.getByText('Настроить вручную', { exact: true }).click()
  return field
}

async function firstCup(page: Page, info?: TestInfo) {
  await page.goto('/#/brew/new')
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  if (await button(page,'Понятно').isVisible()) await button(page,'Понятно').click()
  await page.getByRole('combobox',{name:'Метод',exact:true}).selectOption('hario-switch')
  await button(page,'Взять настройки').click()
  await page.getByLabel('Название',{exact:true}).fill('Утренний Switch')
  await page.getByLabel('Кофе, г',{exact:true}).fill('15')
  await expect(page.getByLabel('Вода, г',{exact:true})).toHaveValue('250')
  await page.getByLabel('Температура, °C',{exact:true}).fill('92')
  await button(page,'Сохранить').click()
  await page.getByText('Утренний Switch',{exact:true}).click()
  await checkTimer(page,15,250,92)
  await expect(page.getByRole('note',{name:'Вместимость Switch'})).toContainText('250 г воды')
  const [original] = await recipes(page)
  expect(original).not.toHaveProperty('beanId')
  await page.clock.install()
  await brew(page)
  const [first] = await cups(page)
  expect(first).toMatchObject({method:'hario-switch',doseG:15,waterG:250,tempC:92,grind:{size:'medium'},
    steps:[{duration:120,pourTo:250,valve:'closed'},{duration:60,pourTo:250,valve:'open'}]})
  expect(first.beanId).toBeUndefined()
  expect(first.waterSnapshot).toBeUndefined()
  expect(first.durationS).toBeGreaterThan(180)
  const tasting = page.getByRole('region', { name: 'Как получилась чашка?' })
  await expect(tasting).toBeVisible()
  expect(await tasting.evaluate(el => !!(el.compareDocumentPosition(
    document.querySelector('.cup-decision')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true)
  await expect(page.getByRole('region', { name: 'Быстрая оценка' })).toHaveCount(1)
  await expect(page.getByRole('region', { name: 'Экстракция', exact: true })).toBeHidden()
  if (info) await frame(page,info,'01-first',page.getByRole('heading',{name:original.title,exact:true}))
  await button(page,'Доработать').click()
  const field = await openManual(page)
  await expect(field).toHaveValue('')
  await expect(field).toHaveCount(1)
  return {first,original,field}
}

async function makeTrial(page:Page,info?:TestInfo) {
  const {first,original,field} = await firstCup(page,info)
  await field.selectOption('waterG')
  await page.getByLabel('Новая масса воды, г').fill('265')
  await expect(page.locator('#trial-help')).toContainText('Вода 250 → 265 г')
  await field.selectOption('grind')
  const setting = page.getByLabel('Новая настройка помола')
  await expect(setting).toHaveValue('')
  await setting.fill('3.2')
  await expect(page.locator('#trial-help')).toContainText('Новая настройка · 3.2')
  await field.selectOption('doseG')
  await page.getByLabel('Новая доза кофе, г').fill('23')
  const preview = page.locator('#trial-help')
  for (const detail of ['Вода 250 → 383 г','помол средний','92 °C','открытие клапана в 2:00','вместимость']) {
    await expect(preview).toContainText(detail)
  }
  if (info) await frame(page,info,'02-dose',page.getByRole('region',{name:'Быстрая оценка'}))
  await button(page,'Создать пробу с новой дозой').click()
  await checkTimer(page,23,383,92)
  const notice = page.getByRole('note',{name:'Вместимость Switch'})
  await expect(notice).toContainText('383 г воды')
  await expect(notice).toContainText('23 г кофе')
  await expect(notice).toContainText('Проверьте')
  const [trial,unchanged] = await recipes(page)
  expect(unchanged).toEqual(original)
  expect(trial).toMatchObject({method:first.method,doseG:23,waterG:383,tempC:92,grind:first.grind,
    steps:first.steps.map(step => ({...step,pourTo:383}))})
  expect(await cups(page)).toEqual([first])
  return {first,original,trial}
}

for (const width of [320,390]) {
  const viewport = {width,height:width === 320 ? 640 : 844}
  test(`Switch two cups without a bean, compare and cold offline repeat at ${width}px`,async ({browserName,baseURL,request},info) => {
    test.setTimeout(60_000)
    expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
    const engine = browserName === 'webkit' ? webkit : chromium
    const launch = (offline:boolean) => engine.launchPersistentContext(info.outputPath('profile'),{
      baseURL,viewport,offline,isMobile:true,hasTouch:true,
    })
    let context = await launch(false)
    try {
      let page = await context.newPage()
      const {first,original,trial} = await makeTrial(page,info)
      await frame(page,info,'03-plan',page.getByRole('region',{name:'План рецепта'}))
      await brew(page)
      const [second] = await cups(page)
      expect(second).toMatchObject({recipeId:trial.id,doseG:23,waterG:383,tempC:92,grind:first.grind,steps:trial.steps})
      expect(second.waterSnapshot).toBeUndefined()
      await page.getByText('Сравнить с исходной чашкой',{exact:true}).click()
      const comparison = page.locator('.cup-decision details.journal-comparison')
      await expect(comparison).toContainText('Масштаб порции')
      await expect(comparison).toContainText('Фактическая вода не указана')
      await expect(comparison.getByRole('row',{name:/Доза по плану/}).getByRole('cell')).toHaveText(['15 г','23 г'])
      await expect(comparison.getByRole('row',{name:/Вода по плану/}).getByRole('cell')).toHaveText(['250 г','383 г'])
      await expect(comparison.getByRole('row',{name:/Помол по плану/}).getByRole('cell')).toHaveText(['средний','средний'])
      await button(page,'Повторить').click()
      await expect(comparison.getByRole('row',{name:/Мой выбор/}).getByRole('cell')).toHaveText(['Доработать','Повторить'])
      await frame(page,info,'04-compare',comparison)
      await button(page,'Сохранить удачный план').click()
      await checkTimer(page,23,383,92)
      expect(page.url()).toContain(trial.id)
      await context.close()

      context = await launch(true)
      page = await context.newPage()
      await page.goto('/#/')
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await button(page,'Рецепты').click()
      await page.getByText(trial.title,{exact:true}).click()
      await checkTimer(page,23,383,92)
      await frame(page,info,'05-offline',page.locator('.timer-page h1'))
      await page.goto('/#/journal/'+second.id)
      await button(page,'Сохранить удачный план').click()
      await checkTimer(page,23,383,92)
      expect(page.url()).toContain(trial.id)
      const saved = await recipes(page)
      expect(saved).toHaveLength(2)
      expect(saved).toContainEqual(original)
      expect(await cups(page)).toEqual([second,first])

      // Do not change the plan under a paused timer or silently create a fresh copy.
      await button(page,'Старт').click()
      await button(page,'Пауза').click()
      await page.getByRole('button',{name:/Изменить рецепт/}).click()
      await page.getByLabel('Температура, °C',{exact:true}).fill('94')
      await button(page,'Сохранить').click()
      await expect(page.getByText(/У рецепта есть незавершённое заваривание/)).toBeVisible()
      const editor = page.url()
      const journalTarget = '/#/journal/'+second.id
      const storedBytes = () => page.evaluate(recipeId => [
        'brewmate.recipes.v1', 'brewmate.logs.v1', 'brewmate.active-brew.v1:'+encodeURIComponent(recipeId), 'brewmate.extraction-records.v1',
      ].map(key => localStorage.getItem(key)), trial.id)
      const beforeExit = await storedBytes()
      expect(beforeExit[2]).not.toBeNull() // The failed save has a live paused brewing draft to protect.
      const exitRecipe = async (discard: boolean) => {
        const opened = page.waitForEvent('dialog')
        const navigation = page.goto(journalTarget)
        const dialog = await opened
        expect(dialog.type()).toBe('confirm')
        expect(dialog.message()).toBe('Есть несохранённые изменения рецепта. Выйти без сохранения?')
        if (discard) await dialog.accept()
        else await dialog.dismiss()
        await navigation
      }
      await exitRecipe(false)
      await expect(page).toHaveURL(editor)
      await expect(page.getByLabel('Температура, °C',{exact:true})).toHaveValue('94')
      expect(await storedBytes()).toEqual(beforeExit)
      await exitRecipe(true)
      await expect(page).toHaveURL(new RegExp('#/journal/'+second.id+'$'))
      expect(await storedBytes()).toEqual(beforeExit)
      await button(page,'Сохранить удачный план').click()
      await expect(page.getByRole('status').filter({hasText:'Сначала завершите начатое заваривание'})).toBeVisible()
      expect(await recipes(page)).toEqual(saved)
      expect(await cups(page)).toEqual([second,first])
    } finally { await context.close() }
  })

  test(`Switch detects an extra temperature edit before start at ${width}px`,async ({page,request}) => {
    expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
    await page.setViewportSize(viewport)
    const {first,trial} = await makeTrial(page)
    await page.getByRole('button',{name:/Изменить рецепт/}).click()
    await page.getByLabel('Температура, °C',{exact:true}).fill('94')
    await button(page,'Сохранить').click()
    await page.getByText(trial.title,{exact:true}).click()
    await checkTimer(page,23,383,94)
    await expect(page.locator('.brew-console')).toContainText('Изменения в плане нельзя свести к одной пробе')
    await brew(page)
    await page.getByText('Сравнить с исходной чашкой',{exact:true}).click()
    const comparison = page.locator('.cup-decision details.journal-comparison')
    await expect(comparison).toContainText('Изменения в плане нельзя свести к одной пробе')
    await expect(comparison.getByRole('row',{name:/Температура по плану/}).getByRole('cell')).toHaveText(['92 °C','94 °C'])
    expect((await cups(page))[1]).toEqual(first)
  })
}

test('Switch saves a typed setting without assigning a grinder or changing the recipe ratio',async ({page,request}) => {
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  await page.setViewportSize({width:320,height:640})
  const {first,field} = await firstCup(page)
  await field.selectOption('grind')
  await page.getByLabel('Новая настройка помола').fill('3.2')
  await button(page,'Создать пробу с новым помолом').click()
  await checkTimer(page,15,250,92)
  await expect(page.locator('.brew-console')).toContainText('не указана → 3.2')
  await brew(page)
  const [next,original] = await cups(page)
  expect(next.grind).toEqual({size:'medium',setting:'3.2'})
  expect(next.steps).toEqual(first.steps)
  expect(original).toEqual(first)
})

test('Switch capacity check returns to the same trial dose without copying the recipe',async ({page,request}) => {
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  await page.setViewportSize({width:320,height:640})
  const {first,trial,original} = await makeTrial(page)
  await button(page,'Изменить дозу').click()
  const dose = page.getByLabel('Кофе, г',{exact:true})
  await expect(dose).toHaveValue('23')
  await dose.fill('18')
  await expect(page.getByLabel('Вода, г',{exact:true})).toHaveValue('300')
  await button(page,'Сохранить').click()
  await page.getByText(trial.title,{exact:true}).click()
  await checkTimer(page,18,300,92)
  await expect(page.getByRole('note',{name:'Вместимость Switch'})).toContainText('300 г воды')
  expect(await recipes(page)).toEqual([expect.objectContaining({id:trial.id,doseG:18,waterG:300,
    steps:trial.steps.map(step => ({...step,pourTo:300}))}),original])
  expect(await cups(page)).toEqual([first])
})

test('Mukera Soaking and saved grinder reach a Switch trial and repeat offline', async ({page,context}) => {
  await page.setViewportSize({width:320,height:740})
  await context.addInitScript(() => {
    if (!localStorage.getItem('brewmate.grinder.v1')) localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
      grinder:{id:'comandante-c40',label:'Comandante C40'},calibration:{medium:'24 клика'},
    }))
  })
  await page.goto('/#/')
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  if (await button(page,'Понятно').isVisible()) await button(page,'Понятно').click()
  const name = 'Эфиопия Мукера Соакинг'
  await button(page,'Ввести вручную').click()
  await page.getByLabel('Название зерна').fill(name)
  await expect(page.getByLabel('Разновидность',{exact:true})).toBeHidden()
  await button(page,'Подтвердить зерно').click()
  await expect(page.getByRole('heading',{name,exact:true})).toBeVisible()
  await page.goto('/#/brew/new')
  await page.getByLabel('Зерно',{exact:true}).selectOption({label:name})
  await page.getByRole('combobox',{name:'Метод',exact:true}).selectOption('hario-switch')
  await expect(page.locator('.recipe-offer')).toContainText('24 клика')
  await expect(page.getByRole('link',{name:'Открыть карточку лота'}))
    .toHaveAttribute('href','https://shop.tastycoffee.ru/coffee/ethiopia-mukera-soaking')
  await button(page,'Взять настройки').click()
  const recipeTitle = 'Мукера · полный путь Switch'
  await page.getByLabel('Название',{exact:true}).fill(recipeTitle)
  await button(page,'Сохранить').click()
  const [original] = await recipes(page)
  expect(original.planOrigin).toMatchObject({kind:'base',source:'Базовый рецепт Hario Switch'})
  expect(original.grind).toMatchObject({setting:'24 клика',size:'medium'})
  await page.getByText(recipeTitle,{exact:true}).click()
  await checkTimer(page,12,200,93)
  await expect(page.locator('.timer-summary')).toContainText('24 клика')
  await page.clock.install()
  await brew(page)
  const [first] = await cups(page)
  expect(first).toMatchObject({method:'hario-switch',beanId:original.beanId,grind:original.grind})
  await button(page,'Доработать').click()
  const field = await openManual(page)
  await field.selectOption('doseG')
  await page.getByLabel('Новая доза кофе, г').fill('13')
  await button(page,'Создать пробу с новой дозой').click()
  await checkTimer(page,13,217,93)
  await expect(page.locator('.timer-summary')).toContainText('24 клика')
  const [trial,unchanged] = await recipes(page)
  expect(unchanged).toEqual(original)
  await brew(page)
  const [second] = await cups(page)
  await page.getByText('Сравнить с исходной чашкой',{exact:true}).click()
  await expect(page.locator('.cup-decision details.journal-comparison')).toContainText('Фактическая вода не указана')
  await button(page,'Повторить').click()
  await button(page,'Сохранить удачный план').click()
  await checkTimer(page,13,217,93)
  await context.setOffline(true)
  await page.reload()
  expect(await page.evaluate(() => navigator.onLine)).toBe(false)
  await checkTimer(page,13,217,93)
  expect(page.url()).toContain(trial.id)
  expect(await cups(page)).toEqual([second,first])
  expect(await recipes(page)).toHaveLength(2)
})
