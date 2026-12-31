import {methodSteps} from '../src/beans/engine'
import type {Recipe} from '../src/types'
import { calibrationField, openSection } from './grinder-helpers'
import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { createBrewLogProvenance, updateBrewLogWithProvenance } from '../src/brewlog/provenance'

async function openManual(page: Page) {
  const field = page.getByRole('combobox', { name: 'Что изменить' })
  if (!(await field.isVisible())) await page.getByText('Настроить вручную', { exact: true }).click()
  return field
}

for (const width of [320, 390]) test('offline recipe, saved cup and next plan at ' + width, async ({ page, context }, info) => {
  test.setTimeout(60000)
  await page.setViewportSize({ width, height: 844 })
  await page.goto('/')
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([
      { id: 'lot', name: 'Эфиопия', roastDate: '2026-05-01', createdAt: 1 },
      { id: 'other', name: 'Кения', createdAt: 2 },
    ]))
  })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const bean = page.getByLabel('Зерно', { exact: true })
  const method = page.getByRole('combobox', { name: 'Метод', exact: true })
  const dose = page.getByLabel('Кофе, г', { exact: true })
  const offer = page.locator('.recipe-offer')
  const read = (key: string) => page.evaluate(k => JSON.parse(localStorage.getItem('brewmate.' + k + '.v1') ?? '[]'), key)
  if (await button('Понятно').isVisible()) await button('Понятно').click()
  await context.setOffline(true)
  await page.goto('/#/brew/new')
  expect((await page.reload())?.fromServiceWorker()).toBe(true)
  await bean.selectOption('lot')
  await expect(offer).toContainText('Стартовый рецепт')
  await dose.fill('19')
  await bean.selectOption('other')
  await method.selectOption('french')
  await expect(dose).toHaveValue('19')
  await button('Оставить V60').click()
  await expect(dose).toHaveValue('19')
  await bean.selectOption('lot')
  await method.selectOption('french')
  await page.evaluate(() => scrollTo(0, 0))
  await page.screenshot({ path: info.outputPath('after' + width + '.png') })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await button('Взять настройки').click()
  await expect(dose).toHaveValue('15')
  await expect(page.getByLabel('Вода, г', { exact: true })).toHaveValue('225')
  await expect(page.getByLabel('Температура, °C')).toHaveValue('95')
  await expect(page.getByLabel('Шаг 2: заметка')).toHaveValue(/настоять/)
  await page.getByLabel('Название', { exact: true }).fill('Утро')
  await button('Сохранить').click()
  await expect(page.getByText('Утро', { exact: true })).toBeVisible()
  await page.reload()
  await page.getByText('Утро', { exact: true }).click()
  await page.clock.install()
  const brew = async () => {
    await button('Старт').click()
    await page.clock.fastForward(331000)
    await page.getByRole('button', { name: /Записать в журнал/ }).click()
    await expect(page.getByText('Френч-пресс · Эфиопия', { exact: true })).toBeVisible()
  }
  await brew()
  const [cup] = await read('logs')
  expect(cup).toMatchObject({ beanId: 'lot', beanName: 'Эфиопия', beanRoastDate: '2026-05-01', method: 'french' })
  await button('Доработать').click()
  await openManual(page)
  await page.getByLabel('Новая доза кофе, г').fill('16')
  await button('Создать пробу с новой дозой').click()
  await expect(button('Старт')).toBeEnabled()
  const trialUrl = page.url()
  const recipes = await read('recipes')
  await page.goto('/#/journal/' + cup.id)
  await page.reload()
  await button('Продолжить пробу · 16 г').click()
  await expect(page).toHaveURL(trialUrl)
  expect(await read('recipes')).toEqual(recipes)
  await brew()
  await button('Повторить').click()
  await page.getByText('Сравнить с исходной чашкой', { exact: true }).click()
  await expect(page.getByRole('row', { name: /Доза по плану/ }).getByRole('cell')).toHaveText(['15 г', '16 г'])
  await button('Сохранить удачный план').click()
  await expect(button('Старт')).toBeEnabled()
  await page.reload()
  await expect(button('Старт')).toBeEnabled()
  const [winner] = await read('recipes')
  expect(winner).toMatchObject({ doseG: 16, beanId: 'lot', method: 'french', steps: cup.steps })
  await page.goto('/#/brew/new')
  await bean.selectOption('lot')
  await method.selectOption('french')
  await expect(offer).toContainText('Чашка · Проба · Утро · Повторить')
  await button('Взять настройки').click()
  await expect(dose).toHaveValue('16')
  expect((await read('logs'))[1]).toEqual(cup)
})

test('a stale tab cannot resume a trial cancelled on the source cup', async ({ page, context }) => {
  const log = { id: 'source', title: 'Утро', createdAt: 42, startedAt: 32, durationS: 10, method: 'v60',
    doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 10, pourTo: 250 }] }
  await page.goto('/')
  await page.evaluate(log => localStorage.setItem('brewmate.logs.v1', JSON.stringify([log])), log)
  await page.reload()
  await page.goto('/#/journal/source')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.getByRole('button', { name: 'Доработать', exact: true }).click()
  await openManual(page)
  await page.getByRole('combobox', { name: 'Что изменить' }).selectOption('doseG')
  await page.getByLabel('Новая доза кофе, г').fill('16')
  await page.getByRole('button', { name: 'Создать пробу с новой дозой' }).click()
  await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
  await page.goto('/#/journal/source')
  const resume = page.getByRole('button', { name: 'Продолжить пробу · 16 г' })
  await expect(resume).toBeVisible()
  const other = await context.newPage()
  await other.goto('/#/journal/source')
  const cancel = other.getByRole('button', { name: 'Не повторять', exact: true })
  await cancel.click()
  await expect(cancel).toHaveAttribute('aria-pressed', 'true')
  const snapshot = () => page.evaluate(() => Object.entries(localStorage).sort())
  const before = await snapshot()
  await resume.click()
  await expect(page.getByRole('alert')).toContainText('выбрано «Не повторять»')
  await expect(page).toHaveURL(/#\/journal\/source$/)
  await expect(resume).toHaveCount(0)
  expect(await snapshot()).toEqual(before)
})

