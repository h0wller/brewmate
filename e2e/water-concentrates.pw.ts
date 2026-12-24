import { expect, test, chromium, webkit, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { BOTTLES_KEY } from '../src/water/bottles'
import { WATER_KEY } from '../src/water/profiles'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const record = (page: Page, name: string) => page.locator('.library-record-primary').filter({ hasText: name })
const backup = (page: Page) => page.getByRole('region', { name: 'Резервная копия' })
const noOverflow = async (page: Page) => expect(await page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth)).toBe(true)
// The offline-ready prompt can appear after navigation and cover the shell navigation.
const dismissPrompt = async (page: Page) => {
  await button(page, 'Понятно').click({ timeout: 3000 }).catch(() => {})
}

for (const width of [320, 390]) {
  test(`saved concentrate bottle goes from recipe to cold offline repeat at ${width}px`, async ({ browserName, baseURL, request }, info) => {
    test.setTimeout(120_000)
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    const engine = browserName === 'webkit' ? webkit : chromium
    const launch = (dir: string, offline = false) => engine.launchPersistentContext(info.outputPath(dir), {
      baseURL, offline, isMobile: true, hasTouch: true, viewport: { width, height: 740 },
    })
    const bottles = (page: Page) => page.evaluate(key =>
      JSON.parse(localStorage.getItem(key) ?? '[]'), BOTTLES_KEY)

    const original = await launch('original')
    try {
      const page = await original.newPage()
      await page.goto('/#/lab')
      await page.evaluate(async () => { await navigator.serviceWorker.ready })
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
      await original.setOffline(true)
      await button(page, 'Вода').click()

      // Beginner guide, ready concentrates and the V60 experiment start stay on this screen.
      // The guide and ready-concentrate blocks live inside the mixer details, so open it first.
      await page.getByText('Вода под зерно: старт эксперимента V60', { exact: true }).click()
      await expect(page.getByText(/не подбирает воду по стране/)).toBeVisible()
      await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
      await page.getByText('Как приготовить свой концентрат', { exact: true }).click()
      await expect(page.getByText(/1,469 г/)).toBeVisible()
      await expect(page.getByText(/конечный 1,000 л/)).toBeVisible()
      await page.screenshot({ fullPage: true, path: info.outputPath(`concentrate-1-guide-${width}.png`) })
      await page.getByText('Готовые концентраты: Lotus и APAX', { exact: true }).click()
      await expect(page.getByText(/Simple and Sweet/)).toBeVisible()
      await expect(page.getByText(/не публикуют концентрацию в мг\/л CaCO₃ на мл/)).toBeVisible()
      await noOverflow(page)

      // Record the bottle once: exact salt form, mass and finished volume.
      await page.getByText('Мои концентраты', { exact: true }).click()
      await button(page, 'Добавить концентрат').click()
      const bottleForm = page.getByRole('form', { name: 'Мои концентраты' })
      await bottleForm.getByLabel('Название концентрата').fill('Магний домашний')
      await bottleForm.getByLabel('Точная форма соли').selectOption('MgSO4-7H2O')
      await expect(bottleForm.getByLabel('Точная форма соли')).toHaveValue('MgSO4-7H2O')
      await bottleForm.getByLabel('Масса соли, г').fill('2,463')
      await bottleForm.getByLabel('Объём готового концентрата, мл').fill('1000')
      await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
      await expect(record(page, 'Магний домашний')).toContainText('GH 1 000,14 мг/л CaCO₃')
      await page.screenshot({ fullPage: true, path: info.outputPath(`concentrate-2-bottle-${width}.png`) })
      const [saved] = await bottles(page) as Array<Record<string, unknown>>
      expect(saved).toMatchObject({ name: 'Магний домашний', axis: 'gh', salt: 'MgSO4-7H2O', massG: 2.463, finalMl: 1000 })
      expect(saved).not.toHaveProperty('concentration')

      // Pick the saved bottle in the existing mixer; its concentration is derived, not retyped.
      // The mixer details were opened above and stay open while the bottle form was used.
      const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
      await expect(mixer).toBeVisible()
      await mixer.getByLabel('Магний: сохранённая бутылка').selectOption(saved.id as string)
      await expect(mixer.getByLabel('Магний: GH концентрата, мг/л CaCO₃')).toHaveValue(/^1000\.\d+$/)
      await mixer.getByLabel('Магний: доза концентрата, мл').fill('40')
      await mixer.getByLabel('GH основы, мг/л CaCO₃').fill('0')
      await mixer.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
      await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
      await expect(page.getByText('Добавят концентраты: GH 40,01 мг/л CaCO₃ · щёлочность 0 мг/л CaCO₃.', { exact: true })).toBeVisible()
      await expect(page.getByText('Это расчёт, не измерение. TDS и pH не рассчитаны.', { exact: true })).toBeVisible()
      await page.screenshot({ fullPage: true, path: info.outputPath(`concentrate-3-mix-${width}.png`) })

      // #386 path: the calculated mix becomes a water profile only after an explicit save.
      await button(page, 'Сохранить как профиль').click()
      await expect(page.getByRole('heading', { name: 'Профиль из расчёта' })).toBeVisible()
      await expect(page.getByLabel(/Общая жёсткость/)).toHaveValue(/^40\./)
      await expect(page.getByLabel(/Щёлочность, мг/)).toHaveValue('0')
      await expect(page.getByLabel(/^TDS/)).toHaveValue('')
      await page.getByLabel('Название воды').fill('Смесь из бутылки')
      await button(page, 'Сохранить').click()
      await expect(record(page, 'Смесь из бутылки')).toBeVisible()
      await noOverflow(page)
    } finally { await original.close() }

    // Cold offline restart of the same profile: the bottle is still there and selectable.
    const reopened = await launch('original', true)
    const path = info.outputPath('backup.json')
    try {
      const page = await reopened.newPage()
      await page.goto('/#/lab/water')
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await dismissPrompt(page)
      await page.getByText('Мои концентраты', { exact: true }).click()
      await expect(record(page, 'Магний домашний')).toContainText('MgSO₄·7H₂O')
      await expect(record(page, 'Смесь из бутылки')).toBeVisible()
      await page.screenshot({ fullPage: true, path: info.outputPath(`concentrate-4-offline-${width}.png`) })
      await page.goto('/#/settings')
      await dismissPrompt(page)
      const downloading = page.waitForEvent('download')
      await backup(page).getByRole('button', { name: /Скачать копию/ }).click()
      await (await downloading).saveAs(path)
      const json = JSON.parse(await readFile(path, 'utf8'))
      expect(json.waterConcentrates).toEqual([
        expect.objectContaining({ name: 'Магний домашний', salt: 'MgSO4-7H2O', massG: 2.463, finalMl: 1000 }),
      ])
      expect(json.waterConcentrates[0]).not.toHaveProperty('concentration')
      expect(json.waterProfiles).toEqual([
        expect.objectContaining({ name: 'Смесь из бутылки', alkalinity: 0, source: 'Расчёт из концентратов (не измерение)' }),
      ])
      expect(json.waterProfiles[0].gh).toBeCloseTo(40.01, 1)
    } finally { await reopened.close() }

    const clean = await launch('clean')
    try {
      const page = await clean.newPage()
      await page.goto('/#/settings')
      await dismissPrompt(page)
      expect(await page.evaluate(key => localStorage.getItem(key), BOTTLES_KEY)).toBeNull()
      const upload = backup(page).locator('input[type=file]')
      await upload.setInputFiles(path)
      await expect(backup(page).getByRole('status')).toContainText('Добавлено концентратов: 1')
      await expect(backup(page).getByRole('status')).toContainText('Добавлено профилей воды: 1')
      await upload.setInputFiles(path)
      await expect(backup(page).getByRole('status')).toContainText('Добавлено концентратов: 0')
      await page.goto('/#/lab/water')
      await dismissPrompt(page)
      await page.getByText('Мои концентраты', { exact: true }).click()
      await expect(record(page, 'Магний домашний')).toBeVisible()
      await expect(record(page, 'Смесь из бутылки')).toBeVisible()
      expect(await bottles(page)).toHaveLength(1)
      await noOverflow(page)
    } finally { await clean.close() }
  })
}

