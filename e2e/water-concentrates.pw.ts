import { expect, test, chromium, webkit, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { BOTTLES_KEY } from '../src/water/bottles'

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