test('generic drip starts a machine cycle instead of asking for manual pours', async ({page}) => {
  await page.goto('/#/brew/new')
  const notice = page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible()) await notice.click()
  await page.getByRole('combobox',{name:'Метод',exact:true}).selectOption('drip')
  await page.getByRole('button',{name:'Взять настройки',exact:true}).click()
  await page.getByLabel('Название',{exact:true}).fill('Капельная · проверка таймера')
  await page.getByRole('button',{name:'Сохранить',exact:true}).click()
  await page.getByText('Капельная · проверка таймера',{exact:true}).click()
  await page.clock.install()
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  const action = page.locator('.now')
  await page.clock.fastForward(31000)
  await expect(action).toContainText(/резервуар/i)
  await expect(action).not.toContainText(/долить до/i)
  await page.clock.fastForward(31000)
  await expect(action).toContainText(/цикл/i)
  await expect(action).not.toContainText(/долить до|в резервуар ·/i)
})

for (const appendStep of [false, true]) {
  test(`an edited Moccamaster tank target cannot move the tank cue into the automatic cycle (${appendStep ? 'four' : 'three'} steps)`, async ({ page }) => {
    await page.goto('/#/brew/new')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    if (await button('Понятно').isVisible()) await button('Понятно').click()
    await page.getByRole('combobox', { name: 'Метод', exact: true }).selectOption('moccamaster')
    await button('Взять настройки').click()
    await page.getByLabel('Шаг 2: вес, г', { exact: true }).fill('450')
    if (appendStep) {
      await button('+ Шаг').click()
      await page.getByLabel('Шаг 4: вес, г', { exact: true }).fill('501')
      await page.getByLabel('Шаг 4: заметка', { exact: true }).fill('Сними кувшин.')
    }
    await page.getByLabel('Название', { exact: true }).fill('Проверка Moccamaster')
    await button('Сохранить').click()
    await page.getByText('Проверка Moccamaster', { exact: true }).click()
    await page.clock.install()
    await button('Старт').click()
    const action = page.locator('.now')
    await page.clock.fastForward(31_000)
    await expect(action).toContainText('Только таймер')
    await expect(action).not.toContainText(/долить до|в резервуар ·/i)
    await page.clock.fastForward(31_000)
    await expect(action).toContainText(/автоматического цикла/i)
    await expect(action).not.toContainText(/долить до|в резервуар ·|51 г/i)
  })
}

test('V60 editor shows the saved lot and method after offline reopen', async ({page, context}) => {
  await page.setViewportSize({ width: 360, height: 800 })
  await page.goto('/')
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([{ id: 'lot', name: 'Эфиопия', createdAt: 1 }]))
  })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  await page.goto('/#/brew/new')
  await page.reload()
  const notice = page.getByRole('button', { name: 'Понятно' })
  if (await notice.isVisible()) await notice.click()
  await page.getByLabel('Зерно', { exact: true }).selectOption('lot')
  await page.getByRole('combobox', { name: 'Метод', exact: true }).selectOption('v60')
  await page.getByLabel('Название', { exact: true }).fill('Утро V60')
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await page.getByText('Утро V60', { exact: true }).waitFor()
  await page.reload()
  await page.getByText('Утро V60', { exact: true }).click()
  await page.getByRole('button', { name: /Изменить рецепт/ }).click()
  await expect(page.getByRole('heading', { name: /Параметры · V60/ })).toBeVisible()
  await expect(page.getByText('Зерно · Эфиопия', { exact: true })).toBeVisible()
})