for (const width of [320, 390]) {
  test(`saved mix keeps its recipe snapshot through bottle edits, offline restart and backup at ${width}px`, async ({ browserName, baseURL, request }, info) => {
    test.setTimeout(180_000)
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    const engine = browserName === 'webkit' ? webkit : chromium
    const launch = (dir: string, offline = false) => engine.launchPersistentContext(info.outputPath(dir), {
      baseURL, offline, isMobile: true, hasTouch: true, viewport: { width, height: 740 },
    })
    const read = (page: Page, key: string) => page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? '[]'), key)
    const profiles = (page: Page) => read(page, WATER_KEY)

    const original = await launch('original')
    let savedMix: Array<Record<string, unknown>> = []
    const mixOf = (rows: Array<Record<string, unknown>>) => rows.find(row => row.name === 'Смесь с рецептом')?.mix
    try {
      const page = await original.newPage()
      await page.goto('/#/lab')
      await page.evaluate(async () => { await navigator.serviceWorker.ready })
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      if (await button(page, 'Понятно').isVisible()) await button(page, 'Понятно').click()
      await original.setOffline(true)
      await button(page, 'Вода').click()

      // A plain profile without a mix keeps working next to the saved recipe.
      await button(page, 'Добавить воду').click()
      await page.getByLabel('Название воды').fill('Старая вода')
      await button(page, 'Сохранить').click()
      await expect(record(page, 'Старая вода')).toBeVisible()

      await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
      const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
      await page.getByText('Мои концентраты', { exact: true }).click()
      const bottleForm = page.getByRole('form', { name: 'Мои концентраты' })
      await button(page, 'Добавить концентрат').click()
      await bottleForm.getByLabel('Название концентрата').fill('Магний снимок')
      await bottleForm.getByLabel('Точная форма соли').selectOption('MgSO4-7H2O')
      await bottleForm.getByLabel('Масса соли, г').fill('2,463')
      await bottleForm.getByLabel('Объём готового концентрата, мл').fill('1000')
      await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
      await expect(record(page, 'Магний снимок')).toBeVisible()
      await button(page, 'Добавить концентрат').click()
      await bottleForm.getByLabel('Название концентрата').fill('Буфер снимок')
      await bottleForm.getByLabel('Что добавляет концентрат').selectOption('alkalinity')
      await bottleForm.getByLabel('Как записан концентрат').selectOption('known')
      await bottleForm.getByLabel(/Концентрация по оси/).fill('500')
      await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
      await expect(record(page, 'Буфер снимок')).toBeVisible()

      const savedBottles = await read(page, BOTTLES_KEY) as Array<{ id: string; name: string }>
      const magnesium = savedBottles.find(bottle => bottle.name === 'Магний снимок')!
      const buffer = savedBottles.find(bottle => bottle.name === 'Буфер снимок')!
      await mixer.getByLabel('Магний: сохранённая бутылка').selectOption(magnesium.id)
      await expect(mixer.getByLabel('Магний: сохранённая бутылка')).toHaveValue(magnesium.id)
      await mixer.getByLabel('Магний: доза концентрата, мл').fill('40')
      await mixer.getByLabel('Буфер: сохранённая бутылка').selectOption(buffer.id)
      await expect(mixer.getByLabel('Буфер: сохранённая бутылка')).toHaveValue(buffer.id)
      await mixer.getByLabel('Буфер: доза концентрата, мл').fill('25')
      await mixer.getByLabel('GH основы, мг/л CaCO₃').fill('0')
      await mixer.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
      await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
      await expect(page.getByText('Расчётный итог: GH 40,01 мг/л CaCO₃ · щёлочность 12,5 мг/л CaCO₃.', { exact: true })).toBeVisible()

      await button(page, 'Сохранить как профиль').click()
      await expect(page.getByRole('heading', { name: 'Профиль из расчёта' })).toBeVisible()
      await expect(page.getByLabel(/^TDS/)).toHaveValue('')
      const recipe = page.getByRole('region', { name: 'Рецепт смеси' })
      await expect(recipe).toContainText('исходная инструкция на момент расчёта, а не текущие значения бутылок')
      await expect(recipe).toContainText('Конечный объём: 1000 мл')
      await expect(recipe).toContainText('Основа: GH 0 мг/л CaCO₃ · щёлочность 0 мг/л CaCO₃')
      await expect(recipe).toContainText(/Магний снимок: GH 1000\.\d+ мг\/л CaCO₃ · отмерить 40 мл/)
      await expect(recipe).toContainText('Буфер снимок: щёлочность 500 мг/л CaCO₃ · отмерить 25 мл')
      await page.getByLabel('Название воды').fill('Смесь с рецептом')
      await button(page, 'Сохранить').click()
      await expect(record(page, 'Смесь с рецептом')).toContainText('рецепт смеси')
      savedMix = await profiles(page)

      // Editing one bottle and deleting the other must not rewrite the saved recipe.
      await record(page, 'Магний снимок').click()
      await bottleForm.getByLabel('Масса соли, г').fill('1,2315')
      await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
      await expect(record(page, 'Магний снимок')).toContainText(/GH 500/)
      await record(page, 'Буфер снимок').click()
      page.once('dialog', dialog => dialog.accept())
      await bottleForm.getByRole('button', { name: 'Удалить концентрат' }).click()
      await expect(record(page, 'Буфер снимок')).toHaveCount(0)
      expect(await profiles(page)).toEqual(savedMix)
    } finally { await original.close() }

    // Cold offline restart: the recipe opens from its snapshot, not from the current bottles.
    const reopened = await launch('original', true)
    const path = info.outputPath('mix-backup.json')
    try {
      const page = await reopened.newPage()
      await page.goto('/#/lab/water')
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await dismissPrompt(page)
      await record(page, 'Смесь с рецептом').click()
      const recipe = page.getByRole('region', { name: 'Рецепт смеси' })
      await expect(recipe).toContainText('Конечный объём: 1000 мл')
      await expect(recipe).toContainText(/Магний снимок: GH 1000\.\d+ мг\/л CaCO₃ · отмерить 40 мл/)
      await expect(recipe).toContainText('Буфер снимок: щёлочность 500 мг/л CaCO₃ · отмерить 25 мл')
      await button(page, 'Отмена').click()
      await record(page, 'Старая вода').click()
      await expect(page.getByRole('region', { name: 'Рецепт смеси' })).toHaveCount(0)
      await button(page, 'Отмена').click()
      await page.screenshot({ fullPage: true, path: info.outputPath(`concentrate-7-recipe-offline-${width}.png`) })
      await page.goto('/#/settings')
      await dismissPrompt(page)
      const downloading = page.waitForEvent('download')
      await backup(page).getByRole('button', { name: /Скачать копию/ }).click()
      await (await downloading).saveAs(path)
      const json = JSON.parse(await readFile(path, 'utf8'))
      expect(json.waterProfiles).toHaveLength(2)
      expect(json.waterProfiles).toEqual(expect.arrayContaining(savedMix))
    } finally { await reopened.close() }

    const clean = await launch('clean')
    try {
      const page = await clean.newPage()
      await page.goto('/#/settings')
      await dismissPrompt(page)
      const upload = backup(page).locator('input[type=file]')
      await upload.setInputFiles(path)
      await expect(backup(page).getByRole('status')).toContainText('Добавлено профилей воды: 2')
      // A second import of the same file adds nothing.
      await upload.setInputFiles(path)
      await expect(backup(page).getByRole('status')).toContainText('Добавлено профилей воды: 0')
      expect(mixOf(await profiles(page))).toEqual(mixOf(savedMix))
      await page.goto('/#/lab/water')
      await dismissPrompt(page)
      await record(page, 'Смесь с рецептом').click()
      await expect(page.getByRole('region', { name: 'Рецепт смеси' })).toContainText('отмерить 40 мл')
      await page.screenshot({ fullPage: true, path: info.outputPath(`concentrate-8-recipe-restored-${width}.png`) })
      await noOverflow(page)
    } finally { await clean.close() }
  })
}

