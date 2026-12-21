import { chromium, expect, test, webkit, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { openSoloCupping } from '../qa/fixtures/open-solo-cupping'
import { CVA_STORAGE } from '../src/cupping/cva'
import { DECISION_CLEARED_VALUE, decisionKey } from '../src/brewlog/cupDecision'
import type { BrewLog, Recipe } from '../src/types'

const LOGS_KEY = 'brewmate.logs.v1'
const RECIPES_KEY = 'brewmate.recipes.v1'
const DELETED_KEY = 'brewmate.deleted.v1'

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const backupRegion = (page: Page) => page.getByRole('region', { name: 'Резервная копия' })
const status = (page: Page) => backupRegion(page).getByRole('status')
const noOverflow = async (page: Page) => expect(await page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth)).toBe(true)
const dismissPwaNotice = async (page: Page) => {
  const notice = button(page, 'Понятно')
  if (await notice.isVisible().catch(() => false)) await notice.click()
}
const upload = (page: Page, data: unknown) => backupRegion(page).locator('input[type=file]').setInputFiles({
  name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data)),
})
const personalCounts = (page: Page) => page.evaluate((cvaKey: string) => {
  let cva = 0
  try { cva = JSON.parse(localStorage.getItem(cvaKey) ?? '[]').length } catch { cva = -1 }
  return {
    decisions: Object.keys(localStorage).filter(key => key.startsWith('brewmate.decision.v1.')).length,
    trialSources: Object.keys(localStorage).filter(key => key.startsWith('brewmate.trial-source.v1.')).length,
    cva,
  }
}, CVA_STORAGE)

const cup = (id: string, createdAt: number, changes: Partial<BrewLog> = {}): BrewLog => ({
  id, recipeId: 'plan-' + id, method: 'v60', title: 'Чашка ' + id,
  startedAt: createdAt - 180_000, createdAt, updatedAt: createdAt,
  doseG: 15, tempC: 93, waterG: 250, durationS: 180,
  steps: [{ duration: 30, pourTo: 50 }, { duration: 150, pourTo: 250 }],
  ...changes,
})
const recipe = (id: string): Recipe => ({
  id, title: 'План ' + id, method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  steps: [{ duration: 30, pourTo: 50 }, { duration: 150, pourTo: 250 }],
  createdAt: 1, updatedAt: 1,
})
const cvaProbe = (id: string, name: string) => ({
  id, name, intensity: Array(7).fill(null), descriptors: Array(7).fill(''),
  tags: [[], [], [], []], roast: '', quality: Array(8).fill(null),
  uneven: Array(5).fill(false), defective: Array(5).fill(false),
  defect: '', reviewed: false, descriptiveNotes: '', affectiveNotes: '',
})

async function seed(page: Page, entries: Record<string, string>) {
  await page.goto('/#/settings')
  await page.evaluate(values => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
  }, entries)
  await page.reload()
}