test('bean card opens the repeatable V60 cup for this roast offline', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  const bean = { id: 'lot', name: 'Эфиопия', roastDate: '2026-05-01', createdAt: 1 }
  const startedAt = Date.UTC(2026, 4, 12, 12)
  const cup = {
    id: 'best/cup', beanId: bean.id, beanRoastDate: bean.roastDate, method: 'v60',
    title: 'Утро', doseG: 16, waterG: 260, tempC: 94, grind: { grinder: { id: 'comandante-c40', label: 'Профиль A', profileId: '01234567-1234-4321-8123-456789abcdef' }, setting: '23 клика' },
    steps: [{ duration: 90, pourTo: 260 }], createdAt: startedAt + 90000, startedAt, durationS: 90,
  }
  const winner = updateBrewLogWithProvenance(
    { ...cup, provenance: createBrewLogProvenance(cup, cup.createdAt) }, { rating: 4, taste: 'balanced' }, cup.createdAt + 1,
  )
  const history = [
    { ...winner, id: 'other', beanId: 'other', title: 'Другое зерно' },
    { ...winner, id: 'older', beanRoastDate: '2026-04-15', title: 'Другая партия' },
    { ...winner, id: 'reject', title: 'Отказ' },
    winner,
  ]
  await page.goto('/')
  await page.evaluate(async ({ bean, history }) => {
    await navigator.serviceWorker.ready
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: { id: 'comandante-c40', label: 'Профиль A', profileId: '01234567-1234-4321-8123-456789abcdef' } }))
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('brewmate.logs.v1', JSON.stringify(history))
    for (const cup of history) localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([cup.id, cup.createdAt]),
      cup.id === 'reject' ? 'Не повторять' : 'Повторить')
  }, { bean, history })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  await page.goto('/#/beans')
  await page.reload()
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  if (await button('Понятно').isVisible()) await button('Понятно').click()
  await page.getByText(bean.name, { exact: true }).click()
  const card = page.getByRole('region', { name: 'Удачная чашка V60' })
  await expect(card).toContainText('Утро · Повторить · 4/5')
  await expect(card).toContainText(await page.evaluate(ts =>
    new Date(ts).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' }), startedAt))
  await card.getByRole('link', { name: 'Открыть чашку и её план' }).click()
  await expect(page).toHaveURL(/journal\/best%2Fcup$/)
  await button('Сохранить удачный план').click()
  await expect(button('Старт')).toBeEnabled()
  await expect(page.locator('.timer-facts span')).toHaveText(['16 г кофе', '260 г воды', '94 °C'])
  await expect(page.locator('.timer-page')).toContainText('23 клика')
  await page.clock.install()
  await page.clock.fastForward(5000)
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await button('Старт').click()
  await page.clock.fastForward(91_000)
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await page.getByText('Сравнить с исходной чашкой').click()
  await expect(page.getByRole('row', { name: /Мой выбор/ }).getByRole('cell')).toHaveText(['Повторить', '—'])
  const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
  expect(logs.slice(1)).toEqual(history)
  expect(logs[0]).toMatchObject({ beanId: bean.id, beanRoastDate: bean.roastDate, grind: winner.grind, steps: winner.steps })

  // The profile can change in another tab after the form was opened.
  await button('Доработать').click()
  await openManual(page)
  const parameter = page.getByRole('combobox', { name: 'Что изменить' })
  await parameter.selectOption('grind')
  const setting = page.getByLabel('Новая настройка помола')
  const create = button('Создать пробу с новым помолом')
  await setting.fill('23 клика')
  await expect(create).toBeDisabled()
  await setting.fill('24 клика')
  await expect(create).toBeEnabled()
  const before = await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
  await page.evaluate(() => localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: { id: 'comandante-c40', label: 'Профиль B' } })))
  await create.click()
  await expect(page.getByRole('alert')).toContainText('Кофемолка изменилась')
  await expect(parameter.locator('option[value="grind"]')).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBe(before)
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual(logs)

  // A rejection overrides the recorded 4/5, including after offline reload.
  await page.goto('/#/journal/best%2Fcup')
  await button('Не повторять').click()
  await expect(button('Не повторять')).toHaveAttribute('aria-pressed', 'true')
  await page.goto('/#/beans/lot')
  await page.reload()
  await expect(page.getByRole('heading', { name: bean.name })).toBeVisible()
  await expect(card).toHaveCount(0)
})

test('V60 profile change on the same grinder model never copies calibrated clicks', async ({page}) => {
  await page.goto('/#/grinder')
  const notice = page.getByRole('button', { name: 'Понятно' })
  if (await notice.isVisible()) await notice.click()
  await page.getByPlaceholder(/Comandante, Timemore/).fill('Comandante C40')
  await page.getByRole('button', { name: 'Comandante C40', exact: true }).click()
  const profile = page.getByLabel('Имя профиля кофемолки')
  const setting = page.locator('.grinder-dial input')
  await profile.fill('Профиль A')
  const apply = page.getByRole('button', { name: 'Применить имя', exact: true })
  await page.getByRole('button', { name: 'Создать профиль', exact: true }).click()
  await openSection(page, 'rename')
  const identity = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.grinder.v1')!).grinder.profileId)
  const original = await identity()
  expect(original).toBeTruthy()
  await setting.fill('24 клика')
  await profile.fill('Профиль A ')
  await apply.click()
  expect(await identity()).toBe(original)
  await expect(setting).toHaveValue('24 клика')
  await profile.fill('Профиль B')
  page.once('dialog', dialog => dialog.dismiss())
  await apply.click()
  await expect(profile).toHaveValue('Профиль B')
  await page.getByRole('button', { name: 'Отменить правку имени', exact: true }).click()
  await expect(profile).toHaveValue('Профиль A')
  expect(await identity()).toBe(original)
  await expect(setting).toHaveValue('24 клика')
  page.once('dialog', dialog => dialog.accept())
  await profile.fill('Профиль B')
  await apply.click()
  await page.reload()
  await expect(profile).toHaveValue('Профиль B')
  expect(await identity()).not.toBe(original)
  await openSection(page, 'rename')
  await profile.fill('Профиль A')
  await apply.click()
  expect(await identity()).not.toBe(original)
  await expect(setting).toHaveValue('')
  await openSection(page, 'tools')
  await page.getByRole('button', { name: /Red Clix/ }).click()
  await expect(profile).toHaveValue('Comandante C40')
})

