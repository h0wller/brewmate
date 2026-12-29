import { expect, test, chromium, webkit, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { WATER_KEY } from '../src/water/profiles'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const record = (page: Page, name: string) => page.locator('.library-record-primary').filter({ hasText: name })
const backup = (page: Page) => page.getByRole('region', { name: 'Резервная копия' })
const noOverflow = async (page: Page) => expect(await page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth)).toBe(true)

for (const width of [320, 390]) for (const theme of ['light', 'dark'] as const) {
  test(`water profiles ${width}px ${theme}`, async ({ browserName, baseURL, request }, info) => {
    test.setTimeout(60_000)
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    const engine = browserName === 'webkit' ? webkit : chromium
    const launch = (dir: string, offline = false) => engine.launchPersistentContext(info.outputPath(dir), {
      baseURL, offline, isMobile: true, hasTouch: true, viewport: { width, height: 740 }, colorScheme: theme,
    })
    async function visit(page: Page, route: string) {
      await page.goto('/#/' + route)
      await page.locator('html[data-bmux]').evaluate((root, mode) => root.setAttribute('data-theme', mode), theme)
      expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bmux-bg').trim().toLowerCase()))
        .toBe(theme === 'light' ? '#f7f6f2' : '#141b17')
      const prompt = button(page, 'Понятно')
      if (await prompt.isVisible()) await prompt.click()
    }
    const original = await launch('original')
    try {
      const page = await original.newPage()
      await visit(page, 'lab')
      await page.evaluate(async () => { await navigator.serviceWorker.ready })
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
      await original.setOffline(true)
      await button(page, 'Вода').click()
      const guide = page.getByText('Как выбрать воду', { exact: true })
      const intro = page.getByText(/Для профиля хватит названия/)
      await expect(intro).toBeHidden()
      await guide.click()
      await expect(intro).toBeVisible()
      await expect(page.getByText(/по одному TDS нельзя определить/)).toBeVisible()
      await noOverflow(page)
      await guide.click()
      await expect(intro).toBeHidden()
      await button(page, 'Добавить воду').click()
      await button(page, 'Бутилированная без газа').click()
      await button(page, 'Сохранить').click()
      await expect(record(page, 'Бутилированная без газа')).toContainText('Без измерений')
      await button(page, 'Добавить воду').click()
      await button(page, 'Из фильтра').click()
      await page.getByText('Состав', { exact: true }).click()
      await page.getByLabel(/Общая жёсткость/).fill('0')
      await page.getByRole('textbox', { name: 'Щёлочность, мг/л в пересчёте на CaCO₃', exact: true }).fill('12,5')
      await page.getByLabel(/Источник данных/).fill('Тест дома')
      await noOverflow(page)
      await button(page, 'Сохранить').click()
      await expect(record(page, 'Из фильтра')).toContainText('GH 0 мг/л')
      await noOverflow(page)
    } finally { await original.close() }

    const reopened = await launch('original', true)
    const path = info.outputPath('backup.json')
    try {
      const page = await reopened.newPage()
      await visit(page, 'lab/water')
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await expect(record(page, 'Бутилированная без газа')).toContainText('Без измерений')
      await record(page, 'Из фильтра').click()
      await expect(page.getByLabel(/Общая жёсткость/)).toHaveValue('0')
      await expect(page.getByRole('textbox', { name: 'Щёлочность, мг/л в пересчёте на CaCO₃', exact: true })).toHaveValue('12.5')
      await expect(page.getByLabel(/TDS/)).toHaveValue('')
      await page.getByLabel('Название воды').fill('После фильтра')
      await page.getByLabel(/TDS/).fill('98')
      await button(page, 'Сохранить').click()
      await expect(record(page, 'После фильтра')).toContainText('TDS 98 мг/л')
      await button(page, '← Лаборатория').click()
      await button(page, 'Настройки').click()
      const downloading = page.waitForEvent('download')
      await backup(page).getByRole('button', { name: /Скачать копию/ }).click()
      await (await downloading).saveAs(path)
      const json = JSON.parse(await readFile(path, 'utf8'))
      expect(json.waterProfiles).toEqual([
        { id: expect.any(String), name: 'После фильтра', gh: 0, alkalinity: 12.5, tds: 98, source: 'Тест дома' },
        { id: expect.any(String), name: 'Бутилированная без газа' },
      ])
    } finally { await reopened.close() }

    const clean = await launch('clean')
    try {
      const page = await clean.newPage()
      await visit(page, 'settings')
      expect(await page.evaluate(key => localStorage.getItem(key), WATER_KEY)).toBeNull()
      const upload = backup(page).locator('input[type=file]')
      await upload.setInputFiles(path)
      await expect(backup(page).getByRole('status')).toContainText('Добавлено профилей воды: 2')
      await upload.setInputFiles(path)
      await expect(backup(page).getByRole('status')).toContainText('Добавлено профилей воды: 0')
      await visit(page, 'lab/water')
      await expect(page.locator('.library-record')).toHaveCount(2)
      await record(page, 'После фильтра').click()
      await expect(page.getByLabel(/Источник данных/)).toHaveValue('Тест дома')
      await expect(page.getByLabel(/Общая жёсткость/)).toHaveValue('0')
      await expect(page.getByLabel(/TDS/)).toHaveValue('98')
      page.once('dialog', dialog => dialog.accept())
      await button(page, 'Удалить профиль').click()
      await expect(record(page, 'После фильтра')).toHaveCount(0)
      await page.reload()
      await expect(page.locator('.library-record')).toHaveCount(1)
      await expect(record(page, 'Бутилированная без газа')).toContainText('Без измерений')
      await noOverflow(page)
    } finally { await clean.close() }
  })
}