for (const width of [320, 390]) {
  test(`personal CVA, repeat decision and trial link survive backup, clean import and a cold offline restart at ${width}px`, async ({ browserName, baseURL, request }, info) => {
    test.setTimeout(180_000)
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    const engine = browserName === 'webkit' ? webkit : chromium
    const launch = (dir: string, offline = false) => engine.launchPersistentContext(info.outputPath(dir), {
      baseURL, offline, locale: 'ru-RU', isMobile: true, hasTouch: true,
      viewport: { width, height: 740 },
    })
    const backupPath = info.outputPath('personal-backup.json')

    // Source device: a real CVA probe, a repeat decision and a trial link, all through the UI.
    const source = await launch('source')
    try {
      const page = source.pages()[0] ?? await source.newPage()
      await page.goto('/#/cupping')
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      await dismissPwaNotice(page)
      await openSoloCupping(page)
      await page.getByRole('textbox', { name: 'Название пробы', exact: true }).fill('Кения CVA')
      await page.getByText('Аромат сухой и заваренной пробы · 0/5', { exact: true }).click()
      await page.locator('.cva-descriptor-group').first().locator('.cva-specific-notes > summary').click()
      await page.getByRole('combobox', { name: 'Интенсивность: Аромат сухого кофе', exact: true }).selectOption('0')
      await page.getByRole('textbox', { name: 'Дескрипторы: Аромат сухого кофе', exact: true }).fill('Чёрная смородина')
      await page.getByRole('button', { name: 'Сохранить пробу CVA' }).click()
      await expect(page.getByRole('status').filter({ hasText: 'Проба сохранена в этом браузере.' })).toBeVisible()

      await page.goto('/#/recipes')
      await button(page, 'Начать с V60').click()
      await button(page, 'Сохранить').click()
      const [initial] = await page.evaluate((key: string) => JSON.parse(localStorage.getItem(key) ?? '[]') as Recipe[], RECIPES_KEY)
      await page.getByText(initial.title, { exact: true }).click()
      await page.clock.install()
      const brew = async () => {
        await button(page, 'Старт').click()
        await page.clock.fastForward(181_000)
        await page.getByRole('button', { name: /Записать в журнал/ }).click()
        await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
      }
      await brew()
      await button(page, 'Доработать').click()
      const field = page.getByRole('combobox', { name: 'Что изменить' })
      if (!(await field.isVisible())) await page.getByText('Настроить вручную', { exact: true }).click()
      await field.selectOption('doseG')
      await page.getByLabel('Новая доза кофе, г').fill('15,8')
      await button(page, 'Создать пробу с новой дозой').click()
      await brew()
      await button(page, 'Повторить').click()
      await expect(button(page, 'Повторить')).toHaveAttribute('aria-pressed', 'true')
      expect(await personalCounts(page)).toEqual({ decisions: 2, trialSources: 1, cva: 1 })

      await page.goto('/#/settings')
      await dismissPwaNotice(page)
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        backupRegion(page).getByRole('button', { name: /Скачать копию$/ }).click(),
      ])
      await download.saveAs(backupPath)
      await expect(status(page)).toContainText('Резервная копия скачана')
      await backupRegion(page).scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath('backup-personal-1.png'), animations: 'disabled' })
      await noOverflow(page)

      const json = JSON.parse(await readFile(backupPath, 'utf8'))
      expect(json.personal.version).toBe(1)
      expect(Object.keys(json.personal).sort()).toEqual(['cva', 'decisions', 'trialSources', 'version'])
      expect(json.personal.decisions.map((entry: { decision: string }) => entry.decision).sort()).toEqual(['Доработать', 'Повторить'])
      expect(json.personal.trialSources).toHaveLength(1)
      expect(json.personal.cva).toHaveLength(1)
      expect(json.personal.cva[0].name).toBe('Кения CVA')
      expect(json.personal.decisions.map((entry: { logId: string }) => entry.logId))
        .toContain(json.personal.trialSources[0].logId)
      const personalText = JSON.stringify(json.personal)
      for (const forbidden of ['anonkey', 'synccode', 'supabase', 'service_role', 'room']) {
        expect(personalText.toLowerCase()).not.toContain(forbidden)
      }
      expect(personalText).not.toMatch(/BM-/)
    } finally {
      await source.close()
    }

    // Clean device: import the file, then import it again to prove there are no duplicates.
    const clean = await launch('clean')
    try {
      const page = clean.pages()[0] ?? await clean.newPage()
      await page.goto('/#/settings')
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      await dismissPwaNotice(page)
      const file = backupRegion(page).locator('input[type=file]')
      await file.setInputFiles(backupPath)
      await expect(status(page)).toContainText('Личные данные')
      await expect(status(page)).toContainText('Добавлено решений: 2')
      await expect(status(page)).toContainText('Добавлено связей: 1')
      await expect(status(page)).toContainText('Добавлено записей CVA: 1')
      await expect(status(page)).not.toContainText('Не удалось записать')
      expect(await personalCounts(page)).toEqual({ decisions: 2, trialSources: 1, cva: 1 })
      await status(page).scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath('backup-personal-2.png'), animations: 'disabled' })
      await noOverflow(page)

      await file.setInputFiles(backupPath)
      await expect(status(page)).toContainText('Сохранено локальных: 4')
      expect(await personalCounts(page)).toEqual({ decisions: 2, trialSources: 1, cva: 1 })
    } finally {
      await clean.close()
    }

    // Cold offline restart of the same profile: the restored personal data must still be readable.
    const offline = await launch('clean', true)
    try {
      const page = offline.pages()[0] ?? await offline.newPage()
      const response = await page.goto('/')
      expect(response?.fromServiceWorker()).toBe(true)
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await dismissPwaNotice(page)
      await page.goto('/#/cupping')
      await expect(page.getByRole('button', { name: 'Кения CVA', exact: true })).toBeVisible()
      await noOverflow(page)
      const linked = await page.evaluate(() => {
        const key = Object.keys(localStorage).find(k => k.startsWith('brewmate.trial-source.v1.'))
        if (!key) return null
        const recipeId = key.slice('brewmate.trial-source.v1.'.length)
        const logs = JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]') as Array<Record<string, unknown>>
        const identity = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[]
        return {
          recipeId,
          trialId: String(logs.find(log => log.recipeId === recipeId)?.id),
          sourceId: String(logs.find(log => log.id === identity[0])?.id),
        }
      })
      expect(linked).not.toBeNull()
      expect(linked!.trialId).not.toBe('undefined')
      expect(linked!.sourceId).not.toBe('undefined')
      await page.goto('/#/journal/' + linked!.trialId)
      await expect(button(page, 'Повторить')).toHaveAttribute('aria-pressed', 'true')
      await page.getByText('Сравнить с исходной чашкой').press('Enter')
      await expect(page.getByRole('row', { name: /Мой выбор/ }).getByRole('cell')).toHaveText(['Доработать', 'Повторить'])
      await page.getByRole('row', { name: /Мой выбор/ }).scrollIntoViewIfNeeded()
      await page.evaluate(() => window.scrollBy(0, 120))
      await noOverflow(page)
      await page.screenshot({ path: info.outputPath('backup-personal-3.png'), animations: 'disabled' })
    } finally {
      await offline.close()
    }
  })
}