test('known-concentration bottle fills only its axis and empty stays unknown at 320px', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/lab/water')
  await context.setOffline(true)
  // Open the mixer first: a bottle recorded afterwards must become selectable without reopening it.
  await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
  const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
  // Guide and ready-concentrate summaries are nested inside the mixer details.
  await page.getByText('Как приготовить свой концентрат', { exact: true }).click()
  await expect(page.getByText(/1,469 г/)).toBeVisible()
  await page.getByText('Готовые концентраты: Lotus и APAX', { exact: true }).click()
  await expect(page.getByText(/Simple and Sweet/)).toBeVisible()
  await page.getByText('Мои концентраты', { exact: true }).click()
  await button(page, 'Добавить концентрат').click()
  const bottleForm = page.getByRole('form', { name: 'Мои концентраты' })
  await bottleForm.getByLabel('Название концентрата').fill('Буфер известный')
  await bottleForm.getByLabel('Что добавляет концентрат').selectOption('alkalinity')
  await expect(bottleForm.getByLabel('Что добавляет концентрат')).toHaveValue('alkalinity')
  await bottleForm.getByLabel('Как записан концентрат').selectOption('known')
  await expect(bottleForm.getByLabel('Как записан концентрат')).toHaveValue('known')
  await expect(bottleForm.getByLabel(/Концентрация по оси/)).toBeVisible()
  await expect(bottleForm.getByLabel('Точная форма соли')).toHaveCount(0)
  await bottleForm.getByLabel(/Концентрация по оси/).fill('1000')
  await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(record(page, 'Буфер известный')).toContainText('известная концентрация')

  await mixer.getByLabel('Буфер: доза концентрата, мл').fill('25')
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(page.getByRole('alert')).toContainText('Буфер: нужна концентрация')
  const [saved] = await page.evaluate(key =>
    JSON.parse(localStorage.getItem(key) ?? '[]'), BOTTLES_KEY) as Array<{ id: string }>
  await mixer.getByLabel('Буфер: сохранённая бутылка').selectOption(saved.id)
  const dose = mixer.getByLabel('Буфер: доза концентрата, мл')
  await expect(dose).toHaveAccessibleDescription(
    '1 мл этой бутылки на 1 л готовой воды добавляет к щёлочности примерно 1 мг/л CaCO₃.',
  )
  await expect(dose).toHaveValue('25')
  await mixer.getByLabel('GH основы, мг/л CaCO₃').fill('0')
  await mixer.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(page.getByText('Добавят концентраты: GH 0 мг/л CaCO₃ · щёлочность 25 мг/л CaCO₃.', { exact: true })).toBeVisible()
  await expect(page.getByText('Расчётный итог: GH 0 мг/л CaCO₃ · щёлочность 25 мг/л CaCO₃.', { exact: true })).toBeVisible()
  await noOverflow(page)
})