test('older backups keep water, mixed backups keep existing records and reject malformed amounts before writing', async ({ page }) => {
  await page.goto('/#/lab/water')
  await button(page, 'Добавить воду').click()
  await button(page, 'Своя смесь').click()
  await button(page, 'Сохранить').click()
  const original = await page.evaluate(key => localStorage.getItem(key), WATER_KEY)
  await page.goto('/#/settings')
  const upload = (obj: unknown) => backup(page).locator('input[type=file]').setInputFiles({
    name: 'data.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(obj)),
  })
  const status = backup(page).getByRole('status')
  const old = { app: 'brewmate', version: 1, beans: [{ id: 'legacy', name: 'Кения', createdAt: 123 }] }
  await upload(old)
  await expect(status).toContainText('Импорт завершён')
  expect(await page.evaluate(key => localStorage.getItem(key), WATER_KEY)).toBe(original)
  const before = await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))
  expect(before).toContain('Кения')
  const next = { id: 'new', name: 'Новый профиль', alkalinity: 0 }
  const mixed = { ...old, beans: [{ id: 'new-bean', name: 'Перу', createdAt: 456 }] }
  await upload({ ...mixed, waterProfiles: [{ ...next, gh: -1 }] })
  await expect(status).toContainText('Проверь данные профилей воды')
  expect(await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))).toBe(before)
  await upload({ ...mixed, waterProfiles: [next] })
  await expect(status).toContainText('Добавлено профилей воды: 1')
  const downloading = page.waitForEvent('download')
  await backup(page).getByRole('button', { name: /Скачать копию/ }).click()
  const file = JSON.parse(await readFile(await (await downloading).path(), 'utf8'))
  expect(file.waterProfiles).toEqual([...JSON.parse(original!), next])
  expect(file.beans).toEqual(expect.arrayContaining([...old.beans, ...mixed.beans]))
})

test('invalid input and storage errors retain the form, clearing a value removes only that measurement', async ({ page }) => {
  await page.goto('/#/lab/water')
  await button(page, 'Добавить воду').click()
  await page.getByLabel('Название воды').fill('Дом')
  await page.getByText('Состав', { exact: true }).click()
  const tds = page.getByLabel(/TDS/)
  await tds.fill('-3')
  await button(page, 'Сохранить').click()
  await expect(page.getByRole('alert')).toContainText('TDS')
  await tds.fill('0')
  await page.evaluate(key => {
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, v) {
      if (k === key) {
        Storage.prototype.setItem = write
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
      return write.call(this, k, v)
    }
  }, WATER_KEY)
  await button(page, 'Сохранить').click()
  await expect(page.getByRole('alert')).toContainText('Не удалось сохранить')
  await expect(tds).toHaveValue('0')
  await button(page, 'Сохранить').click()
  await record(page, 'Дом').click()
  await expect(page.getByLabel(/Общая жёсткость/)).toHaveValue('')
  await expect(page.getByRole('textbox', { name: 'Щёлочность, мг/л в пересчёте на CaCO₃', exact: true })).toHaveValue('')
  await tds.clear()
  await button(page, 'Сохранить').click()
  await expect(record(page, 'Дом')).toContainText('Без измерений')
  await page.reload()
  await expect(record(page, 'Дом')).toContainText('Без измерений')
})

test('mixed import shows restored beans immediately when only water fails and retries without duplicates', async ({ page }) => {
  const localBean = { id: 'existing', name: 'Эфиопия', createdAt: 100 }
  const localWater = { id: 'filter', name: 'Из фильтра', gh: 0 }
  const bean = { id: 'imported', name: 'Кения', createdAt: 200 }
  const water = { id: 'bottle', name: 'Без газа', tds: 87 }
  await page.addInitScript(({ key, localBean, localWater }) => {
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([localBean]))
    localStorage.setItem(key, JSON.stringify([localWater]))
    const write = Storage.prototype.setItem
    Storage.prototype.setItem = function (k, v) {
      if (this === localStorage && k === key) {
        Storage.prototype.setItem = write
        throw new DOMException('Storage full', 'QuotaExceededError')
      }
      return write.call(this, k, v)
    }
  }, { key: WATER_KEY, localBean, localWater })
  await page.goto('/#/settings')
  const upload = () => backup(page).locator('input[type=file]').setInputFiles({
    name: 'mixed.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, beans: [bean], waterProfiles: [water] })),
  })
  const status = backup(page).getByRole('status')
  const stored = (key: string) => page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? '[]'), key)
  await upload()
  await expect(status).not.toBeEmpty()
  expect(await stored(WATER_KEY)).toEqual([localWater])
  const beans = await stored('brewmate.beans.v1')
  expect(beans).toHaveLength(2)
  expect(beans).toEqual(expect.arrayContaining([localBean, bean]))
  await expect.soft(status).toContainText('Не удалось восстановить только профили воды')
  await button(page, 'Лаборатория').click()
  await button(page, 'Зерно').click()
  await expect(record(page, bean.name)).toBeVisible()
  await expect(record(page, localBean.name)).toBeVisible()

  await button(page, 'Лаборатория').click()
  await button(page, 'Настройки').click()
  await upload()
  await expect(status).toContainText('Добавлено профилей воды: 1')
  expect(await stored('brewmate.beans.v1')).toEqual(beans)
  expect(await stored(WATER_KEY)).toEqual([localWater, water])
  await button(page, 'Лаборатория').click()
  await button(page, 'Вода').click()
  await expect(record(page, water.name)).toHaveCount(1)
  await expect(record(page, localWater.name)).toContainText('GH 0 мг/л')
})