test('an older backup without a personal section still imports', async ({ page }) => {
  await page.goto('/#/settings')
  await upload(page, { app: 'brewmate', version: 1, beans: [{ id: 'legacy-bean', name: 'Кения', createdAt: 123 }] })
  await expect(status(page)).toContainText('✅ Импорт завершён')
  await expect(status(page)).not.toContainText('Личные данные')
  expect(await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))).toContain('Кения')
})

test('a personal entry for the same cup ID with another createdAt is skipped with a reason', async ({ page }) => {
  const localCup = cup('cup-same', 1_000)
  const localPlan = recipe('plan-same')
  await seed(page, { [LOGS_KEY]: JSON.stringify([localCup]), [RECIPES_KEY]: JSON.stringify([localPlan]) })
  await upload(page, {
    app: 'brewmate', version: 1,
    personal: {
      version: 1,
      decisions: [{ logId: localCup.id, logCreatedAt: 2_000, decision: 'Повторить' }],
      trialSources: [{ recipeId: localPlan.id, logId: localCup.id, logCreatedAt: 2_000 }],
      cva: [],
    },
  })
  await expect(status(page)).toContainText('Личные данные')
  await expect(status(page)).toContainText('Пропущено: ID совпал, запись другая')
  expect(await personalCounts(page)).toEqual({ decisions: 0, trialSources: 0, cva: 0 })
})

test('a tombstoned cup is skipped and not revived by a personal restore', async ({ page }) => {
  const dead = cup('cup-dead', 1_000)
  const plan = recipe('plan-dead')
  await seed(page, {
    [LOGS_KEY]: JSON.stringify([dead]),
    [RECIPES_KEY]: JSON.stringify([plan]),
    [DELETED_KEY]: JSON.stringify({ [dead.id]: 5_000 }),
  })
  await upload(page, {
    app: 'brewmate', version: 1,
    personal: {
      version: 1,
      decisions: [{ logId: dead.id, logCreatedAt: dead.createdAt, decision: 'Повторить' }],
      trialSources: [{ recipeId: plan.id, logId: dead.id, logCreatedAt: dead.createdAt }],
      cva: [],
    },
  })
  await expect(status(page)).toContainText('Пропущено:')
  expect(await personalCounts(page)).toEqual({ decisions: 0, trialSources: 0, cva: 0 })
  expect(await page.evaluate((id: string) => ({
    cup: JSON.parse(localStorage.getItem('brewmate.logs.v1') ?? '[]').find((log: { id: string }) => log.id === id),
    tombstone: JSON.parse(localStorage.getItem('brewmate.deleted.v1') ?? '{}')[id],
  }), dead.id)).toEqual({ cup: undefined, tombstone: 5_000 })
})