test('editing or deleting the selected bottle invalidates the calculated mix at 320px', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/lab/water')
  await context.setOffline(true)
  // Mixer stays open while the bottle above it is recorded, edited and deleted.
  await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
  const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
  await page.getByText('Мои концентраты', { exact: true }).click()
  await button(page, 'Добавить концентрат').click()
  const bottleForm = page.getByRole('form', { name: 'Мои концентраты' })
  await bottleForm.getByLabel('Название концентрата').fill('Магний регрессия')
  await bottleForm.getByLabel('Точная форма соли').selectOption('MgSO4-7H2O')
  await expect(bottleForm.getByLabel('Точная форма соли')).toHaveValue('MgSO4-7H2O')
  await bottleForm.getByLabel('Масса соли, г').fill('2,463')
  await bottleForm.getByLabel('Объём готового концентрата, мл').fill('1000')
  await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(record(page, 'Магний регрессия')).toBeVisible()
  const [saved] = await page.evaluate(key =>
    JSON.parse(localStorage.getItem(key) ?? '[]'), BOTTLES_KEY) as Array<{ id: string }>

  const bottleSelect = mixer.getByLabel('Магний: сохранённая бутылка')
  const concentration = mixer.getByLabel('Магний: GH концентрата, мг/л CaCO₃')
  await bottleSelect.selectOption(saved.id)
  await expect(bottleSelect).toHaveValue(saved.id)
  await expect(concentration).toHaveValue(/^1000\./)
  await mixer.getByLabel('Магний: доза концентрата, мл').fill('40')
  await mixer.getByLabel('GH основы, мг/л CaCO₃').fill('0')
  await mixer.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(page.getByText(/Добавят концентраты: GH 40,01/)).toBeVisible()
  await expect(button(page, 'Сохранить как профиль')).toBeVisible()

  // Halve the selected bottle's salt mass without closing the mixer.
  await record(page, 'Магний регрессия').click()
  await bottleForm.getByLabel('Масса соли, г').fill('1,2315')
  await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(record(page, 'Магний регрессия')).toBeVisible()
  await expect(bottleSelect).toHaveValue('')
  await expect(concentration).toHaveValue('')
  await expect(button(page, 'Сохранить как профиль')).toHaveCount(0)
  await expect(page.getByText(/Расчётный итог:/)).toHaveCount(0)
  await page.screenshot({ fullPage: true, path: info.outputPath('concentrate-5-regression-320.png') })

  // Reselecting uses the new concentration; dose 40 мл of the halved stock adds GH 20.
  await bottleSelect.selectOption(saved.id)
  await expect(bottleSelect).toHaveValue(saved.id)
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(page.getByText(/Добавят концентраты: GH 20 мг\/л/)).toBeVisible()

  // Manual concentration entry must not keep pretending the value came from the bottle.
  await concentration.fill('999')
  await expect(bottleSelect).toHaveValue('')
  await expect(button(page, 'Сохранить как профиль')).toHaveCount(0)

  // Deleting the selected bottle also invalidates a calculated result.
  await bottleSelect.selectOption(saved.id)
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(button(page, 'Сохранить как профиль')).toBeVisible()
  await record(page, 'Магний регрессия').click()
  page.once('dialog', dialog => dialog.accept())
  await bottleForm.getByRole('button', { name: 'Удалить концентрат' }).click()
  await expect(mixer.getByLabel('Магний: сохранённая бутылка')).toHaveCount(0)
  await expect(button(page, 'Сохранить как профиль')).toHaveCount(0)
  await noOverflow(page)
})