for (const width of [320, 390]) {
  test(`concentrate mixer keeps unknown base composition separate at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 740 })
    await page.goto('/#/lab/water')
    await context.setOffline(true)
    const heading = page.getByText('Рассчитать воду из концентратов', { exact: true })
    await heading.click()
    const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
    await expect(mixer).toBeVisible()
    await mixer.getByLabel('Магний: доза концентрата, мл').fill('40')
    await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
    await expect(page.getByRole('alert')).toContainText('Магний: нужна концентрация')
    await mixer.getByLabel('Магний: GH концентрата, мг/л CaCO₃').fill('1000')
    await mixer.getByLabel('Кальций: GH концентрата, мг/л CaCO₃').fill('1000')
    await mixer.getByLabel('Кальций: доза концентрата, мл').fill('20')
    await mixer.getByLabel('Буфер: щёлочность концентрата, мг/л CaCO₃').fill('1000')
    await mixer.getByLabel('Буфер: доза концентрата, мл').fill('25')
    await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
    await expect(page.getByText('Добавят концентраты: GH 60 мг/л CaCO₃ · щёлочность 25 мг/л CaCO₃.', { exact: true })).toBeVisible()
    await expect(page.getByText('Расчётный итог: GH неизвестно · щёлочность неизвестно.', { exact: true })).toBeVisible()
    await mixer.getByLabel('GH основы, мг/л CaCO₃').fill('0')
    await mixer.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
    await expect(page.getByText(/Расчётный итог:/)).toHaveCount(0)
    await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
    await expect(page.getByText('Расчётный итог: GH 60 мг/л CaCO₃ · щёлочность 25 мг/л CaCO₃.', { exact: true })).toBeVisible()
    await expect(page.getByText(/Основы: 915 мл/)).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), WATER_KEY)).toBeNull()
    await noOverflow(page)
  })
}

test('stock calculator fills only the matching bottle without saving at 320px', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/lab/water')
  await context.setOffline(true)
  await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
  const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
  const calcium = mixer.getByLabel('Кальций: GH концентрата, мг/л CaCO₃')
  const magnesium = mixer.getByLabel('Магний: GH концентрата, мг/л CaCO₃')
  await calcium.fill('888')
  await page.getByText('Не знаю концентрацию: рассчитать по соли').click()
  const stock = page.getByRole('form', { name: 'Не знаю концентрацию: рассчитать по соли' })
  await stock.getByLabel('Точная форма соли').selectOption('MgSO4-7H2O')
  await stock.getByLabel('Масса соли, г').fill('0')
  await stock.getByLabel('Объём готового концентрата, мл').fill('1000')
  await stock.getByRole('button', { name: 'Рассчитать и подставить' }).click()
  await expect(stock.getByRole('alert')).toHaveText('Масса соли должна быть больше нуля.')
  await expect(magnesium).toHaveValue('')
  await stock.getByLabel('Масса соли, г').fill('2,463')
  await stock.getByRole('button', { name: 'Рассчитать и подставить' }).click()
  await expect(stock.getByRole('status')).toContainText('Магний: расчётная концентрация GH')
  await expect(magnesium).toHaveValue(/^1000\.\d+$/)
  await expect(calcium).toHaveValue('888')
  await mixer.getByLabel('Магний: доза концентрата, мл').fill('40')
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(page.getByText('Добавят концентраты: GH 40,01 мг/л CaCO₃ · щёлочность 0 мг/л CaCO₃.', { exact: true })).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), WATER_KEY)).toBeNull()
  await noOverflow(page)
})

test('calculated mix becomes one offline water profile only after saving', async ({ page, context, browser, baseURL, request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/lab/water')
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  const prompt = button(page, 'Понятно')
  if (await prompt.isVisible()) await prompt.click()
  await context.setOffline(true)
  await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
  const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
  const transfer = button(page, 'Сохранить как профиль')
  const saved = () => page.evaluate(key => localStorage.getItem(key), WATER_KEY)
  await mixer.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
  await mixer.getByLabel('Буфер: щёлочность концентрата, мг/л CaCO₃').fill('9.87654312')
  await mixer.getByLabel('Буфер: доза концентрата, мл').fill('125')
  await button(page, 'Рассчитать смесь').click()
  await expect(page.getByText(/Расчётный итог: GH неизвестно · щёлочность 1,23/)).toBeVisible()
  await transfer.click()
  await expect(page.getByRole('heading', { name: 'Профиль из расчёта' })).toBeFocused()
  await expect(page.getByLabel(/Общая жёсткость/)).toHaveValue('')
  await expect(page.getByLabel(/Щёлочность, мг/)).toHaveValue('1.23456789')
  await button(page, 'Отмена').click()
  expect(await saved()).toBeNull()
  await expect(transfer).toBeVisible()

  await mixer.getByLabel('GH основы, мг/л CaCO₃').fill('0')
  await expect(transfer).toHaveCount(0)
  await button(page, 'Рассчитать смесь').click()
  await transfer.click()
  await expect(page.getByLabel(/Общая жёсткость/)).toHaveValue('0')
  await expect(page.getByLabel(/^TDS/)).toHaveValue('')
  await page.getByLabel('Название воды').fill('Тестовая смесь')
  await noOverflow(page)
  expect(await saved()).toBeNull()
  await button(page, 'Сохранить').click()
  const expected = {
    id: expect.any(String), name: 'Тестовая смесь', gh: 0, alkalinity: 1.23456789,
    source: 'Расчёт из концентратов (не измерение)',
    // The saved mix keeps its making instructions beside the result.
    mix: {
      finalMl: 1000,
      base: { gh: 0, alkalinity: 0 },
      parts: [{ name: 'Буфер', axis: 'alkalinity', concentration: 9.87654312, ml: 125 }],
    },
  }
  expect(JSON.parse((await saved())!)).toEqual([expected])

  await page.reload()
  await expect(record(page, 'Тестовая смесь')).toBeVisible()
  await page.goto('/#/brew/new')
  const rawRecipes = () => page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))
  const beforePlan = await rawRecipes()
  const beforeWater = await saved()
  const planned = page.getByRole('combobox', { name: 'Плановая вода', exact: true })
  const option = planned.getByRole('option', { name: 'Тестовая смесь' })
  await expect(option).toHaveCount(1)
  await planned.selectOption({ label: 'Тестовая смесь' })
  await expect(page.getByText(/GH 0 мг\/л CaCO₃/)).toContainText('1.23456789')

  // Selecting the profile changes only a draft recipe. Confirm discarding
  // that recipe before opening Settings; the saved water must not change.
  const leave = async (discard: boolean) => {
    const prompt = page.waitForEvent('dialog')
    const navigation = page.goto('/#/settings')
    const dialog = await prompt
    expect(dialog.type()).toBe('confirm')
    expect(dialog.message()).toBe('Есть несохранённые изменения рецепта. Выйти без сохранения?')
    if (discard) await dialog.accept()
    else await dialog.dismiss()
    await navigation
  }
  await leave(false)
  await expect(page).toHaveURL(/#\/brew\/new$/)
  await expect(planned).toHaveValue(await option.getAttribute('value') ?? 'missing')
  expect(await rawRecipes()).toBe(beforePlan)
  expect(await saved()).toBe(beforeWater)
  await leave(true)
  await expect(page).toHaveURL(/#\/settings$/)
  expect(await rawRecipes()).toBe(beforePlan)
  expect(await saved()).toBe(beforeWater)
  const downloading = page.waitForEvent('download')
  await backup(page).getByRole('button', { name: /Скачать копию/ }).click()
  const downloaded = await readFile(await (await downloading).path())
  expect(JSON.parse(downloaded.toString()).waterProfiles).toEqual([expected])
  const clean = await browser.newContext({ baseURL })
  try {
    const restored = await clean.newPage()
    await restored.goto('/#/settings')
    if (await button(restored, 'Понятно').isVisible()) await button(restored, 'Понятно').click()
    await backup(restored).locator('input[type=file]').setInputFiles({
      name: 'water.json', mimeType: 'application/json', buffer: downloaded,
    })
    await expect(backup(restored).getByRole('status')).toContainText('Добавлено профилей воды: 1')
    expect(await restored.evaluate(key => JSON.parse(localStorage.getItem(key)!), WATER_KEY)).toEqual([expected])
  } finally { await clean.close() }
})

test('a damaged local mix stays readable, exports without it and restores by backup', async ({ page, context, browser, baseURL }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const good = {
    id: 'mix-good', name: 'Хорошая', gh: 40, alkalinity: 12.5,
    mix: { finalMl: 1000, base: { gh: 0 }, parts: [{ name: 'Магний', axis: 'gh', concentration: 1000, ml: 40 }] },
  }
  const broken = { id: 'mix-broken', name: 'Битая', gh: 10, mix: { finalMl: 0, parts: [] } }
  const raw = JSON.stringify([good, broken])
  await context.addInitScript(({ key, raw }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, raw)
  }, { key: WATER_KEY, raw })
  await page.goto('/#/lab/water')
  // Both profiles are readable; only the damaged recipe is reported unavailable.
  await expect(record(page, 'Хорошая')).toContainText('рецепт смеси')
  await expect(record(page, 'Битая')).toContainText('рецепт смеси недоступен')
  await record(page, 'Битая').click()
  await expect(page.getByText(/Инструкция смеси недоступна/)).toBeVisible()
  await expect(page.getByRole('region', { name: 'Рецепт смеси' })).toHaveCount(0)
  await expect(page.getByLabel(/Общая жёсткость/)).toHaveValue('10')
  await button(page, 'Отмена').click()
  // Reading never rewrites the stored bytes.
  expect(await page.evaluate(key => localStorage.getItem(key), WATER_KEY)).toBe(raw)
  await noOverflow(page)
  await page.screenshot({ fullPage: true, path: test.info().outputPath('damaged-mix-list-320.png') })

  await page.goto('/#/settings')
  const downloading = page.waitForEvent('download')
  await backup(page).getByRole('button', { name: /Скачать копию/ }).click()
  const downloaded = await readFile(await (await downloading).path())
  // The profile and its water values are exported; the damaged recipe is not.
  expect(JSON.parse(downloaded.toString()).waterProfiles).toEqual([good, { id: 'mix-broken', name: 'Битая', gh: 10 }])

  const clean = await browser.newContext({ baseURL })
  try {
    const restored = await clean.newPage()
    await restored.goto('/#/settings')
    await backup(restored).locator('input[type=file]').setInputFiles({
      name: 'water.json', mimeType: 'application/json', buffer: downloaded,
    })
    await expect(backup(restored).getByRole('status')).toContainText('Добавлено профилей воды: 2')
    await restored.goto('/#/lab/water')
    await record(restored, 'Хорошая').click()
    await expect(restored.getByRole('region', { name: 'Рецепт смеси' })).toContainText('отмерить 40 мл')
    await button(restored, 'Отмена').click()
    await record(restored, 'Битая').click()
    await expect(restored.getByLabel(/Общая жёсткость/)).toHaveValue('10')
    await expect(restored.getByRole('region', { name: 'Рецепт смеси' })).toHaveCount(0)
  } finally { await clean.close() }
})

for (const width of [320, 390]) {
  test(`V60 exact mix after deleting bottle and profile, cold offline at ${width}px`, async ({ browserName, baseURL, request }, info) => {
    test.setTimeout(60_000)
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    const engine = browserName === 'webkit' ? webkit : chromium
    const launch = (offline: boolean) => engine.launchPersistentContext(info.outputPath('profile'), {
      baseURL, offline, isMobile: true, hasTouch: true, viewport: { width, height: width === 320 ? 640 : 844 },
    })
    let context = await launch(false)
    try {
      let page = await context.newPage()
      await page.goto('/#/lab/water')
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
      await page.getByText('Мои концентраты', { exact: true }).click()
      await button(page, 'Добавить концентрат').click()
      const bottle = page.getByRole('form', { name: 'Мои концентраты' })
      await bottle.getByLabel('Название концентрата').fill('Магний А')
      await bottle.getByLabel('Как записан концентрат').selectOption('known')
      await bottle.getByLabel(/Концентрация по оси/).fill('1000')
      await button(page, 'Сохранить концентрат').click()
      await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
      const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
      await mixer.getByLabel('Магний: сохранённая бутылка').selectOption({ index: 1 })
      await mixer.getByLabel('Магний: доза концентрата, мл').fill('40')
      await mixer.getByLabel('Буфер: щёлочность концентрата, мг/л CaCO₃').fill('500')
      await mixer.getByLabel('Буфер: доза концентрата, мл').fill('20')
      await mixer.getByLabel('GH основы, мг/л CaCO₃').fill('0')
      await mixer.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
      await button(page, 'Рассчитать смесь').click()
      await button(page, 'Сохранить как профиль').click()
      await page.getByLabel('Название воды').fill('Смесь 1')
      await button(page, 'Сохранить').click()
      await expect(record(page, 'Смесь 1')).toBeVisible()
      await button(page, 'Рецепты').click()
      await button(page, 'Начать с V60').click()
      await page.getByRole('combobox', { name: 'Плановая вода', exact: true }).selectOption({ label: 'Смесь 1' })
      await button(page, 'Сохранить').click()
      await expect(page).toHaveURL(/#\/recipes$/)
      await page.goto('/#/lab/water')
      await page.getByText('Мои концентраты', { exact: true }).click()
      await record(page, 'Магний А').click()
      page.once('dialog', dialog => dialog.accept())
      await button(page, 'Удалить концентрат').click()
      await expect(record(page, 'Магний А')).toHaveCount(0)
      await record(page, 'Смесь 1').click()
      page.once('dialog', dialog => dialog.accept())
      await button(page, 'Удалить профиль').click()
      await expect(record(page, 'Смесь 1')).toHaveCount(0)

      await context.close()
      context = await launch(true)
      page = await context.newPage()
      await page.goto('/#/')
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await button(page, 'Рецепты').click()
      await page.getByText('Стартовый V60 · 15 г', { exact: true }).click()
      const instruction = page.getByText('Как приготовить воду по плану', { exact: true })
      await instruction.click()
      const details = instruction.locator('..')
      await expect(details).toContainText('Конечный объём: 1000 мл')
      await expect(details).toContainText('GH 1000 мг/л CaCO₃ · отмерить 40 мл')
      await expect(details).toContainText('Буфер: щёлочность 500 мг/л CaCO₃ · отмерить 20 мл')
      await noOverflow(page)
      await details.evaluate(el => el.scrollIntoView({ block: 'center' }))
      await page.screenshot({ path: info.outputPath('mix.png') })
      const chooser = page.getByRole('combobox', { name: /Вода для этой чашки/ })
      await expect(chooser).toHaveValue('')
      await chooser.selectOption('plan')
      await button(page, 'Старт').click()
      await button(page, 'Пауза').click()
      await page.getByRole('button', { name: /Закончить и записать/ }).click()
      await page.getByText('Как приготовить воду чашки', { exact: true }).click()
      await noOverflow(page)
      await button(page, 'Создать рецепт').click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(chooser).toHaveValue('')
      await instruction.click()
      await expect(details).toContainText('отмерить 40 мл')
      await noOverflow(page)
      await button(page, 'Старт').click()
      await button(page, 'Пауза').click()
      await page.getByRole('button', { name: /Закончить и записать/ }).click()
      await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
      const cups = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
      expect(cups).toHaveLength(2)
      expect(cups[1].waterSnapshot.mix.finalMl).toBe(1000)
      expect(cups[0].waterPlan).toEqual(cups[1].waterSnapshot)
      expect(cups[0].waterSnapshot).toBeUndefined()
    } finally { await context.close() }
  })
}

// Release the real native service-worker registration between pointer down/up:
// no injected notification, timer sleeps or forced clicks.
for (const width of [320, 390, 1280]) for (const action of ['open profile', 'cancel edit'] as const) {
  test(`offline-ready notice does not steal ${action} at ${width}px`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height: width === 1280 ? 720 : 740 })
    await page.emulateMedia({ reducedMotion: width === 390 ? 'reduce' : 'no-preference' })
    const good = { id: 'notice-good', name: 'Проба сохранена', gh: 40, alkalinity: 12.5,
      mix: { finalMl: 1000, base: { gh: 0 }, parts: [{ name: 'Магний', axis: 'gh', concentration: 1000, ml: 40 }] } }
    const broken = { id: 'notice-broken', name: 'Проба повреждена', gh: 10, mix: { finalMl: 0, parts: [] } }
    const raw = JSON.stringify([good, broken])
    await context.addInitScript(({key,raw})=>{
      localStorage.setItem(key,raw)
      const state=window as typeof window & { __noticeRegisterCalled?: boolean; __noticeRelease?: () => void }
      const original=ServiceWorkerContainer.prototype.register
      let release!: () => void
      const gate=new Promise<void>(resolve=>{release=resolve})
      state.__noticeRelease=release
      ServiceWorkerContainer.prototype.register=function(...args:Parameters<typeof original>) {
        state.__noticeRegisterCalled=true
        return gate.then(()=>original.apply(this,args))
      }
    },{key:WATER_KEY,raw})
    await page.goto('/#/lab/water')
    await expect.poll(()=>page.evaluate(()=>Boolean((window as typeof window & {__noticeRegisterCalled?:boolean}).__noticeRegisterCalled))).toBe(true)
    const notice=page.locator('.pwa-update').filter({hasText:'BrewMate готов работать офлайн'})
    await expect(notice).toBeHidden()
    const announcement=page.locator('.pwa-ready-announcement')
    await expect(announcement).toBeEmpty();await expect(announcement).toHaveAttribute('aria-live','polite');await expect(announcement).not.toHaveAttribute('role','status')
    await expect(record(page,'Проба повреждена')).toContainText('рецепт смеси недоступен')
    if(action==='cancel edit'){
      await record(page,'Проба сохранена').click()
      await expect(page.getByRole('region',{name:'Рецепт смеси'})).toContainText('отмерить 40 мл')
    }
    const target=action==='cancel edit'?button(page,'Отмена'):record(page,'Проба повреждена')
    // Place the authentic control in the historical fixed-toast collision band.
    await target.evaluate(el=>{
      (el as HTMLElement).focus({preventScroll:true})
      const r=el.getBoundingClientRect()
      window.scrollBy(0,r.top+r.height/2-(innerHeight-126))
    })
    const point=await target.evaluate(el=>{
      const r=el.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2
      return {x,y,h:innerHeight,hit:el.contains(document.elementFromPoint(x,y)),focused:document.activeElement===el}
    })
    expect(point.y).toBeGreaterThan(point.h-185);expect(point.y).toBeLessThan(point.h-76)
    expect(point.hit).toBe(true);expect(point.focused).toBe(true)
    await page.mouse.move(point.x,point.y);await page.mouse.down()
    await page.evaluate(()=>{(window as typeof window & {__noticeRelease?:()=>void}).__noticeRelease?.()})
    await page.evaluate(async()=>{await navigator.serviceWorker.ready})
    await expect(notice).toBeVisible()
    const after=await target.evaluate((el,p)=>({hit:el.contains(document.elementFromPoint(p.x,p.y)),focused:document.activeElement===el}),point)
    expect.soft(after.hit,'The genuine readiness event leaves the existing control at the original pointer coordinate').toBe(true)
    expect.soft(after.focused,'Readiness must not steal keyboard focus').toBe(true)
    await page.screenshot({path:info.outputPath(`notice-${width}-during-pointer.png`)})
    await page.mouse.up()
    if(action==='cancel edit'){
      await expect(record(page,'Проба повреждена')).toBeVisible()
      await expect(page.getByRole('region',{name:'Рецепт смеси'})).toHaveCount(0)
    }else{
      await expect(page.getByText(/Инструкция смеси недоступна/)).toBeVisible()
      await expect(page.getByLabel(/Общая жёсткость/)).toHaveValue('10')
    }
    expect(await page.evaluate(key=>localStorage.getItem(key),WATER_KEY)).toBe(raw)
    // The persistent status remains available and an ordinary native keyboard dismissal works.
    await expect(notice).toBeVisible()
    const status=notice.getByRole('status')
    await expect(status).toHaveAttribute('aria-live','polite');await expect(status).toHaveText('BrewMate готов работать офлайн')
    const geometry=await notice.evaluate(el=>({position:getComputedStyle(el).position,animation:getComputedStyle(el).animationName,mainBottom:document.querySelector('main')!.getBoundingClientRect().bottom,noticeTop:el.getBoundingClientRect().top,reduced:matchMedia('(prefers-reduced-motion: reduce)').matches}))
    expect(geometry.position).toBe('static');expect(geometry.noticeTop).toBeGreaterThanOrEqual(geometry.mainBottom-1);expect(geometry.animation).toBe('none');expect(geometry.reduced).toBe(width===390)
    await noOverflow(page)
    const close=notice.getByRole('button',{name:'Понятно',exact:true})
    await close.focus();await expect(close).toBeFocused();await expect(close).toBeInViewport({ratio:1})
    expect((await close.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await close.press('Enter');await expect(notice).toBeHidden()
    await expect(announcement).toBeEmpty();await expect(announcement).toHaveAttribute('aria-live','polite');await expect(announcement).not.toHaveAttribute('role','status')
    await expect.poll(()=>page.evaluate(()=>document.activeElement!==document.body&&!!document.activeElement?.getClientRects().length)).toBe(true)
    await noOverflow(page)
  })
}

const editedVolumeMix = {finalMl:1000,base:{gh:0,alkalinity:0},parts:[
  {name:'Магний A',axis:'gh',concentration:1000,ml:60},
  {name:'Буфер A',axis:'alkalinity',concentration:1000,ml:25},
]}
for(const width of [320,390]) {
  test(`volume mix edit requires explicit removal and keeps history at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:844})
    const profile={id:'volume',name:'Расчётная вода',gh:60,alkalinity:25,tds:80,mix:editedVolumeMix}
    const cup={id:'prior',title:'Историческая чашка',method:'v60',doseG:15,waterG:250,tempC:93,steps:[{duration:90,pourTo:250}],startedAt:1,createdAt:2,durationS:90,waterSnapshot:{name:profile.name,gh:60,alkalinity:25,tds:80,mix:editedVolumeMix}}
    const rawProfile=JSON.stringify([profile],null,2),rawLog=JSON.stringify([cup],null,2)
    await page.addInitScript(({key,rawProfile,rawLog})=>{
      if(!localStorage.getItem(key))localStorage.setItem(key,rawProfile)
      if(!localStorage.getItem('brewmate.logs.v1'))localStorage.setItem('brewmate.logs.v1',rawLog)
    },{key:WATER_KEY,rawProfile,rawLog})
    await page.goto('/#/lab/water')
    await record(page,profile.name).click()
    const gh=page.getByLabel(/^Общая жёсткость GH/),alk=page.getByLabel(/^Щёлочность, мг\/л/)
    const raw=()=>page.evaluate(key=>[localStorage.getItem(key),localStorage.getItem('brewmate.logs.v1')],WATER_KEY)
    const dialogs:string[]=[];let accept=false
    page.on('dialog',async d=>{dialogs.push(d.message());if(accept)await d.accept();else await d.dismiss()})
    await gh.fill('060,0');await page.getByLabel(/^TDS/).fill('85');await button(page,'Сохранить').click()
    await expect(record(page,profile.name)).toBeVisible()
    expect(dialogs).toEqual([])
    const before=await raw();expect(JSON.parse(before[0]!)).toEqual([{...profile,tds:85}]);expect(before[1]).toBe(rawLog)
    await record(page,profile.name).click();await gh.fill('80');await button(page,'Сохранить').click()
    expect(await raw()).toEqual(before) // RED: old build writes changed GH without any confirmation, retains obsolete mix.
    expect(dialogs).toEqual([expect.stringContaining('Сохранить без рецепта смеси')])
    await expect(gh).toHaveValue('80');await expect(alk).toHaveValue('25')
    await expect(page.getByRole('region',{name:'Рецепт смеси'})).toBeVisible()
    accept=true
    await page.evaluate(key=>{
      const original=Storage.prototype.setItem
      Storage.prototype.setItem=function(k,v){if(k===key)throw new Error('synthetic water write failure');original.call(this,k,v)}
      Object.assign(window,{restoreWaterWrite:()=>{Storage.prototype.setItem=original}})
    },WATER_KEY)
    await button(page,'Сохранить').click()
    await expect(page.getByRole('alert')).toContainText('synthetic water write failure')
    await expect(gh).toHaveValue('80');await expect(page.getByRole('region',{name:'Рецепт смеси'})).toBeVisible()
    expect(await raw()).toEqual(before)
    await page.evaluate(()=>(window as unknown as {restoreWaterWrite:()=>void}).restoreWaterWrite())
    await button(page,'Сохранить').click()
    await expect(record(page,profile.name)).toBeVisible()
    expect(dialogs).toHaveLength(3)
    const [next,log]=await raw()
    expect(JSON.parse(next!)).toEqual([{id:profile.id,name:profile.name,gh:80,alkalinity:25,tds:85}]);expect(log).toBe(rawLog)
    await page.reload();await record(page,profile.name).click()
    await expect(gh).toHaveValue('80');await expect(page.getByRole('region',{name:'Рецепт смеси'})).toHaveCount(0)
  })
  test(`stale imported volume mix stays historical and unknown is not mismatch at ${width}px`,async({page})=>{
    await page.setViewportSize({width,height:844})
    const stale={id:'stale',name:'Старый состав',gh:80,alkalinity:25,mix:editedVolumeMix}
    const unknown={id:'unknown',name:'Неизвестный GH',alkalinity:25,mix:editedVolumeMix}
    const before=JSON.stringify([stale,unknown],null,2)
    await page.addInitScript(({key,before})=>{if(!localStorage.getItem(key))localStorage.setItem(key,before)},{key:WATER_KEY,before})
    await page.goto('/#/lab/water');await record(page,stale.name).click()
    const region=page.getByRole('region',{name:'Рецепт смеси'})
    await expect(region.getByText(/не соответствует указанному составу/i)).toBeVisible()
    await expect(region.getByText(/отмерить/).first()).toBeHidden()
    await region.getByText('Исходная инструкция (справочно)',{exact:true}).click()
    await expect(region.getByText(/отмерить/).first()).toBeVisible()
    await button(page,'Отмена').click();await record(page,unknown.name).click()
    await expect(region.getByText(/не соответствует указанному составу/i)).toHaveCount(0)
    await expect(page.getByLabel(/^Общая жёсткость GH/)).toHaveValue('')
    expect(await page.evaluate(key=>localStorage.getItem(key),WATER_KEY)).toBe(before)
  })
}

