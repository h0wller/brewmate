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
  const setting = page.getByPlaceholder('напр. 22 клика').first()
  await profile.fill('Профиль A')
  const identity = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.grinder.v1')!).grinder.profileId)
  const original = await identity()
  expect(original).toBeTruthy()
  await setting.fill('24 клика')
  await profile.fill('Профиль A ')
  expect(await identity()).toBe(original)
  await expect(setting).toHaveValue('24 клика')
  await profile.fill('Профиль A')
  page.once('dialog', dialog => dialog.dismiss())
  await profile.fill('Профиль B')
  await expect(profile).toHaveValue('Профиль A')
  expect(await identity()).toBe(original)
  await expect(setting).toHaveValue('24 клика')
  page.once('dialog', dialog => dialog.accept())
  await profile.fill('Профиль B')
  await page.reload()
  await expect(profile).toHaveValue('Профиль B')
  expect(await identity()).not.toBe(original)
  await profile.fill('Профиль A')
  expect(await identity()).not.toBe(original)
  await expect(setting).toHaveValue('')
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
    await profile.fill(name)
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