test('a broken v1 personal section rejects the import before any write', async ({ page }) => {
  await page.goto('/#/settings')
  await dismissPwaNotice(page)
  const before = await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort()))
  await upload(page, {
    app: 'brewmate', version: 1,
    beans: [{ id: 'should-not-land', name: 'Кения', createdAt: 123 }],
    personal: {
      version: 1,
      decisions: [{ logId: '', logCreatedAt: 0, decision: 'Повторить' }],
      trialSources: 'nope',
      cva: [{ id: 'x' }],
    },
  })
  await expect(status(page)).toContainText('❌ Импорт: Некорректный раздел личных данных')
  expect(await page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort()))).toEqual(before)
})

test('an unknown personal version is ignored while the rest of the file imports', async ({ page }) => {
  await page.goto('/#/settings')
  await upload(page, {
    app: 'brewmate', version: 1,
    beans: [{ id: 'bean-v2', name: 'Перу', createdAt: 456 }],
    personal: { version: 2, decisions: [{ logId: 'cup', logCreatedAt: 1, decision: 'Повторить' }], trialSources: [], cva: [] },
  })
  await expect(status(page)).toContainText('✅ Импорт завершён')
  await expect(status(page)).toContainText('Личные данные неизвестного формата не импортированы.')
  expect(await personalCounts(page)).toEqual({ decisions: 0, trialSources: 0, cva: 0 })
  expect(await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))).toContain('Перу')
})

test('a failed personal write is reported separately from a validation error', async ({ page }) => {
  const localCup = cup('cup-write', 1_000)
  const localPlan = recipe('plan-write')
  await page.addInitScript((key: string) => {
    const write = Storage.prototype.setItem
    const state = { fail: true }
    Storage.prototype.setItem = function (k: string, v: string) {
      if (this === localStorage && state.fail && k === key) throw new DOMException('Storage full', 'QuotaExceededError')
      return write.call(this, k, v)
    }
    Object.assign(window, { restoreCvaWriter: () => { state.fail = false } })
  }, CVA_STORAGE)
  await seed(page, { [LOGS_KEY]: JSON.stringify([localCup]), [RECIPES_KEY]: JSON.stringify([localPlan]) })
  const file = {
    app: 'brewmate', version: 1,
    personal: {
      version: 1,
      decisions: [{ logId: localCup.id, logCreatedAt: localCup.createdAt, decision: 'Повторить' }],
      trialSources: [{ recipeId: localPlan.id, logId: localCup.id, logCreatedAt: localCup.createdAt }],
      cva: [cvaProbe('probe-write', 'Проба из файла')],
    },
  }
  await upload(page, file)
  await expect(status(page)).toContainText('✅ Импорт завершён')
  await expect(status(page)).toContainText('Не удалось записать личных ключей: 1; остальные данные сохранены.')
  await expect(status(page)).toContainText('Не перенеслось: CVA')
  await expect(status(page)).toContainText('Добавлено решений: 1')
  await expect(status(page)).not.toContainText('Добавлено записей CVA')
  expect(await page.evaluate((key: string) => ({
    decisions: Object.keys(localStorage).filter(k => k.startsWith('brewmate.decision.v1.')).length,
    trialSources: Object.keys(localStorage).filter(k => k.startsWith('brewmate.trial-source.v1.')).length,
    cva: localStorage.getItem(key),
  }), CVA_STORAGE)).toEqual({ decisions: 1, trialSources: 1, cva: null })
  // Устраняем сбой и повторяем: недостающая CVA дописывается, решения и связь сохраняются без дублей.
  await page.evaluate(() => (window as unknown as { restoreCvaWriter: () => void }).restoreCvaWriter())
  await upload(page, file)
  await expect(status(page)).toContainText('Добавлено записей CVA: 1')
  await expect(status(page)).toContainText('Сохранено локальных: 2')
  await expect(status(page)).not.toContainText('Не удалось записать')
  expect(await page.evaluate((key: string) => ({
    decisions: Object.keys(localStorage).filter(k => k.startsWith('brewmate.decision.v1.')).length,
    trialSources: Object.keys(localStorage).filter(k => k.startsWith('brewmate.trial-source.v1.')).length,
    cva: JSON.parse(localStorage.getItem(key) ?? '[]').length,
  }), CVA_STORAGE)).toEqual({ decisions: 1, trialSources: 1, cva: 1 })
})

