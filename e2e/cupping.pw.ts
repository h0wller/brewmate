import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { openSoloCupping } from '../qa/fixtures/open-solo-cupping'

test.use({ viewport: { width: 390, height: 844 } })

test.beforeEach(async ({ page, request }) => {
  const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
  expect(response.ok()).toBe(true)
  await page.goto('/#/cupping')
})

for (const width of [320, 390]) {
  test(`one cupping entry for classic, CoE and CVA-103/104 at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 780 })
    const start = page.getByRole('region', { name: 'Начать каппинг' })
    await expect(start).toHaveCount(1)
    await expect(start.getByRole('radio')).toHaveCount(4)
    await expect(page.getByRole('button', { name: 'Новый каппинг', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Новая проба CVA', exact: true })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Самостоятельно', exact: true })).toHaveCount(0)
    await openSoloCupping(page, 'sca')
    await expect(page.getByRole('button', { name: 'Создать', exact: true })).toHaveCount(1)
    await expect(start.getByRole('button', { name: 'Настроить комнату' })).toHaveCount(0)
    await openSoloCupping(page, 'coe')
    await expect(page.getByRole('heading', { name: 'Настройка CoE' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Создать', exact: true })).toHaveCount(1)
    await expect(start.getByRole('button', { name: 'Настроить комнату' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Отмена', exact: true }).press('Enter')
    await expect(start.getByRole('button', { name: 'Самостоятельно', exact: true })).toBeFocused()
    for (const [mode, tab] of [['cva-103', 'Описание · SCA-103'], ['cva-104', 'Качество · SCA-104']] as const) {
      await openSoloCupping(page, mode)
      await expect(page.getByRole('button', { name: 'Создать', exact: true })).toHaveCount(0)
      await expect(page.getByRole('group', { name: 'Редактор пробы CVA' })).toHaveCount(1)
      await expect(page.getByRole('group', { name: 'Редактор пробы CVA' })).toBeFocused()
      await expect(page.getByRole('button', { name: tab, exact: true })).toHaveAttribute('aria-pressed', 'true')
    }
    await expect(page.getByRole('button', { name: 'Самостоятельно', exact: true })).toHaveCount(1)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  })
}

test('the cupping title has a visible label that focuses its input', async ({ page }) => {
  await openSoloCupping(page, 'sca')
  const title = page.getByRole('textbox', { name: 'Название', exact: true })
  await expect(title).toBeVisible()
  await page.getByText('Название', { exact: true }).click()
  await expect(title).toBeFocused()
})

test('the selected cupping form is exposed and can be changed with the keyboard', async ({ page }) => {
  const start = page.getByRole('region', { name: 'Начать каппинг' })
  const sca = start.getByRole('radio', { name: 'Классический SCA', exact: true })
  const coe = start.getByRole('radio', { name: 'CoE', exact: true })
  await sca.press('Space')
  await expect(sca).toBeChecked()
  await expect(coe).not.toBeChecked()
  await coe.press('Space')
  await expect(coe).toBeFocused()
  await expect(sca).not.toBeChecked()
  await expect(coe).toBeChecked()
  await start.getByRole('button', { name: 'Самостоятельно', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { name: 'Настройка CoE' })).toBeFocused()

  await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /· COE$/ })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: /· COE$/ })).toBeVisible()
})

test('CVA saves modern descriptive and affective assessments offline without changing classic sessions', async ({ context, page }) => {
  await openSoloCupping(page, 'sca')
  await page.setViewportSize({ width: 320, height: 780 })
  await context.setOffline(true)
  await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
  await expect(page.getByRole('heading', { level: 1, name: /· SCA$/ })).toBeVisible()
  await page.getByRole('button', { name: '← Каппинги' }).click()
  const classicBefore = await page.evaluate(() => localStorage.getItem('brewmate.cupping.v1'))
  expect(JSON.parse(classicBefore ?? '[]')).toHaveLength(1)
  await openSoloCupping(page)
  await page.getByRole('textbox', { name: 'Название пробы', exact: true }).fill('Кения CVA')
  await page.getByText('Аромат сухой и заваренной пробы · 0/5', { exact: true }).click()
  await page.locator('.cva-descriptor-group').first().locator('.cva-specific-notes > summary').click()
  await page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе', exact: true }).selectOption('0')
  await page.getByRole('textbox', { name: 'Дескрипторы: Аромат сухого кофе', exact: true }).fill('Чёрная смородина')
  await page.getByRole('button', { name: 'Качество · SCA-104', exact: true }).press('Enter')
  const scales = page.getByRole('combobox', { name: /^Качество:/ })
  await expect(scales).toHaveCount(8)
  for (const scale of await scales.all()) await scale.selectOption('5')
  await expect(page.getByText(/Итог пока не рассчитан/)).toBeVisible()
  await page.getByRole('checkbox', { name: 'Я проверил все пять чашек' }).check()
  await expect(page.getByText('Итог SCA-104: 79')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Сохранить пробу CVA' })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('brewmate.cva.103-104.v1'))).toBeNull()
  await page.getByRole('button', { name: 'Сохранить пробу CVA' }).press('Enter')
  await expect(page.getByRole('status').filter({ hasText: 'Проба сохранена в этом браузере.' })).toBeVisible()
  await context.setOffline(false)
  await page.reload()
  await page.getByRole('button', { name: 'Кения CVA', exact: true }).click()
  await page.getByText('Аромат сухой и заваренной пробы · 0/5', { exact: true }).click()
  await page.locator('.cva-descriptor-group').first().locator('.cva-specific-notes > summary').click()
  await expect(page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе', exact: true })).toHaveValue('0')
  await expect(page.getByRole('textbox', { name: 'Дескрипторы: Аромат сухого кофе', exact: true })).toHaveValue('Чёрная смородина')
  await page.getByRole('button', { name: 'Качество · SCA-104', exact: true }).press('Enter')
  await expect(page.getByText('Итог SCA-104: 79')).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('brewmate.cupping.v1'))).toBe(classicBefore)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('CVA never overwrites distinct concurrent probes or ambiguous stored IDs', async ({ context, page }) => {
  const key = 'brewmate.cva.103-104.v1'
  const other = await context.newPage()
  await other.goto('/#/cupping')
  for (const [tab, title] of [[page, 'Первая'], [other, 'Вторая']] as const) {
    await openSoloCupping(tab)
    await tab.getByRole('textbox', { name: 'Название пробы' }).fill(title)
  }
  await Promise.all([page, other].map(tab => tab.getByRole('button', { name: 'Сохранить пробу CVA' }).click()))
  for (const tab of [page, other]) await expect(tab.getByText('Проба сохранена в этом браузере.')).toBeVisible()
  const records = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)
  expect(records.map((x: { name: string }) => x.name).sort()).toEqual(['Вторая', 'Первая'])
  const ambiguous = JSON.stringify([records[0], records[0]])
  await page.evaluate(([k, raw]) => localStorage.setItem(k, raw), [key, ambiguous])
  await page.reload()
  await expect(page.getByRole('alert').filter({ hasText: 'Сохранённые пробы CVA' })).toBeVisible()
  await openSoloCupping(page)
  await page.getByRole('textbox', { name: 'Название пробы' }).fill('Не перезаписать')
  await expect(page.getByRole('button', { name: 'Сохранить пробу CVA' })).toBeDisabled()
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(ambiguous)
})

test('CVA downloads only the saved probe offline without rewriting data', async ({ context, page }) => {
  await openSoloCupping(page, 'sca')
  const snapshot = () => page.evaluate(() => ({
    cva: localStorage.getItem('brewmate.cva.103-104.v1'),
    classic: localStorage.getItem('brewmate.cupping.v1'),
  }))
  await page.setViewportSize({ width: 320, height: 780 })
  await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
  await page.getByRole('button', { name: '← Каппинги' }).click()
  expect((await snapshot()).classic).not.toBeNull()
  await context.setOffline(true)

  await openSoloCupping(page)
  const name = page.getByRole('textbox', { name: 'Название пробы', exact: true })
  const downloadButton = page.getByRole('button', { name: 'Скачать пробу CVA (JSON)', exact: true })
  await name.fill('Кения для экспорта')
  await expect(downloadButton).toBeDisabled()
  await page.getByText('Аромат сухой и заваренной пробы · 0/5', { exact: true }).click()
  await page.locator('.cva-descriptor-group').first().locator('.cva-specific-notes > summary').click()
  await page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе' }).selectOption('0')
  await page.getByRole('textbox', { name: 'Дескрипторы: Аромат сухого кофе' }).fill('Смородина')
  await page.getByRole('button', { name: 'Сохранить пробу CVA' }).press('Enter')
  await expect(downloadButton).toBeEnabled()
  const before = await snapshot()
  const [record] = JSON.parse(before.cva ?? '[]')
  expect(record.name).toBe('Кения для экспорта')
  expect(record.intensity.slice(0, 2)).toEqual([0, null])

  const [file] = await Promise.all([page.waitForEvent('download'), downloadButton.press('Enter')])
  expect(file.suggestedFilename()).toBe('brewmate-cva-probe.json')
  const path = await file.path()
  expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
    format: 'brewmate-cva-probe',
    version: 1,
    standards: ['SCA-103-2024', 'SCA-104-2024'],
    record,
    calculatedAffectiveScore: null,
  })
  expect(await snapshot()).toEqual(before)
  await name.fill('Несохранённое название')
  await expect(downloadButton).toBeDisabled()
  expect(await snapshot()).toEqual(before)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})

test('CVA refuses to download an open probe changed elsewhere', async ({ context, page }) => {
  const other = await context.newPage()
  await other.goto('/#/cupping')
  await openSoloCupping(page)
  await page.getByRole('textbox', { name: 'Название пробы' }).fill('Старая версия')
  await page.getByRole('button', { name: 'Сохранить пробу CVA' }).click()
  await expect(page.getByText('Проба сохранена в этом браузере.')).toBeVisible()
  await other.reload()
  await other.getByRole('button', { name: 'Старая версия', exact: true }).click()
  await other.getByRole('textbox', { name: 'Название пробы' }).fill('Новая версия')
  await other.getByRole('button', { name: 'Сохранить пробу CVA' }).click()
  await expect(other.getByText('Проба сохранена в этом браузере.')).toBeVisible()

  const downloads: string[] = []
  page.on('download', file => { downloads.push(file.suggestedFilename()) })
  await page.getByRole('button', { name: 'Скачать пробу CVA (JSON)', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Обновите страницу перед выгрузкой.' })).toBeVisible()
  expect(downloads).toEqual([])
})

test.describe('CVA draft recovery', () => {
  test.use({ viewport: { width: 320, height: 780 } })

  test('CVA retains an unfinished assessment across in-app navigation', async ({ context, page }) => {
    await openSoloCupping(page, 'sca')
    await page.setViewportSize({ width: 320, height: 780 })
    await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
    await page.getByRole('button', { name: '← Каппинги' }).click()
    const snapshot = () => page.evaluate(() => ({
      cva: localStorage.getItem('brewmate.cva.103-104.v1'),
      classic: localStorage.getItem('brewmate.cupping.v1'),
    }))
    const before = await snapshot()
    expect(before.classic).not.toBeNull()
    await context.setOffline(true)
    await openSoloCupping(page)
    const name = page.getByRole('textbox', { name: 'Название пробы', exact: true })
    await name.fill('Незавершённая проба')
    await page.getByText('Аромат сухой и заваренной пробы · 0/5', { exact: true }).click()
    await page.locator('.cva-descriptor-group').first().locator('.cva-specific-notes > summary').click()
    await page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе' }).selectOption('0')
    await page.getByRole('textbox', { name: 'Заметки к описанию' }).fill('Синтетическая заметка')
    const nav = page.getByRole('navigation', { name: 'Основная навигация' })
    await nav.getByRole('button', { name: 'Журнал', exact: true }).press('Enter')
    await expect(page).toHaveURL(/#\/journal$/)
    await nav.getByRole('button', { name: 'Лаборатория', exact: true }).press('Enter')
    await page.getByRole('button', { name: 'Каппинг', exact: true }).press('Enter')
    await expect(name).toHaveValue('Незавершённая проба')
    await expect(page.getByRole('textbox', { name: 'Заметки к описанию' })).toHaveValue('Синтетическая заметка')
    await page.getByText('Аромат сухой и заваренной пробы · 0/5', { exact: true }).click()
    await expect(page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе', exact: true })).toHaveValue('0')
    expect(await snapshot()).toEqual(before)
  })

  test('CVA stale edit refuses write then reopens the fresh record without reload', async ({ context, page }) => {
    const key = 'brewmate.cva.103-104.v1'
    const snapshot = () => page.evaluate(k => localStorage.getItem(k), key)
    const name = (tab: typeof page) => tab.getByRole('textbox', { name: 'Название пробы', exact: true })
    const save = (tab: typeof page) => tab.getByRole('button', { name: 'Сохранить пробу CVA' })
    await page.setViewportSize({ width: 320, height: 780 })
    await openSoloCupping(page)
    await name(page).fill('Исходная')
    await save(page).click()
    await expect(page.getByText('Проба сохранена в этом браузере.')).toBeVisible()
    const other = await context.newPage()
    await other.goto('/#/cupping')
    await other.getByRole('button', { name: 'Исходная', exact: true }).click()
    await name(other).fill('Свежая')
    await save(other).click()
    await expect(other.getByText('Проба сохранена в этом браузере.')).toBeVisible()
    const fresh = await snapshot()
    expect(JSON.parse(fresh ?? '[]')).toHaveLength(1)
    await name(page).fill('Устаревшая правка')
    await save(page).click()
    await expect(page.getByText('Проба изменилась в другой вкладке. Ваши правки не записаны.', { exact: true })).toBeVisible()
    await expect(name(page)).toHaveValue('Устаревшая правка')
    expect(await snapshot()).toBe(fresh)
    const storedProbe = page.getByRole('list', { name: 'Сохранённые пробы CVA' }).getByRole('button')
    page.once('dialog', dialog => dialog.dismiss())
    await storedProbe.click()
    await expect(name(page)).toHaveValue('Устаревшая правка')
    expect(await snapshot()).toBe(fresh)
    // A real second tab saves again while the first tab awaits confirmation.
    const acceptAfterOtherSave = page.waitForEvent('dialog').then(async dialog => {
      try {
        await name(other).fill('Свежая после подтверждения')
        await save(other).click()
        await expect(other.getByText('Проба сохранена в этом браузере.')).toBeVisible()
        await expect.poll(() => other.evaluate(key =>
          JSON.parse(localStorage.getItem(key) ?? '[]').map((record: { name: string }) => record.name),
        key)).toEqual(['Свежая после подтверждения'])
      } finally { await dialog.accept() }
    })
    await Promise.all([storedProbe.click(), acceptAfterOtherSave])
    await expect(name(page)).toHaveValue('Свежая после подтверждения')
    await name(page).fill('Повторная правка')
    await save(page).click()
    await expect(page.getByText('Проба сохранена в этом браузере.')).toBeVisible()
    const records = JSON.parse((await snapshot()) ?? '[]')
    expect(records).toHaveLength(1)
    expect(records[0].name).toBe('Повторная правка')
    expect(records[0].id).toBe(JSON.parse(fresh ?? '[]')[0].id)
  })

  test('CVA draft survives opening a classic session and returning', async ({ context, page }) => {
    await openSoloCupping(page, 'sca')
    await page.getByRole('textbox', { name: 'Название', exact: true }).fill('QA classic control')
    await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
    await page.getByRole('button', { name: '← Каппинги' }).click()
    const snapshot = () => page.evaluate(() => ({
      cva: localStorage.getItem('brewmate.cva.103-104.v1'),
      classic: localStorage.getItem('brewmate.cupping.v1'),
    }))
    const before = await snapshot()
    expect(before.classic).not.toBeNull()
    await context.setOffline(true)
    await openSoloCupping(page)
    const name = page.getByRole('textbox', { name: 'Название пробы', exact: true })
    await name.fill('QA CVA unfinished')
    await page.getByRole('textbox', { name: 'Заметки к описанию' }).fill('QA note')
    await page.getByText('QA classic control', { exact: true }).click()
    await expect(page.getByRole('heading', { level: 1, name: /QA classic control/ })).toBeVisible()
    await page.getByRole('button', { name: '← Каппинги' }).click()
    expect(await snapshot()).toEqual(before)
    await expect(name).toHaveValue('QA CVA unfinished')
    await expect(page.getByRole('textbox', { name: 'Заметки к описанию' })).toHaveValue('QA note')
  })

  test('CVA keeps its draft when the storage read or save lock fails', async ({ page }) => {
    const key = 'brewmate.cva.103-104.v1'
    await openSoloCupping(page)
    const name = page.getByRole('textbox', { name: 'Название пробы', exact: true })
    await name.fill('Сохранить позже')
    const save = page.getByRole('button', { name: 'Сохранить пробу CVA', exact: true })
    const before = await page.evaluate(key => localStorage.getItem(key), key)
    await page.evaluate(key => {
      const original = Storage.prototype.getItem
      Storage.prototype.getItem = function(item) {
        if (item === key) throw new DOMException('Synthetic refused read', 'SecurityError')
        return original.call(this, item)
      }
      Object.assign(window, { restoreCvaRead: () => { Storage.prototype.getItem = original } })
    }, key)
    await save.click()
    await expect(page.getByText('Сохранить не удалось. Введённые данные остались на экране.', { exact: true })).toBeVisible()
    await expect(name).toHaveValue('Сохранить позже')
    await page.evaluate(() => (window as unknown as { restoreCvaRead: () => void }).restoreCvaRead())
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(before)
    await page.evaluate(() => {
      const locks = navigator.locks
      const original = locks.request
      Object.defineProperty(locks, 'request', {
        configurable: true, value: () => Promise.reject(new Error('Synthetic refused lock')),
      })
      Object.assign(window, { restoreCvaLock: () => Object.defineProperty(locks, 'request', { configurable: true, value: original }) })
    })
    await name.fill('Черновик после ошибки')
    await save.click()
    await expect(page.getByText('Сохранить не удалось. Введённые данные остались на экране.', { exact: true })).toBeVisible()
    await expect(name).toHaveValue('Черновик после ошибки')
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(before)
    await page.evaluate(() => (window as unknown as { restoreCvaLock: () => void }).restoreCvaLock())
    await save.click()
    await expect(page.getByText('Проба сохранена в этом браузере.', { exact: true })).toBeVisible()
  })
})

test('cupping methods are distinguished before and after saving without rewriting the session', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 })
  const scaHelp = /на основе протокола SCA 2004 года.*не CVA/
  const coeHelp = /не является официальной оценкой Cup of Excellence/
  await openSoloCupping(page, 'sca')
  await expect(page.getByRole('note')).toHaveText(scaHelp)
  await openSoloCupping(page, 'coe')
  await expect(page.getByRole('note')).toHaveText(coeHelp)
  await openSoloCupping(page, 'sca')
  await expect(page.getByRole('note')).toHaveText(scaHelp)

  await page.getByRole('textbox', { name: 'Название', exact: true }).fill('Сверка SCA')
  await page.getByRole('button', { name: 'Создать', exact: true }).press('Enter')
  await expect(page.getByRole('note')).toHaveText(scaHelp)
  await expect(page.getByText(/Заполнено: оценки 0\/7/)).toBeVisible()

  const key = 'brewmate.cupping.v1'
  const original = await page.evaluate(key => localStorage.getItem(key), key)
  expect(original).toBeTruthy()
  await page.reload()
  await expect(page.getByRole('note')).toHaveText(scaHelp)
  await page.getByRole('button', { name: /Каппинги/ }).press('Enter')
  await expect(page.getByText('Сверка SCA', { exact: true })).toBeVisible()
  await expect(page.getByRole('note')).toHaveText(scaHelp)
  await expect(page.getByText(/нет оценённых лотов/)).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(original)
})

test('CVA-103 shows sensory examples, enforces limits and restores choices offline', async ({ context, page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await context.setOffline(true)
  await openSoloCupping(page)
  await page.getByRole('textbox', { name: 'Название пробы', exact: true }).fill('Подсказки CVA')
  await page.getByText('Аромат сухой и заваренной пробы · 0/5', { exact: true }).click()
  const berry = page.getByRole('checkbox', { name: 'Ягоды', exact: true })
  await expect(berry).toHaveAccessibleDescription('Смородина, малина')
  await berry.focus()
  await berry.press('Space')
  await expect(berry).toBeChecked()
  for (const name of ['Цветочный', 'Фруктовый', 'Сухофрукты', 'Цитрусы']) {
    await page.getByRole('checkbox', { name, exact: true }).check()
  }
  await expect(page.getByText('Выбрано 5 из 5. Чтобы отметить другое, снимите одну отметку.')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: 'Ферментированный', exact: true })).toBeDisabled()
  await berry.uncheck()
  await expect(page.getByRole('checkbox', { name: 'Ферментированный', exact: true })).toBeEnabled()
  await berry.check()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  expect(await page.evaluate(() => localStorage.getItem('brewmate.cva.103-104.v1'))).toBeNull()
  if (process.env.BREWMATE_CVA_SCREENSHOT && test.info().project.name === 'chromium') {
    await page.getByText('Аромат сухой и заваренной пробы · 5/5', { exact: true }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: process.env.BREWMATE_CVA_SCREENSHOT })
  }
  await page.getByRole('button', { name: 'Сохранить пробу CVA' }).click()
  await expect(page.getByRole('status').filter({ hasText: 'Проба сохранена в этом браузере.' })).toBeVisible()
  await context.setOffline(false)
  await page.reload()
  await page.getByRole('button', { name: 'Подсказки CVA', exact: true }).click()
  await page.getByText('Аромат сухой и заваренной пробы · 5/5', { exact: true }).click()
  await expect(berry).toBeChecked()
  await page.getByText('Вкус и послевкусие · 0/5 · 0/2', { exact: true }).click()
  const choices = page.getByRole('checkbox', { name: 'Ягоды', exact: true })
  await expect(choices).toHaveCount(2)
  await expect(choices.nth(1)).not.toBeChecked()
})

for (const width of [320, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`CVA-103 single sensory pass preserves existing records at ${width}px / ${theme}`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 })
      const key = 'brewmate.cva.103-104.v1'
      const original = {
        id: 'existing-cva', name: 'Сохранённая проба',
        intensity: [0, 8, 7, 6, 9, 10, 15],
        descriptors: ['Смородина', 'Жасмин', 'Чай', 'Шоколад', 'Яблочная', 'Мёд', 'Шелковистая'],
        tags: [['Ягоды'], ['Какао'], ['Кислый'], ['Гладкая']],
        roast: 'Светлая', quality: Array(8).fill(5), uneven: Array(5).fill(false),
        defective: Array(5).fill(false), defect: '', reviewed: true,
        descriptiveNotes: 'Существующая заметка', affectiveNotes: 'Существующее качество',
        futureField: { keep: true },
      }
      await page.evaluate(({ key, original }) => localStorage.setItem(key, JSON.stringify([original])), { key, original })
      await page.reload()
      await page.getByRole('button', { name: original.name, exact: true }).click()
      await page.locator('html[data-bmux]').evaluate((root, theme) => root.setAttribute('data-theme', theme), theme)
      expect(await page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--bmux-bg').trim().toUpperCase())).toBe(theme === 'light' ? '#F7F6F2' : '#141B17')
      await context.setOffline(true)
      const form = page.getByRole('group', { name: 'Редактор пробы CVA' })
      const panels = form.locator('.cva-descriptive > details')
      await expect(panels).toHaveCount(5)
      await expect(form.locator('.cva-descriptive select')).toHaveCount(7)
      await expect(form.getByText('Что вы почувствовали?', { exact: true })).toHaveCount(0)
      expect((await form.getByRole('textbox', { name: 'Заметки к описанию', exact: true }).boundingBox())?.height).toBeGreaterThanOrEqual(80)
      const names = ['Аромат сухого кофе', 'Аромат напитка', 'Вкус', 'Послевкусие', 'Кислотность', 'Сладость', 'Тактильность']
      const sections = [[0, 1], [2, 3], [4], [5], [6]]
      const tagGroups = [[0], [1, 2], [], [], [3]]
      const legends = ['Ароматические дескрипторы', 'Ароматические дескрипторы', 'Основные вкусы', 'Дескрипторы текстуры']
      for (let i = 0; i < sections.length; i++) {
        const panel = panels.nth(i)
        const summary = panel.locator(':scope > summary')
        expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        await summary.press('Enter')
        await expect(panel).toHaveAttribute('open', '')
        for (const index of sections[i]) {
          const scale = panel.getByRole('combobox', { name: 'Интенсивность: ' + names[index], exact: true })
          await expect(scale).toHaveValue(String(original.intensity[index]))
          expect((await scale.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        }
        if (tagGroups[i].length) {
          await expect(panel.getByRole('textbox')).toHaveCount(0)
          for (const groupIndex of tagGroups[i]) {
            const group = panel.getByRole('group', { name: legends[groupIndex], exact: true })
            await expect(group.getByRole('checkbox', { name: original.tags[groupIndex][0], exact: true })).toBeChecked()
          }
          const notes = panel.locator('.cva-specific-notes > summary')
          await expect(notes).toContainText('есть записи')
          await notes.press('Space')
          for (const index of sections[i]) {
            await expect(panel.getByRole('textbox', { name: 'Дескрипторы: ' + names[index], exact: true })).toHaveValue(original.descriptors[index])
          }
          await notes.press('Enter')
          await expect(panel.getByRole('textbox')).toHaveCount(0)
        } else {
          await expect(panel.getByRole('checkbox')).toHaveCount(0)
          await expect(panel.getByRole('textbox', { name: 'Дескрипторы: ' + names[sections[i][0]], exact: true })).toHaveValue(original.descriptors[sections[i][0]])
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        await summary.press('Space')
      }
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)).toEqual([original])
      const aroma = panels.first()
      await aroma.locator(':scope > summary').click()
      const accents = await aroma.locator('.cva-descriptor-choice').evaluateAll(chips => {
        const luminance = (rgb: string) => {
          const values = rgb.match(/\d+(?:\.\d+)?/g)?.slice(0, 3).map(Number) ?? []
          if (values.length !== 3) throw new Error('Unsupported computed color: ' + rgb)
          const [red, green, blue] = values.map(value => {
            const srgb = value / 255
            return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4
          })
          return 0.2126 * red + 0.7152 * green + 0.0722 * blue
        }
        return chips.map(chip => {
          const style = getComputedStyle(chip)
          const color = style.borderInlineStartColor
          const ink = luminance(color)
          const panel = luminance(style.backgroundColor)
          return { tone: chip.getAttribute('data-tone'), color, ratio: (Math.max(ink, panel) + 0.05) / (Math.min(ink, panel) + 0.05) }
        })
      })
      expect(accents).toHaveLength(20)
      for (const { tone, ratio } of accents) expect(ratio, tone ?? 'missing tone').toBeGreaterThanOrEqual(3)
      expect(accents.find(chip => chip.tone === 'papery-musty')?.color)
        .not.toBe(accents.find(chip => chip.tone === 'chemical')?.color)
      const floral = aroma.getByRole('checkbox', { name: 'Цветочный', exact: true })
      await floral.check()
      await expect(floral).toBeChecked()
      await expect(aroma.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе', exact: true })).toHaveValue('0')
      await aroma.locator('.cva-specific-notes > summary').click()
      await expect(aroma.getByRole('textbox', { name: 'Дескрипторы: Аромат сухого кофе', exact: true })).toHaveValue(original.descriptors[0])
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)).toEqual([original])
      await page.getByRole('button', { name: 'Качество · SCA-104', exact: true }).click()
      await expect(page.getByText('Итог SCA-104: 79', { exact: true })).toBeVisible()
      await page.getByRole('button', { name: 'Сохранить пробу CVA', exact: true }).click()
      await expect(page.getByText('Проба сохранена в этом браузере.', { exact: true })).toBeVisible()
      const expected = { ...original, tags: [['Ягоды', 'Цветочный'], ...original.tags.slice(1)] }
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)).toEqual([expected])
      await context.setOffline(false)
      await page.reload()
      await page.getByRole('button', { name: original.name, exact: true }).click()
      await page.locator('.cva-descriptor-group').first().locator(':scope > summary').click()
      await expect(page.getByRole('checkbox', { name: 'Цветочный', exact: true })).toBeChecked()
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)).toEqual([expected])
    })

    test(`CVA-103 new probe completes all sensory sections at ${width}px / ${theme}`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: 844 })
      await openSoloCupping(page)
      await page.locator('html[data-bmux]').evaluate((root, theme) => root.setAttribute('data-theme', theme), theme)
      expect(await page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--bmux-bg').trim().toUpperCase())).toBe(theme === 'light' ? '#F7F6F2' : '#141B17')
      await context.setOffline(true)
      const form = page.getByRole('group', { name: 'Редактор пробы CVA' })
      const key = 'brewmate.cva.103-104.v1'
      await form.getByRole('textbox', { name: 'Название пробы', exact: true }).fill('Синтетическая новая проба')
      await form.getByRole('textbox', { name: 'Степень обжарки', exact: true }).fill('Светлая')
      const panels = form.locator('.cva-descriptive > details')
      await expect(panels).toHaveCount(5)
      const names = ['Аромат сухого кофе', 'Аромат напитка', 'Вкус', 'Послевкусие', 'Кислотность', 'Сладость', 'Тактильность']
      const sections = [[0, 1], [2, 3], [4], [5], [6]]
      const intensity = [0, 2, 4, 6, 8, 10, 15]
      const descriptors = ['Смородина', 'Жасмин', 'Чай', 'Шоколад', 'Яблочная', 'Мёд', 'Шелковистая']
      const tags = [['Ягоды'], ['Какао'], ['Кислый', 'Сладкий'], ['Гладкая']]
      for (let i = 0; i < sections.length; i++) {
        const panel = panels.nth(i)
        await panel.locator(':scope > summary').click()
        for (const index of sections[i]) {
          await panel.getByRole('combobox', { name: 'Интенсивность: ' + names[index], exact: true }).selectOption(String(intensity[index]))
        }
        if (i === 0 || i === 1 || i === 4) {
          if (i === 0) await panel.getByRole('checkbox', { name: tags[0][0], exact: true }).check()
          if (i === 1) {
            const aroma = panel.getByRole('group', { name: 'Ароматические дескрипторы', exact: true })
            await aroma.getByRole('checkbox', { name: tags[1][0], exact: true }).check()
            const tastes = panel.getByRole('group', { name: 'Основные вкусы', exact: true })
            for (const taste of tags[2]) await tastes.getByRole('checkbox', { name: taste, exact: true }).check()
            await expect(tastes.getByRole('checkbox', { name: 'Горький', exact: true })).toBeDisabled()
          }
          if (i === 4) await panel.getByRole('checkbox', { name: tags[3][0], exact: true }).check()
          await panel.locator('.cva-specific-notes > summary').click()
        } else {
          await expect(panel.getByRole('checkbox')).toHaveCount(0)
        }
        for (const index of sections[i]) {
          await panel.getByRole('textbox', { name: 'Дескрипторы: ' + names[index], exact: true }).fill(descriptors[index])
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
        await panel.locator(':scope > summary').click()
      }
      await form.getByRole('textbox', { name: 'Заметки к описанию', exact: true }).fill('Синтетическая заметка')
      expect(await page.evaluate(key => localStorage.getItem(key), key)).toBeNull()
      await form.getByRole('button', { name: 'Сохранить пробу CVA', exact: true }).click()
      await expect(page.getByRole('status').filter({ hasText: 'Проба сохранена в этом браузере.' })).toBeVisible()
      const expected = { name: 'Синтетическая новая проба', roast: 'Светлая', intensity, descriptors, tags, descriptiveNotes: 'Синтетическая заметка' }
      const saved = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)
      expect(saved).toHaveLength(1)
      expect(saved[0]).toMatchObject(expected)
      await context.setOffline(false)
      await page.reload()
      await page.getByRole('button', { name: expected.name, exact: true }).click()
      for (let i = 0; i < sections.length; i++) {
        const panel = panels.nth(i)
        await panel.locator(':scope > summary').click()
        if (i === 0 || i === 1 || i === 4) await panel.locator('.cva-specific-notes > summary').click()
        for (const index of sections[i]) {
          await expect(panel.getByRole('combobox', { name: 'Интенсивность: ' + names[index], exact: true })).toHaveValue(String(intensity[index]))
          await expect(panel.getByRole('textbox', { name: 'Дескрипторы: ' + names[index], exact: true })).toHaveValue(descriptors[index])
        }
        if (i === 0) await expect(panel.getByRole('checkbox', { name: tags[0][0], exact: true })).toBeChecked()
        if (i === 1) {
          await expect(panel.getByRole('group', { name: 'Ароматические дескрипторы', exact: true }).getByRole('checkbox', { name: tags[1][0], exact: true })).toBeChecked()
          for (const taste of tags[2]) await expect(panel.getByRole('group', { name: 'Основные вкусы', exact: true }).getByRole('checkbox', { name: taste, exact: true })).toBeChecked()
        }
        if (i === 4) await expect(panel.getByRole('checkbox', { name: tags[3][0], exact: true })).toBeChecked()
        await panel.locator(':scope > summary').click()
      }
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)).toEqual(saved)
    })

    test(`CVA-103 companion button stays clear of the CVA editor at ${width}px / ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 })
      await page.locator('html[data-bmux]').evaluate((root, theme) => root.setAttribute('data-theme', theme), theme)
      expect(await page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--bmux-bg').trim().toUpperCase())).toBe(theme === 'light' ? '#F7F6F2' : '#141B17')
      await openSoloCupping(page)
      const notice = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
      // The global offline-ready notice can cover the bottom of the viewport; dismiss it through its UI if shown.
      await notice.waitFor({ state: 'visible', timeout: 2_000 }).catch(() => undefined)
      if (await notice.isVisible()) {
        await notice.getByRole('button', { name: 'Понятно', exact: true }).click()
        await expect(notice).toHaveCount(0)
      }
      const form = page.getByRole('group', { name: 'Редактор пробы CVA' })
      const panels = form.locator('.cva-descriptive > details')
      await expect(panels).toHaveCount(5)
      await panels.nth(3).locator(':scope > summary').click()
      const select = form.getByRole('combobox', { name: 'Интенсивность: Сладость', exact: true })
      const fab = page.locator('.companion-fab')
      await select.scrollIntoViewIfNeeded()
      const fabBox = await fab.boundingBox()
      const tabsBox = await page.locator('.tabs').boundingBox()
      expect(fabBox && tabsBox).toBeTruthy()
      expect(Math.max(0, Math.min(fabBox!.y + fabBox!.height, tabsBox!.y + tabsBox!.height) - Math.max(fabBox!.y, tabsBox!.y))).toBe(0)
      for (const targetTop of [700, 715, 730, 745]) {
        const before = await select.boundingBox()
        await page.evaluate(delta => scrollBy(0, delta), before!.y - targetTop)
        const s = await select.boundingBox()
        const f = await fab.boundingBox()
        expect(s && f).toBeTruthy()
        const overlapX = Math.max(0, Math.min(s!.x + s!.width, f!.x + f!.width) - Math.max(s!.x, f!.x))
        const overlapY = Math.max(0, Math.min(s!.y + s!.height, f!.y + f!.height) - Math.max(s!.y, f!.y))
        expect(overlapX * overlapY, `companion covers sweetness scale at top ${targetTop}`).toBe(0)
        const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.tagName, { x: s!.x + s!.width - 10, y: s!.y + s!.height / 2 })
        expect(hit).toBe('SELECT')
      }
      await fab.scrollIntoViewIfNeeded()
      const docked = await fab.boundingBox()
      const tabsAfter = await page.locator('.tabs').boundingBox()
      expect(docked && tabsAfter).toBeTruthy()
      expect(Math.max(0, Math.min(docked!.y + docked!.height, tabsAfter!.y + tabsAfter!.height) - Math.max(docked!.y, tabsAfter!.y))).toBe(0)
      const icon = await fab.locator('svg').boundingBox()
      expect(icon && docked).toBeTruthy()
      expect(Math.abs(icon!.x + icon!.width / 2 - (docked!.x + docked!.width / 2))).toBeLessThanOrEqual(1)
      expect(Math.abs(icon!.y + icon!.height / 2 - (docked!.y + docked!.height / 2))).toBeLessThanOrEqual(1)
      const panel = page.locator('.companion-panel')
      await fab.click()
      await expect(panel).toBeVisible()
      await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
      await expect(panel).toHaveCount(0)
      await fab.focus()
      await page.keyboard.press('Enter')
      await expect(fab).toHaveAttribute('aria-expanded', 'true')
      await expect(panel).toBeVisible()
      await page.getByRole('button', { name: 'Закрыть', exact: true }).click()
      await expect(panel).toHaveCount(0)
    })
  }
}