test('switching between saved bottles of one axis keeps the new selection at 320px', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/lab/water')
  await context.setOffline(true)
  await page.getByText('Рассчитать воду из концентратов', { exact: true }).click()
  const mixer = page.getByRole('form', { name: 'Рассчитать воду из концентратов' })
  await page.getByText('Мои концентраты', { exact: true }).click()

  await button(page, 'Добавить концентрат').click()
  const bottleForm = page.getByRole('form', { name: 'Мои концентраты' })
  await bottleForm.getByLabel('Название концентрата').fill('Магний А')
  await bottleForm.getByLabel('Точная форма соли').selectOption('MgSO4-7H2O')
  await expect(bottleForm.getByLabel('Точная форма соли')).toHaveValue('MgSO4-7H2O')
  await bottleForm.getByLabel('Масса соли, г').fill('2,463')
  await bottleForm.getByLabel('Объём готового концентрата, мл').fill('1000')
  await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(record(page, 'Магний А')).toBeVisible()

  await button(page, 'Добавить концентрат').click()
  await bottleForm.getByLabel('Название концентрата').fill('Магний Б')
  await bottleForm.getByLabel('Как записан концентрат').selectOption('known')
  await expect(bottleForm.getByLabel('Как записан концентрат')).toHaveValue('known')
  await bottleForm.getByLabel(/Концентрация по оси/).fill('500')
  await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(record(page, 'Магний Б')).toBeVisible()

  const byName = await page.evaluate(key =>
    JSON.parse(localStorage.getItem(key) ?? '[]') as Array<{ id: string; name: string }>, BOTTLES_KEY)
  const bottleA = byName.find(bottle => bottle.name === 'Магний А')!
  const bottleB = byName.find(bottle => bottle.name === 'Магний Б')!

  const bottleSelect = mixer.getByLabel('Магний: сохранённая бутылка')
  const concentration = mixer.getByLabel('Магний: GH концентрата, мг/л CaCO₃')
  await bottleSelect.selectOption(bottleA.id)
  await expect(bottleSelect).toHaveValue(bottleA.id)
  await expect(concentration).toHaveValue(/^1000\./)
  await bottleSelect.selectOption(bottleB.id)
  await expect(bottleSelect).toHaveValue(bottleB.id)
  await expect(concentration).toHaveValue('500')
  const dose = mixer.getByLabel('Магний: доза концентрата, мл')
  await expect(dose).toHaveAccessibleDescription('1 мл этой бутылки на 1 л готовой воды добавляет к жёсткости примерно 0,5 мг/л CaCO₃.')
  await expect(dose).toHaveValue('')
  await page.screenshot({ fullPage: true, path: info.outputPath('concentrate-6-switch-320.png') })

  await mixer.getByLabel('Магний: доза концентрата, мл').fill('40')
  await mixer.getByLabel('GH основы, мг/л CaCO₃').fill('0')
  await mixer.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(page.getByText(/Добавят концентраты: GH 20 мг\/л/)).toBeVisible()
  await expect(button(page, 'Сохранить как профиль')).toBeVisible()

  // Editing the selected bottle B invalidates the calculated mix.
  await record(page, 'Магний Б').click()
  await bottleForm.getByLabel(/Концентрация по оси/).fill('250')
  await bottleForm.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(record(page, 'Магний Б')).toBeVisible()
  await expect(bottleSelect).toHaveValue('')
  await expect(concentration).toHaveValue('')
  await expect(button(page, 'Сохранить как профиль')).toHaveCount(0)
  await expect(page.getByText(/Расчётный итог:/)).toHaveCount(0)

  // Reselecting B uses its new concentration; manual entry returns the selection to manual.
  await bottleSelect.selectOption(bottleB.id)
  await expect(bottleSelect).toHaveValue(bottleB.id)
  await expect(concentration).toHaveValue('250')
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(page.getByText(/Добавят концентраты: GH 10 мг\/л/)).toBeVisible()
  await concentration.fill('999')
  await expect(bottleSelect).toHaveValue('')
  await expect(dose).toHaveAccessibleDescription('')
  await expect(button(page, 'Сохранить как профиль')).toHaveCount(0)

  // Deleting the selected bottle B also invalidates a calculated result.
  await bottleSelect.selectOption(bottleB.id)
  await mixer.getByRole('button', { name: 'Рассчитать смесь' }).click()
  await expect(button(page, 'Сохранить как профиль')).toBeVisible()
  await record(page, 'Магний Б').click()
  page.once('dialog', dialog => dialog.accept())
  await bottleForm.getByRole('button', { name: 'Удалить концентрат' }).click()
  await expect(bottleSelect).toHaveValue('')
  await expect(concentration).toHaveValue('')
  await expect(button(page, 'Сохранить как профиль')).toHaveCount(0)
  await noOverflow(page)
})