test('reusing a profile name cannot unlock clicks from the earlier grinder', async ({page,context}) => {
  test.setTimeout(60_000)
  const button = (name:string) => page.getByRole('button',{name,exact:true})
  const profile = page.getByLabel('Имя профиля кофемолки')
  const parameter = page.getByRole('combobox',{name:'Что изменить'})
  const resume = button('Продолжить пробу · помол · 25 кликов')
  await page.goto('/#/grinder')
  if (await button('Понятно').isVisible()) await button('Понятно').click()
  await page.getByPlaceholder(/Comandante, Timemore/).fill('Comandante C40')
  await button('Comandante C40').click()
  await profile.fill('Дом')
  await button('Создать профиль').click()
  const cup = await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    const {grinder} = JSON.parse(localStorage.getItem('brewmate.grinder.v1')!)
    const source = {id:'source',title:'Эфиопия',createdAt:42,startedAt:32,durationS:10,method:'v60',
      doseG:15,waterG:250,tempC:93,steps:[{duration:10,pourTo:250}],grind:{grinder,setting:'24 клика'}}
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([source]))
    return source
  })
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await context.setOffline(true)
  await page.reload()
  await page.goto('/#/journal/source')
  await button('Доработать').click()
  await openManual(page)
  await parameter.selectOption('grind')
  await page.getByLabel('Новая настройка помола').fill('25 кликов')
  await button('Создать пробу с новым помолом').click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const trialUrl = page.url()
  await page.clock.install()
  await button('Старт').click()
  await page.clock.fastForward(3000)
  await button('Пауза').click()
  await expect(button('Продолжить')).toBeVisible()
  const pausedTime = await page.getByRole('timer').innerText()
  expect(pausedTime).not.toBe('0:00')
  await page.goto('/#/journal/source')
  await expect(resume).toBeVisible()
  for (const name of ['Офис','Дом']) {
    await page.goto('/#/grinder')
    await openSection(page, 'rename')
    await profile.fill(name)
    await button('Применить имя').click()
    await page.reload()
    await expect(profile).toHaveValue(name)
    await page.goto('/#/journal/source')
    await openManual(page)
    await expect(parameter.locator('option')).toHaveText(['Выберите параметр', 'Дозу кофе','Температуру воды', 'Профиль воды'])
    await expect(resume).toHaveCount(0)
  }
  await page.goto('/#/')
  await button('Продолжить · Проба · Эфиопия').click()
  await button('Продолжить').click()
  await expect(page.getByRole('alert').filter({hasText:'Профиль пробы изменился'})).toBeVisible()
  await page.clock.fastForward(2000)
  await expect(page.getByRole('timer')).toHaveText(pausedTime)
  await button('📓 Закончить и записать в журнал').click()
  await page.getByText('Сравнить с исходной чашкой').click()
  await expect(page.getByText(/нет подтверждения, что профиль кофемолки один и тот же/)).toBeVisible()
  await expect(page.getByRole('list',{name:'Что изменилось в плане'})).toHaveCount(0)
  await page.goto('/#/recipes')
  await page.getByText('Проба · Эфиопия',{exact:true}).click()
  await button('Старт').click()
  await expect(page.getByRole('alert').filter({hasText:'Профиль пробы изменился'})).toBeVisible()
  await page.goto('/#/journal/source')
  await button('Повторить').click()
  await button('Сохранить удачный план').click()
  await expect(page.getByText(/Кофемолка не подтверждена/)).toBeVisible()
  await button('Старт').click()
  await expect(button('Пауза')).toBeVisible()
  const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
  expect(logs).toHaveLength(2)
  expect(logs[1]).toEqual(cup)
  expect(logs[0].grind.grinder.profileId).toBeUndefined()
  // Deleting the source row must not turn a stored grinder trial into a
  // regular recipe or allow a mismatched profile through a timer bookmark.
  await page.goto('/#/journal/source')
  page.once('dialog', dialog => dialog.accept())
  await button('Удалить запись').click()
  await expect(page).toHaveURL(/#\/journal$/)
  await page.goto(trialUrl)
  await page.reload()
  await button('Старт').click()
  await expect(page.getByRole('alert').filter({ hasText: 'Профиль пробы изменился' })).toBeVisible()
  await expect(page.getByRole('timer')).toHaveText('0:00')
})