test('CVA five cups keep separate flags, explicit review and original score after reload', async ({ context, page }) => {
  await page.setViewportSize({ width: 320, height: 844 })
  const key = 'brewmate.cva.103-104.v1'
  await openSoloCupping(page)
  await page.getByRole('textbox', { name: 'Название пробы', exact: true }).fill('Синтетические пять чашек')
  const quality = page.getByRole('button', { name: 'Качество · SCA-104', exact: true })
  await quality.click()
  for (const scale of await page.getByRole('combobox', { name: /^Качество:/ }).all()) {
    expect((await scale.boundingBox())?.height).toBeGreaterThanOrEqual(44)
    await scale.selectOption('5')
  }
  const review = page.getByRole('group', { name: 'Проверка пяти чашек', exact: true })
  const choose = (n: number) => review.getByRole('button', { name: new RegExp('^Чашка ' + n + ':') })
  const selected = (n: number) => review.getByRole('group', { name: 'Чашка ' + n, exact: true })
  const checked = review.getByRole('checkbox', { name: 'Я проверил все пять чашек', exact: true })
  await expect(review.getByRole('button', { name: /^Чашка / })).toHaveCount(5)
  await expect(review.getByRole('checkbox', { name: 'Неоднородная', exact: true })).toHaveCount(1)
  await expect(choose(1)).toHaveAttribute('aria-pressed', 'true')
  await checked.check()
  await expect(page.getByText('Итог SCA-104: 79', { exact: true })).toBeVisible()

  await choose(2).press('Space')
  await expect(choose(2)).toBeFocused()
  await expect(choose(2)).toHaveAttribute('aria-pressed', 'true')
  await expect(checked).toBeChecked()
  await selected(2).getByRole('checkbox', { name: 'Неоднородная', exact: true }).check()
  await expect(checked).not.toBeChecked()
  await expect(review.getByRole('button', { name: 'Чашка 2: отличается', exact: true })).toBeVisible()

  await choose(4).click()
  await selected(4).getByRole('checkbox', { name: 'С дефектом', exact: true }).check()
  await review.getByRole('combobox', { name: 'Тип дефекта для пробы', exact: true }).selectOption('phenolic')
  await checked.check()
  await expect(page.getByText(/Итог пока не рассчитан/)).toBeVisible()
  await selected(4).getByRole('checkbox', { name: 'Неоднородная', exact: true }).check()
  await expect(checked).not.toBeChecked()
  await checked.check()
  await expect(page.getByText('Итог SCA-104: 71', { exact: true })).toBeVisible()
  await choose(2).click()
  await expect(selected(2).getByRole('checkbox', { name: 'Неоднородная', exact: true })).toBeChecked()
  await expect(selected(2).getByRole('checkbox', { name: 'С дефектом', exact: true })).not.toBeChecked()
  await expect(checked).toBeChecked()
  await expect(choose(4)).toHaveAccessibleName('Чашка 4: дефект, отличается')
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  expect((await choose(4).boundingBox())?.width).toBeGreaterThanOrEqual(44)

  await context.setOffline(true)
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBeNull()
  await page.getByRole('button', { name: 'Сохранить пробу CVA', exact: true }).click()
  await expect(page.getByText('Проба сохранена в этом браузере.', { exact: true })).toBeVisible()
  const saved = await page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? '[]'), key)
  expect(saved).toHaveLength(1)
  expect(saved[0]).toMatchObject({
    uneven: [false, true, false, true, false], defective: [false, false, false, true, false],
    defect: 'phenolic', reviewed: true,
  })
  await context.setOffline(false)
  await page.reload()
  await page.getByRole('button', { name: 'Синтетические пять чашек', exact: true }).click()
  await quality.click()
  await choose(4).click()
  await expect(selected(4).getByRole('checkbox', { name: 'С дефектом', exact: true })).toBeChecked()
  await expect(page.getByText('Итог SCA-104: 71', { exact: true })).toBeVisible()
  expect(await page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? '[]'), key)).toEqual(saved)
})