test('scientific audit: impossible mass stock cannot be saved', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/lab/water')
  await dismissPrompt(page)
  await page.getByText('Мои концентраты', { exact: true }).click()
  await button(page, 'Добавить концентрат').click()
  const form = page.getByRole('form', { name: 'Мои концентраты' })
  await form.getByLabel('Название концентрата').fill('Синтетический контроль')
  await form.getByLabel('Считать по').selectOption('mass')
  await form.getByLabel('Точная форма соли').selectOption('CaCl2-2H2O')
  await form.getByLabel('Масса соли, г').fill('10')
  await form.getByLabel('Масса готового раствора, г').fill('10')
  await form.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(form.getByRole('alert')).toContainText('меньше массы готового раствора')
  expect(await page.evaluate(key => localStorage.getItem(key), BOTTLES_KEY)).toBeNull()
  await form.getByLabel('Масса соли, г').fill('11')
  await form.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(form.getByRole('alert')).toContainText('меньше массы готового раствора')
  expect(await page.evaluate(key => localStorage.getItem(key), BOTTLES_KEY)).toBeNull()
  await form.getByLabel('Масса соли, г').fill('1')
  await form.getByLabel('Масса готового раствора, г').fill('1000')
  await form.getByRole('button', { name: 'Сохранить концентрат' }).click()
  await expect(record(page, 'Синтетический контроль')).toBeVisible()
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), BOTTLES_KEY)).toMatchObject([
    { name: 'Синтетический контроль', basis: 'mass', massG: 1, finalG: 1000, salt: 'CaCl2-2H2O' },
  ])
  await noOverflow(page)
})