for (const { width, setting } of [{ width: 320, setting: '24 клика' }, { width: 390, setting: '≈ 26 кл.' }, { width: 320, setting: '' }]) {
  test(`Switch without a bean explains a grinder setting at ${width}px: ${setting || 'unknown'}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 740 })
    await context.addInitScript(saved => {
      if (!localStorage.getItem('brewmate.grinder.v1')) localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
        grinder: { id: 'comandante-c40', label: 'Comandante C40' },
        calibration: saved ? { medium: saved } : {},
      }))
    }, setting)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await page.goto('/#/brew/new')
    await context.setOffline(true)
    if (await button('Понятно').isVisible()) await button('Понятно').click()
    await expect(page.getByLabel('Зерно', { exact: true })).toHaveValue('')
    await page.getByRole('combobox', { name: 'Метод', exact: true }).selectOption('hario-switch')
    const offer = page.locator('.recipe-offer')
    await expect(offer).toContainText('Comandante C40')
    await expect(offer).toContainText('средний')
    if (setting) await expect(offer).toContainText(setting)
    if (setting.startsWith('≈')) await expect(offer).toContainText('Ориентир из профиля')
    if (!setting) await expect(offer).toContainText('В профиле нет настройки для этой крупности')
    await button('Взять настройки').click()
    const exact = Boolean(setting && !setting.startsWith('≈'))
    await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue(exact ? setting : '')
    await page.getByLabel('Название', { exact: true }).fill('Switch без зерна')
    await button('Сохранить').click()
    const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(saved).toMatchObject({ method: 'hario-switch', grind: { size: 'medium', grinder: { id: 'comandante-c40' } } })
    expect(saved.beanId).toBeUndefined()
    expect(saved.grind.setting).toBe(exact ? setting : undefined)
    if (exact) {
      await page.getByText('Switch без зерна', { exact: true }).click()
      await expect(page.locator('.timer-summary')).toContainText(setting)
      await expect(page.getByRole('timer')).toHaveText('0:00')
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

for (const scenario of ['sour', 'other-grinder', 'balanced', 'profile-changed-before-apply', 'profile-changed-before-save', 'invalid-mass-then-stale'] as const) {
  test(`new recipe history respects evidence and grinder: ${scenario}`, async ({ page, context }) => {
    const bean = { id: 'history-lot', name: 'Тестовый лот', roastDate: '2026-05-01', createdAt: 1 }
    const home = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }
    const other = { ...home, label: 'Работа', profileId: '01234567-1234-4321-8123-456789abcdee' }
    const cup = { id: 'history-cup', title: 'Чашка из истории', beanId: bean.id, beanRoastDate: bean.roastDate,
      method: 'v60', doseG: 17, waterG: 270, tempC: 94, grind: { grinder: home, setting: '23 клика' },
      steps: [{ duration: 90, pourTo: 270 }], startedAt: 1000, createdAt: 91000, durationS: 90 }
    const rated = updateBrewLogWithProvenance({ ...cup, provenance: createBrewLogProvenance(cup, cup.createdAt) },
      { rating: 4, taste: scenario === 'sour' ? 'sour' : 'balanced' }, cup.createdAt + 1)
    await context.addInitScript(({ bean, rated, grinder }) => {
      if (localStorage.getItem('brewmate.beans.v1') !== null) return
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1', JSON.stringify([rated]))
      localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
    }, { bean, rated, grinder: scenario === 'other-grinder' ? other : home })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/#/brew/new')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    if (await button('Понятно').isVisible()) await button('Понятно').click()
    await page.getByLabel('Зерно', { exact: true }).selectOption(bean.id)
    const offer = page.locator('.recipe-offer')
    const offeredHistory = scenario !== 'sour' && scenario !== 'other-grinder'
    if (offeredHistory) {
      await expect(offer).toContainText('Чашка · Чашка из истории · 4/5')
      await expect(offer).toContainText('23 клика')
    } else {
      await expect(offer).toContainText('Стартовый рецепт BrewMate')
      await expect(offer).not.toContainText('23 клика')
    }
    const changeProfileElsewhere = async () => {
      const second = await context.newPage()
      await second.goto('/')
      await second.evaluate(grinder => localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} })), other)
      await second.close()
    }
    if (scenario === 'profile-changed-before-apply') await changeProfileElsewhere()
    await button('Взять настройки').click()
    const setting = page.getByLabel('Настройка', { exact: true })
    if (scenario === 'profile-changed-before-apply') {
      await expect(setting).toHaveValue('')
      await expect(offer.getByRole('alert')).toContainText('Профиль кофемолки изменился')
      return
    }
    await expect(setting).toHaveValue(offeredHistory ? '23 клика' : '')
    await page.getByLabel('Название', { exact: true }).fill('Новый план')
    if (scenario === 'invalid-mass-then-stale') {
      const dose = page.getByRole('textbox', { name: 'Кофе, г', exact: true })
      await dose.fill('')
      await button('Сохранить').press('Enter')
      await expect(dose).toBeFocused()
      await expect(dose).toHaveAttribute('aria-invalid', 'true')
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
      await changeProfileElsewhere()
      await dose.fill('17')
      await expect(dose).not.toHaveAttribute('aria-invalid', 'true')
    }
    if (scenario === 'profile-changed-before-save') await changeProfileElsewhere()
    await button('Сохранить').click()
    if (scenario === 'profile-changed-before-save' || scenario === 'invalid-mass-then-stale') {
      await expect(page.getByRole('alert')).toContainText('Профиль кофемолки изменился')
      await expect(page.getByLabel('Название', { exact: true })).toHaveValue('Новый план')
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
      return
    }
    await expect(page).toHaveURL(/#\/recipes$/)
    const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
    expect(saved.grind?.setting).toBe(scenario === 'balanced' ? '23 клика' : undefined)
    if (scenario === 'other-grinder') {
      // Selecting Repeat in the original journal is a deliberate action, not an automatic suggestion.
      await page.goto('/#/journal/history-cup')
      await button('Повторить').click()
      await button('Сохранить удачный план').click()
      await expect(page.locator('.timer-summary')).toContainText('23 клика')
      await expect(page.locator('.timer-summary')).toContainText('Кофемолка не подтверждена')
      await expect(button('Старт')).toBeEnabled()
    }
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual([rated])
  })
}


// Name edits are a local draft until an explicit, witnessed physical-profile change.
test.describe('grinder name draft', () => {
  const key = 'brewmate.grinder.v1'
  const original = {
    grinder: { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4123-8123-456789abcdef' },
    calibration: { fine: '18 кликов', medium: '≈ 25 кликов' },
    redClix: false,
  }
  const raw = JSON.stringify(original, null, 2)
  const plan = { id: 'old-plan', title: 'Старый план', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
    steps: [{ duration: 180, pourTo: 250 }], grind: { grinder: original.grinder, size: 'fine', setting: '18 кликов' }, createdAt: 1 }
  const history = { ...plan, id: 'old-cup', recipeId: plan.id, durationS: 180, startedAt: 2 }
  const recipeRaw = JSON.stringify([plan], null, 2)
  const historyRaw = JSON.stringify([history], null, 2)
  const input = (page: Page) => page.getByLabel('Имя профиля кофемолки')
  const apply = (page: Page) => page.getByRole('button', { name: 'Применить имя', exact: true })
  const cancel = (page: Page) => page.getByRole('button', { name: 'Отменить правку имени', exact: true })
  const stored = (page: Page) => page.evaluate(key => localStorage.getItem(key), key)
  const witness = (page: Page) => page.evaluate(() => ({ writes: Reflect.get(window, 'grinderWrites'), ids: Reflect.get(window, 'grinderIds') }))
  const oldData = (page: Page) => page.evaluate(() => [localStorage.getItem('brewmate.recipes.v1'), localStorage.getItem('brewmate.logs.v1')])
  async function setup(page: Page, width: number) {
    await page.setViewportSize({ width, height: 780 })
    await page.addInitScript(({ key, raw, recipeRaw, historyRaw }) => {
      if (!localStorage.getItem(key)) {
        localStorage.setItem(key, raw)
        localStorage.setItem('brewmate.recipes.v1', recipeRaw)
        localStorage.setItem('brewmate.logs.v1', historyRaw)
      }
    }, { key, raw, recipeRaw, historyRaw })
    await page.goto('/#/grinder')
    await expect(input(page)).toHaveValue('Дом')
    await openSection(page, 'rename')
    await page.evaluate(key => {
      const set = Storage.prototype.setItem
      const uuid = crypto.randomUUID.bind(crypto)
      Reflect.set(window, 'grinderWrites', 0)
      Reflect.set(window, 'grinderIds', 0)
      Storage.prototype.setItem = function(k, v) {
        if (k === key) {
          Reflect.set(window, 'grinderWrites', Reflect.get(window, 'grinderWrites') + 1)
          if (Reflect.get(window, 'failGrinderWrite')) throw new DOMException('synthetic failure', 'QuotaExceededError')
        }
        return set.call(this, k, v)
      }
      crypto.randomUUID = () => {
        Reflect.set(window, 'grinderIds', Reflect.get(window, 'grinderIds') + 1)
        return uuid()
      }
    }, key)
  }

  for (const width of [320, 390]) {
    test(`profile name is a draft until one explicit apply at ${width}px`, async ({ page }) => {
      await setup(page, width)
      let confirms = 0
      let accept = false
      page.on('dialog', async dialog => {
        confirms++
        expect(dialog.message()).toContain('настройки помола будут сброшены')
        if (accept) await dialog.accept()
        else await dialog.dismiss()
      })
      await input(page).press('End')
      await input(page).pressSequentially('XYZ')
      expect(confirms).toBe(0)
      expect(await stored(page)).toBe(raw)
      expect(await witness(page)).toEqual({ writes: 0, ids: 0 })
      await expect(input(page)).toHaveValue('ДомXYZ')
      await apply(page).press('Enter')
      expect(confirms).toBe(1)
      expect(await stored(page)).toBe(raw)
      expect(await witness(page)).toEqual({ writes: 0, ids: 0 })
      await expect(input(page)).toHaveValue('ДомXYZ')
      await cancel(page).click()
      await expect(input(page)).toHaveValue('Дом')
      expect(await stored(page)).toBe(raw)
      await input(page).fill('  Дом  ')
      await apply(page).click()
      await expect(input(page)).toHaveValue('Дом')
      expect(confirms).toBe(1)
      expect(await stored(page)).toBe(raw)
      expect(await witness(page)).toEqual({ writes: 0, ids: 0 })
      await input(page).fill('  Офис  ')
      accept = true
      await apply(page).click()
      await expect(input(page)).toHaveValue('Офис')
      expect(confirms).toBe(2)
      expect(await witness(page)).toEqual({ writes: 1, ids: 1 })
      const result = JSON.parse((await stored(page))!)
      expect(result).toMatchObject({ grinder: { id: original.grinder.id, label: 'Офис', profileId: expect.any(String) }, calibration: {}, redClix: false })
      expect(result.grinder.profileId).not.toBe(original.grinder.profileId)
      expect(await oldData(page)).toEqual([recipeRaw, historyRaw])
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.reload()
      await expect(input(page)).toHaveValue('Офис')
    })

    test(`name apply refuses changed storage and retains an unsaved name at ${width}px`, async ({ page, context }) => {
      await setup(page, width)
      let confirms = 0
      page.on('dialog', async d => { confirms++; await d.accept() })
      await input(page).fill('Офис')
      const other = await context.newPage()
      await other.goto('/#/grinder')
      const changed = JSON.stringify({ ...original, calibration: { fine: '21 клик' } }, null, 2)
      await other.evaluate(({ key, changed }) => localStorage.setItem(key, changed), { key, changed })
      await apply(page).click()
      await expect(page.getByRole('alert').filter({ hasText: /Профиль кофемолки изменился/ })).toBeVisible()
      expect(confirms).toBe(0)
      expect(await stored(page)).toBe(changed)
      expect(await witness(page)).toEqual({ writes: 0, ids: 0 })
      await expect(input(page)).toHaveValue('Офис')
      expect(await oldData(page)).toEqual([recipeRaw, historyRaw])
      await cancel(page).click()
      await expect(input(page)).toHaveValue('Дом')
      expect(await stored(page)).toBe(changed)
      await other.close()
    })

    test(`a calibration change during name editing invalidates the draft at ${width}px`, async ({ page }) => {
      await setup(page, width)
      let confirms = 0
      page.on('dialog', async d => { confirms++; await d.accept() })
      await input(page).fill('Офис')
      const setting = await calibrationField(page, 'fine')
      await setting.fill('21 клик')
      const changed = await stored(page)
      expect(JSON.parse(changed!).calibration.fine).toBe('21 клик')
      expect(await witness(page)).toEqual({ writes: 1, ids: 0 })
      await apply(page).click()
      await expect(page.getByRole('alert').filter({ hasText: /Профиль кофемолки изменился/ })).toBeVisible()
      expect(confirms).toBe(0)
      expect(await stored(page)).toBe(changed)
      expect(await witness(page)).toEqual({ writes: 1, ids: 0 })
      await expect(input(page)).toHaveValue('Офис')
      await cancel(page).click()
      await expect(input(page)).toHaveValue('Дом')
      await expect(setting).toHaveValue('21 клик')
      expect(await oldData(page)).toEqual([recipeRaw, historyRaw])
    })

    test(`confirmed calibration bytes with whitespace do not produce false stale at ${width}px`, async ({ page }) => {
      await setup(page, width)
      let confirms = 0
      page.on('dialog', async d => { confirms++; await d.accept() })
      const setting = await calibrationField(page, 'fine')
      await setting.fill(' 21 клика ')
      expect(JSON.parse((await stored(page))!).calibration.fine).toBe(' 21 клика ')
      await input(page).fill('Офис')
      await apply(page).click()
      await expect(input(page)).toHaveValue('Офис')
      await expect(apply(page)).toHaveCount(0)
      expect(confirms).toBe(1)
      expect(await witness(page)).toEqual({ writes: 2, ids: 1 })
      expect(JSON.parse((await stored(page))!).calibration).toEqual({})
      expect(await oldData(page)).toEqual([recipeRaw, historyRaw])
    })

    test(`refused write keeps name draft and calibration at ${width}px`, async ({ page }) => {
      await setup(page, width)
      let confirms = 0
      page.on('dialog', async d => { confirms++; await d.accept() })
      await page.evaluate(() => Reflect.set(window, 'failGrinderWrite', true))
      await input(page).fill('Офис')
      await apply(page).click()
      await expect(page.getByRole('alert').filter({ hasText: /Не удалось применить имя/ })).toBeVisible()
      await expect(input(page)).toHaveValue('Офис')
      expect(confirms).toBe(1)
      expect(await stored(page)).toBe(raw)
      expect(await oldData(page)).toEqual([recipeRaw, historyRaw])
      await page.evaluate(() => Reflect.set(window, 'failGrinderWrite', false))
      await apply(page).click()
      await expect(input(page)).toHaveValue('Офис')
      await expect(apply(page)).toHaveCount(0)
      expect(confirms).toBe(2)
      const result = JSON.parse((await stored(page))!)
      expect(result.grinder.label).toBe('Офис')
      expect(result.calibration).toEqual({})
      expect(await oldData(page)).toEqual([recipeRaw, historyRaw])
    })
  }
})

for (const width of [320, 390]) for (const colorScheme of ['light','dark'] as const) {
  test(`existing bean brewing first ${width}px ${colorScheme}`, async ({page}, info) => {
    await page.emulateMedia({colorScheme})
    const height = width === 320 ? 568 : 844
    await page.setViewportSize({width,height})
    const bean = {id:'first-plan', name:'Руанда Киву', origin:'Руанда', process:'washed', roastDate:'2026-12-01', roastLevel:'medium', variety:'Bourbon', createdAt:1}
    const grinder = {id:'timemore-c3-esp',label:'C3 ESP Pro',profileId:'01234567-1234-4321-8123-456789abcdef'}
    const water = {id:'fixture-water',name:'60/30',gh:60,alkalinity:30}
    const raw = () => page.evaluate(()=>({
      beans:localStorage.getItem('brewmate.beans.v1'),
      recipes:localStorage.getItem('brewmate.recipes.v1'),
      logs:localStorage.getItem('brewmate.logs.v1'),
      grinder:localStorage.getItem('brewmate.grinder.v1'),
      water:localStorage.getItem('brewmate.water-profiles.v1'),
    }))
    await page.addInitScript(({bean,grinder,water})=>{
      if(localStorage.getItem('brewmate.beans.v1'))return
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))
      localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([water]))
    },{bean,grinder,water})
    await page.goto('/#/beans/first-plan')
    // Production currently declares dark in index.html. Exercise the actual shipped token variants explicitly.
    await page.evaluate(theme=>{document.documentElement.dataset.theme=theme},colorScheme)
    expect(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--bmux-bg').trim().toLowerCase())).toBe(colorScheme==='light'?'#f7f6f2':'#141b17')
    const before=await raw()
    const expectedText=colorScheme==='light'?'rgb(32, 43, 37)':'rgb(237, 242, 234)'
    await expect(page.getByLabel('Своя доза, г')).toHaveCSS('color',expectedText)
    const b=(name:string)=>page.getByRole('button',{name,exact:true})
    const passport=page.getByText('Данные зерна · редактировать',{exact:true})
    const context=page.locator('details.bean-brew-context > summary')
    const geometry=async(stage:string)=>{
      await page.evaluate(()=>{(document.activeElement as HTMLElement)?.blur(); window.scrollTo(0,0)})
      await page.screenshot({path:info.outputPath(stage+'-viewport.png')})
      await page.screenshot({path:info.outputPath(stage+'-full.png'),fullPage:true})
      const layout=await page.evaluate(()=>{
        const button=Array.from(document.querySelectorAll('.beanEditor button')).find(el=>el.textContent?.trim()==='Создать рецепт')
        const method=document.querySelector('[aria-label="Метод заваривания"]')
        return {scrollWidth:document.documentElement.scrollWidth,documentHeight:document.documentElement.scrollHeight,methodTop:method?.getBoundingClientRect().top,ctaTop:button?.getBoundingClientRect().top,ctaBottom:button?.getBoundingClientRect().bottom,navTop:Array.from(document.querySelectorAll('nav')).find(el=>el.textContent?.includes('Сегодня'))?.getBoundingClientRect().top}
      })
      console.log('BREW FIRST',info.project.name,width,colorScheme,stage,JSON.stringify(layout))
      expect(layout.scrollWidth).toBeLessThanOrEqual(width)
      return layout
    }
    await expect(passport).toBeInViewport()
    await expect(page.getByLabel('Название',{exact:true})).toBeHidden()
    await expect(b('V60')).toBeInViewport()
    await geometry('initial')
    await b('V60').click()
    await b('18 г').click()
    await expect(page.getByRole('heading',{name:'V60 · 18 г кофе'})).toBeVisible()
    const layout=await geometry('selected')
    expect(layout.ctaTop).toBeLessThan(width===320 ? 900 : 729)
    if(width===390) expect(layout.ctaBottom).toBeLessThanOrEqual(layout.navTop!)
    await expect(page.getByLabel('Плановая вода',{exact:true})).toBeHidden()
    await expect(page.getByLabel('Настройка помола',{exact:true})).toBeHidden()
    expect(await raw()).toEqual(before)
    await passport.focus()
    await passport.press('Enter')
    await expect(passport).toBeFocused()
    await expect(page.getByLabel('Название',{exact:true})).toHaveValue(bean.name)
    await expect(page.getByLabel('Название',{exact:true})).toHaveCSS('color',expectedText)
    await expect(page.getByLabel('Разновидность',{exact:true})).toHaveValue(bean.variety)
    await page.getByLabel('Регион',{exact:true}).fill('Руанда, Киву')
    await expect.poll(async()=>JSON.parse((await raw()).beans!)[0].origin).toBe('Руанда, Киву')
    await passport.click()
    await expect(page.getByLabel('Название',{exact:true})).toBeHidden()
    await expect(b('18 г')).toHaveAttribute('aria-pressed','true')
    await context.click()
    await page.getByLabel('Плановая вода',{exact:true}).selectOption('profile:fixture-water')
    await page.getByLabel('Настройка помола',{exact:true}).fill('48 кликов')
    await context.click()
    await expect(context).toContainText('60/30')
    await expect(context).toContainText('C3')
    await expect(page.getByRole('region',{name:'Стартовый план'})).toContainText('48 кликов')
    await context.click()
    await expect(page.getByLabel('Плановая вода',{exact:true})).toHaveValue('profile:fixture-water')
    await expect(page.getByLabel('Настройка помола',{exact:true})).toHaveValue('48 кликов')
    await context.click()
    const edited=await raw()
    expect({...edited,beans:before.beans}).toEqual(before)
    await b('Создать рецепт').click()
    await expect(page.getByRole('heading',{name:'Новый рецепт'})).toBeVisible()
    await expect(page.getByLabel('Кофе, г',{exact:true})).toHaveValue('18')
    await expect(page.getByLabel('Плановая вода',{exact:true})).toHaveValue('profile:fixture-water')
    await expect(page.getByLabel('Настройка',{exact:true})).toHaveValue('48 кликов')
    expect(await raw()).toEqual(edited)
  })
}

for(const mode of ['standard','manual-prewet'] as const) for(const editDose of [false,true]) test(`Moccamaster independent water edit preserves dose and phase ${mode} · dose edit ${editDose}`,async({page},info)=>{
 const plan:Recipe={id:'machine-water',title:'Moccamaster QA',method:'moccamaster',doseG:55,waterG:919,tempC:94,createdAt:1,steps:methodSteps('moccamaster',55,919,{bloom:35,moccamasterMode:mode})}
 await page.setViewportSize({width:390,height:844});await page.addInitScript(plan=>{if(!localStorage.getItem('brewmate.recipes.v1'))localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))},plan)
 await page.goto('/#/brew/machine-water/edit');const water=page.getByRole('textbox',{name:'Вода, г',exact:true});const dose=page.getByRole('textbox',{name:'Кофе, г',exact:true});const save=page.getByRole('button',{name:'Сохранить',exact:true});const stored=()=>page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))
 const before=await stored();await page.getByRole('button',{name:/связаны/}).click();await water.fill(mode==='manual-prewet'?'100':'0');await save.click();await expect(page.getByText('Проверь объём воды и шаги Moccamaster.',{exact:false})).toBeVisible();expect(await stored()).toBe(before);if(editDose){await dose.fill('56');expect(await stored()).toBe(before);const lock=page.getByRole('button',{name:/независим/});await lock.click();await expect(lock).toHaveAttribute('aria-pressed','false');await expect(page.getByText('Сначала исправь объём воды Moccamaster.',{exact:true})).toBeVisible()}await water.fill('1000');await expect(water).toHaveValue('1000');await expect(dose).toHaveValue(editDose?'56':'55');expect(await stored()).toBe(before)
 await save.click();await expect(page).toHaveURL(/#\/recipes$/);const [row]=JSON.parse((await stored())!);console.log(JSON.stringify({mode,savedDose:row.doseG,savedWater:row.waterG,targets:row.steps.map((s:{pourTo:number})=>s.pourTo),original:plan.steps.map(s=>s.pourTo)}));await page.getByText(plan.title,{exact:true}).click();await page.screenshot({path:info.outputPath('timer.png'),fullPage:true});await expect(page.getByRole('timer')).toHaveText('0:00');
 expect(row.doseG).toBe(editDose?56:55);expect(row.waterG).toBe(1000);expect(row.steps).toEqual(methodSteps('moccamaster',55,1000,{bloom:35,moccamasterMode:mode}));expect(row.tempC).toBe(94)
})

for(const width of [320,390]) test('Moccamaster automatic heating on new recipe offer '+width,async({page})=>{
 await page.setViewportSize({width,height:844});await page.goto('/#/brew/new');const button=(name:string)=>page.getByRole('button',{name,exact:true});if(await button('Понятно').isVisible())await button('Понятно').click()
 const method=page.getByRole('combobox',{name:'Метод',exact:true});await method.selectOption('moccamaster');const offer=page.locator('.recipe-offer');await expect(offer).toContainText('автонагрев');await expect(offer).not.toContainText('°C');await expect(offer).toContainText('плановый ориентир температуры');await button('Взять настройки').click();await expect(page.getByLabel('Температура, °C',{exact:true})).toHaveValue('94');expect(await page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
 await method.selectOption('v60');await expect(offer).toContainText('°C');await expect(offer).not.toContainText('автонагрев')
})