for (const width of [320, 390]) {
  for (const method of ['sca', 'coe'] as const) {
    test(`legacy cupping ${method} fits and retains controls at ${width}px`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 844 })
      await openSoloCupping(page, method)
      await page.getByRole('textbox', { name: 'Название', exact: true }).fill('Синтетическая проба')
      await page.getByRole('button', { name: 'Создать', exact: true }).click()
      const fit = async () => {
        expect.soft(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      }
      const states = method === 'sca' ? ['Сладость', 'Однородность', 'Чистота чашки'] : ['Однородность']
      await fit()
      // Leave three distinct states on each active cup row, proving the compact layout is not achieved by hiding cups.
      for (const name of states) {
        await page.getByRole('button', { name: `${name}: чашка 1, не оценена`, exact: true }).click()
        await page.getByRole('button', { name: `${name}: чашка 2, не оценена`, exact: true }).click()
        await page.getByRole('button', { name: `${name}: чашка 2, зачёт`, exact: true }).click()
        await expect(page.getByRole('button', { name: `${name}: чашка 3, не оценена`, exact: true })).toBeVisible()
      }
      await page.getByRole('button', { name: 'Аромат: больше', exact: true }).click()
      await page.getByRole('button', { name: '+ Дефект', exact: true }).click()
      const row = page.locator('.attrRow').filter({ has: page.getByRole('button', { name: 'Удалить дефект' }) })
      await expect(row).toHaveCount(1)
      await fit()
      for (const name of ['Taint', 'Интенсивность: меньше', 'Интенсивность: больше', 'Чашек с дефектом: меньше', 'Чашек с дефектом: больше', 'Удалить дефект']) {
        const button = row.getByRole('button', { name, exact: true })
        await expect(button).toBeVisible()
        const rect = await button.boundingBox()
        expect.soft(rect!.x).toBeGreaterThanOrEqual(0)
        expect.soft(rect!.x + rect!.width).toBeLessThanOrEqual(width)
      }
      await row.getByRole('button', { name: 'Taint', exact: true }).click()
      await row.getByRole('button', { name: 'Интенсивность: меньше' }).click()
      await row.getByRole('button', { name: 'Интенсивность: больше' }).click()
      await row.getByRole('button', { name: 'Интенсивность: больше' }).click()
      await row.getByRole('button', { name: 'Чашек с дефектом: больше' }).click()
      await row.getByRole('button', { name: 'Чашек с дефектом: меньше' }).click()
      await row.getByRole('button', { name: 'Чашек с дефектом: больше' }).click()
      await expect(row.getByRole('button', { name: 'Fault', exact: true })).toBeVisible()
      await expect(row.getByText('−12', { exact: true })).toBeVisible()
      await fit()
      await page.getByPlaceholder('Заметки по лоту…').fill('Синтетическая заметка')
      const persisted = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.cupping.v1') ?? '[]')[0])
      const before = await persisted()
      expect(before.lots[0].defects).toEqual([{ id: expect.any(String), type: 'fault', intensity: 3, cups: 2 }])
      expect(before.lots[0].quality.aroma).toBe(method === 'sca' ? 6.25 : 0.5)
      expect(before.lots[0].notes).toBe('Синтетическая заметка')
      for (const key of method === 'sca' ? ['sweetness', 'uniformity', 'clean'] : ['uniformity']) {
        expect(before.lots[0].cups[key]).toEqual([true, false, null, null, null])
      }
      await row.screenshot({ path: info.outputPath('defect-controls.png') })
      await page.reload()
      await expect(page.getByPlaceholder('Заметки по лоту…')).toHaveValue('Синтетическая заметка')
      await expect(row.getByRole('button', { name: 'Fault', exact: true })).toBeVisible()
      await expect(row.getByText('−12', { exact: true })).toBeVisible()
      await fit()
      for (const name of states) {
        await expect(page.getByRole('button', { name: `${name}: чашка 1, зачёт`, exact: true })).toBeVisible()
        await expect(page.getByRole('button', { name: `${name}: чашка 2, не зачёт`, exact: true })).toBeVisible()
        await expect(page.getByRole('button', { name: `${name}: чашка 3, не оценена`, exact: true })).toBeVisible()
      }
      expect(await persisted()).toEqual(before)
      await row.getByRole('button', { name: 'Удалить дефект', exact: true }).click()
      await expect(row).toHaveCount(0)
      await expect(page.getByRole('button', { name: 'Подтвердить: дефектов нет' })).toBeVisible()
      const after = await persisted()
      expect(after.lots[0].defects).toEqual([])
      expect(after.lots[0].quality).toEqual(before.lots[0].quality)
      expect(after.lots[0].cups).toEqual(before.lots[0].cups)
      await fit()
    })
  }
}