test('scientific audit: volume mixer does not offer contrary hydrate and retains unverified GH', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 740 })
  await page.addInitScript(({key,bottles})=>localStorage.setItem(key,JSON.stringify(bottles)), { key:BOTTLES_KEY,bottles:[
    { id:'ca',name:'Синтетический Ca',axis:'gh',salt:'CaCl2-2H2O',massG:1,finalMl:1000 },
    { id:'mg',name:'Синтетический Mg',axis:'gh',salt:'MgSO4-7H2O',massG:1,finalMl:1000 },
    { id:'unknown',name:'Известная GH',axis:'gh',concentration:500 },
    { id:'alk',name:'Синтетический буфер',axis:'alkalinity',salt:'NaHCO3',massG:1,finalMl:1000 },
  ] })
  await page.goto('/#/lab/water')
  await dismissPrompt(page)
  await page.getByText('Рассчитать воду из концентратов', {exact:true}).click()
  const form=page.getByRole('form',{name:'Рассчитать воду из концентратов'})
  const ca=form.getByLabel('Кальций: сохранённая бутылка'),mg=form.getByLabel('Магний: сохранённая бутылка')
  const ids=(locator:typeof ca)=>locator.locator('option').evaluateAll(options=>options.map(o=>(o as HTMLOptionElement).value))
  expect(await ids(ca)).toEqual(['','ca','unknown'])
  expect(await ids(mg)).toEqual(['','mg','unknown'])
  expect(await ids(form.getByLabel('Буфер: сохранённая бутылка'))).toEqual(['','alk'])
  await ca.selectOption('unknown')
  await expect(form.getByText('Ион (Ca/Mg) не подтверждён; указана только GH.', {exact:true})).toBeVisible()
  await form.getByLabel('Кальций: доза концентрата, мл').fill('20')
  await form.getByLabel('GH основы, мг/л CaCO₃').fill('0')
  await form.getByLabel('Щёлочность основы, мг/л CaCO₃').fill('0')
  await form.getByRole('button',{name:'Рассчитать смесь'}).click()
  await expect(page.getByRole('status').filter({hasText:'Расчётный итог'})).toContainText('GH 10 мг/л CaCO₃')
  await ca.selectOption('ca')
  await expect(form.getByText('Ион (Ca/Mg) не подтверждён; указана только GH.', {exact:true})).toHaveCount(0)
  await noOverflow(page)
})