test('a failed clear keeps the original decision and shows no success', async ({ page }) => {
  const c = cup('clear-fail', 1_000)
  const key = decisionKey(c)
  await page.addInitScript((k: string) => {
    const write = Storage.prototype.setItem
    const state = { fail: false }
    Storage.prototype.setItem = function (name: string, value: string) {
      if (this === localStorage && state.fail && name === k) throw new DOMException('Storage full', 'QuotaExceededError')
      return write.call(this, name, value)
    }
    Object.assign(window, { failDecisionWrites: () => { state.fail = true } })
  }, key)
  await seed(page, { [LOGS_KEY]: JSON.stringify([c]), [RECIPES_KEY]: JSON.stringify([recipe(c.recipeId!)]), [key]: 'Повторить' })
  await page.goto('/#/journal/' + c.id)
  await dismissPwaNotice(page)
  const repeat = button(page, 'Повторить')
  await expect(repeat).toHaveAttribute('aria-pressed', 'true')
  await page.evaluate(() => (window as unknown as { failDecisionWrites: () => void }).failDecisionWrites())
  await repeat.click()
  await expect(page.getByRole('alert')).toContainText('Не удалось сохранить выбор')
  await expect(repeat).toHaveAttribute('aria-pressed', 'true')
  expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe('Повторить')
})

test('cleared decision survives export to a clean device and an old backup cannot revive it', async ({ browserName, baseURL }, info) => {
  test.setTimeout(120_000)
  const engine = browserName === 'webkit' ? webkit : chromium
  const launch = (dir: string) => engine.launchPersistentContext(info.outputPath(dir), {
    baseURL, locale: 'ru-RU', isMobile: true, hasTouch: true, viewport: { width: 390, height: 740 },
  })
  const c = cup('cleared-cup', 1_000)
  const key = decisionKey(c)
  const backupPath = info.outputPath('cleared-backup.json')
  const source = await launch('source')
  try {
    const page = source.pages()[0] ?? await source.newPage()
    await seed(page, { [LOGS_KEY]: JSON.stringify([c]), [RECIPES_KEY]: JSON.stringify([recipe(c.recipeId!)]), [key]: 'Повторить' })
    await page.goto('/#/journal/' + c.id)
    await dismissPwaNotice(page)
    const repeat = button(page, 'Повторить')
    await expect(repeat).toHaveAttribute('aria-pressed', 'true')
    await repeat.click()
    await expect(repeat).toHaveAttribute('aria-pressed', 'false')
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe(DECISION_CLEARED_VALUE)
    await page.goto('/#/settings')
    await dismissPwaNotice(page)
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      backupRegion(page).getByRole('button', { name: /Скачать копию$/ }).click(),
    ])
    await download.saveAs(backupPath)
    const json = JSON.parse(await readFile(backupPath, 'utf8'))
    expect(json.personal.clearedDecisions).toEqual([{ logId: c.id, logCreatedAt: c.createdAt }])
    expect(json.personal.decisions).toEqual([])
  } finally { await source.close() }
  const clean = await launch('clean')
  try {
    const page = clean.pages()[0] ?? await clean.newPage()
    await page.goto('/#/settings')
    await dismissPwaNotice(page)
    await backupRegion(page).locator('input[type=file]').setInputFiles(backupPath)
    await expect(status(page)).toContainText('Восстановлено снятий: 1')
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe(DECISION_CLEARED_VALUE)
    await upload(page, { app: 'brewmate', version: 1, personal: { version: 1, decisions: [{ logId: c.id, logCreatedAt: c.createdAt, decision: 'Повторить' }], trialSources: [], cva: [] } })
    await expect(status(page)).toContainText('Сохранено локальных')
    await expect(status(page)).not.toContainText('Добавлено решений')
    expect(await page.evaluate(k => localStorage.getItem(k), key)).toBe(DECISION_CLEARED_VALUE)
  } finally { await clean.close() }
})