for (const width of [320, 390]) {
  test(`mass mix discrepancy stays reference-only at ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 })
    const massMix = { unit: 'mass', finalG: 1000, base: { gh: 0, alkalinity: 0 }, parts: [
      { name: 'Кальций QA', axis: 'gh', concentrationMgKg: 1000, g: 60 },
    ] }
    const mismatch = { id: 'mass-mismatch', name: 'QA масса конфликт', unit: 'mass', ghMgKg: 8, alkalinityMgKg: 0, massMix }
    const matching = { ...mismatch, id: 'mass-matching', name: 'QA масса совпадает', ghMgKg: 60 }
    const unknown = { ...matching, id: 'mass-unknown', name: 'QA масса неизвестна', ghMgKg: undefined }
    const volume = { id: 'volume-mismatch', name: 'QA объём конфликт', gh: 8, alkalinity: 0, mix: {
      finalMl: 1000, base: { gh: 0, alkalinity: 0 }, parts: [{ name: 'Кальций QA', axis: 'gh', concentration: 1000, ml: 60 }],
    } }
    const before = JSON.stringify([mismatch, matching, unknown, volume], null, 2)
    await page.addInitScript(({ key, before }) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, before)
    }, { key: WATER_KEY, before })
    await page.goto('/#/lab/water')
    if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
    const region = page.getByRole('region', { name: 'Рецепт смеси по массе' })
    const warning = /не соответствует указанному составу/i
    const reference = 'Исходная инструкция (справочно)'
    const gh = page.getByLabel(/^Общая жёсткость GH, мг\/кг/)
    const raw = () => page.evaluate(key => localStorage.getItem(key), WATER_KEY)
    await record(page, mismatch.name).click()
    await expect(gh).toHaveValue('8')
    await page.screenshot({ path: info.outputPath('mass-mismatch.png'), fullPage: true })
    await expect(region.getByText(warning)).toBeVisible()
    await expect(region.getByText(/отвесить/)).toBeHidden()
    await region.getByText(reference, { exact: true }).click()
    await expect(region.getByText(/отвесить/)).toBeVisible()
    await expect(region.getByText(/отвесить/)).toContainText('60 г')
    expect(await raw()).toBe(before)
    await noOverflow(page)
    await button(page, 'Отмена').click()
    await record(page, matching.name).click()
    await expect(gh).toHaveValue('60')
    await expect(region.getByText(warning)).toHaveCount(0)
    await expect(region.getByText(/отвесить/)).toBeVisible()
    await page.screenshot({ path: info.outputPath('mass-matching.png'), fullPage: true })
    await button(page, 'Отмена').click()
    await record(page, unknown.name).click()
    await expect(gh).toHaveValue('')
    await expect(region.getByText(warning)).toHaveCount(0)
    await button(page, 'Отмена').click()
    await record(page, volume.name).click()
    const volumeRegion = page.getByRole('region', { name: 'Рецепт смеси', exact: true })
    await expect(volumeRegion.getByText(warning)).toBeVisible()
    await expect(volumeRegion.getByText(/отмерить/)).toBeHidden()
    await page.screenshot({ path: info.outputPath('volume-mismatch.png'), fullPage: true })
    expect(await raw()).toBe(before)
  })
}