const legacyMassRaw = JSON.stringify([{id:'legacy',name:'Legacy invalid',axis:'gh',basis:'mass',salt:'CaCl2-2H2O',massG:10,finalG:10}],null,2)+'\n'
test('scientific recovery: refused legacy bottle has exact raw download and separate incomplete backup',async({page,context},info)=>{
  await page.setViewportSize({width:320,height:740})
  await page.goto('/#/lab/water');await dismissPrompt(page)
  await page.evaluate(({key,raw})=>{localStorage.setItem(key,raw);localStorage.setItem('brewmate.sync.v1','SECRET_SENTINEL')},{key:BOTTLES_KEY,raw:legacyMassRaw})
  await page.reload();await dismissPrompt(page)
  await expect(page.getByText('Не удалось прочитать концентраты. Данные не изменены.',{exact:true}).first()).toBeVisible()
  await expect(record(page,'Legacy invalid')).toHaveCount(0)
  await context.setOffline(true)
  // Another tab can have written new raw since the warning appeared: download the current value at click time.
  const late=legacyMassRaw+' '
  await page.evaluate(({key,raw})=>localStorage.setItem(key,raw),{key:BOTTLES_KEY,raw:late})
  const rawDownload=page.waitForEvent('download');await button(page,'Скачать исходные данные концентратов').click()
  const rawFile=await rawDownload;const rawPath=info.outputPath('raw-bottles.txt');await rawFile.saveAs(rawPath)
  expect(await readFile(rawPath,'utf8')).toBe(late)
  await expect(page.getByRole('status').filter({hasText:'не полная резервная копия'})).toBeVisible()
  await noOverflow(page)
  await page.goto('/#/settings');await dismissPrompt(page)
  const fullDownload=page.waitForEvent('download');await backup(page).getByRole('button',{name:'Скачать копию',exact:true}).click()
  const fullFile=await fullDownload;expect(fullFile.suggestedFilename()).toMatch(/concentrates-recovery.*\.txt$/)
  const fullPath=info.outputPath('settings-recovery.txt');await fullFile.saveAs(fullPath);expect(await readFile(fullPath,'utf8')).toBe(late)
  await expect(backup(page).getByRole('status')).toContainText('не полная резервная копия')
  const otherDownload=page.waitForEvent('download');await backup(page).getByRole('button',{name:'Скачать отдельную копию из памяти'}).click()
  const otherFile=await otherDownload;const otherPath=info.outputPath('remaining.json');await otherFile.saveAs(otherPath)
  const other=await readFile(otherPath,'utf8');expect(JSON.parse(other)).not.toHaveProperty('waterConcentrates');expect(other).not.toContain('SECRET_SENTINEL')
  await expect(backup(page).getByRole('status')).toContainText('концентраты')
  expect(await page.evaluate(key=>localStorage.getItem(key),BOTTLES_KEY)).toBe(late)
  // An import of invalid values must fail before any write, even after raw recovery.
  const upload=backup(page).locator('input[type=file]');await upload.setInputFiles({name:'invalid.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({app:'brewmate',version:1,waterConcentrates:JSON.parse(late)}))})
  await expect(backup(page).getByRole('status')).toContainText('Проверь данные концентратов')
  expect(await page.evaluate(key=>localStorage.getItem(key),BOTTLES_KEY)).toBe(late)
})

test('scientific recovery: emergency journal memory backup is not replaced by invalid bottle recovery',async({page,context},info)=>{
  const logKey='brewmate.logs.v1'
  const cup={id:'priority-cup',title:'Synthetic priority cup',method:'v60',doseG:15,waterG:250,tempC:93,steps:[],startedAt:100,durationS:120,createdAt:220,updatedAt:220}
  const logRaw=JSON.stringify([cup])
  await page.addInitScript(({logKey,logRaw,bottleKey,bottleRaw})=>{localStorage.setItem(logKey,logRaw);localStorage.setItem(bottleKey,bottleRaw)},{logKey,logRaw,bottleKey:BOTTLES_KEY,bottleRaw:legacyMassRaw})
  await page.goto('/#/journal');await dismissPrompt(page)
  await expect(page.getByText(cup.title,{exact:true}).first()).toBeVisible()
  await page.goto('/#/settings');await dismissPrompt(page)
  await expect(backup(page)).toBeVisible()
  // Inject only journal-read failures after the App has loaded its healthy in-memory cup.
  await page.evaluate(key=>{
    const original=Storage.prototype.getItem
    Storage.prototype.getItem=function(k:string){if(k===key)throw new DOMException('synthetic journal read failure','SecurityError');return original.call(this,k)}
  },logKey)
  await context.setOffline(true)
  const downloading=page.waitForEvent('download');await backup(page).getByRole('button',{name:'Скачать копию',exact:true}).click()
  const file=await downloading;expect(file.suggestedFilename()).toMatch(/brewmate-memory-.*\.json$/)
  const path=info.outputPath('priority-memory.json');await file.saveAs(path)
  const payload=JSON.parse(await readFile(path,'utf8'));expect(payload.logs).toEqual([expect.objectContaining({id:cup.id,title:cup.title})]);expect(payload).not.toHaveProperty('waterConcentrates')
  await expect(backup(page).getByRole('status')).toContainText('полнота копии не подтверждена')
  await expect(backup(page).getByRole('status')).toContainText('концентраты не включены')
  // The bottle remains independently recoverable, without first resolving the journal fault.
  await page.goto('/#/lab/water');await dismissPrompt(page)
  const rawDownloading=page.waitForEvent('download');await button(page,'Скачать исходные данные концентратов').click()
  const rawFile=await rawDownloading;const rawPath=info.outputPath('priority-bottles.txt');await rawFile.saveAs(rawPath);expect(await readFile(rawPath,'utf8')).toBe(legacyMassRaw)
  expect(await page.evaluate(({logKey,bottleKey})=>({log:localStorage[logKey],bottle:localStorage.getItem(bottleKey)}),{logKey,bottleKey:BOTTLES_KEY})).toEqual({log:logRaw,bottle:legacyMassRaw})
})
