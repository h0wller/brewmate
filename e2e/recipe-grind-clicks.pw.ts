import { openSection } from './grinder-helpers'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { methodSteps } from '../src/beans/engine'
import type { BrewLog, Grind, GrinderProfile, Recipe } from '../src/types'

const GRINDER = { id: 'comandante-c40', label: 'Comandante C40' }
const LEGACY_HOME = { id: 'comandante-c40', label: 'Дом' }
const HOME = {
  id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef',
}
const OTHER = { id: 'timemore-c3', label: 'Timemore C3' }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

const plan = (method: 'v60' | 'hario-switch') => method === 'v60'
  ? { method, doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 90, pourTo: 250 }] }
  : {
      method, doseG: 12, waterG: 200, tempC: 93,
      steps: [
        { duration: 120, pourTo: 200, valve: 'closed' as const },
        { duration: 60, pourTo: 200, valve: 'open' as const },
      ],
    }

function recipe(id: string, title: string, method: 'v60' | 'hario-switch', grind?: Grind): Recipe {
  return { id, title, ...plan(method), ...(grind ? { grind } : {}), createdAt: 1 }
}

function profile(grinder: GrinderProfile['grinder'], calibration: GrinderProfile['calibration'] = {}): GrinderProfile {
  return { grinder, calibration }
}

async function dismiss(page: Page) {
  const notice = button(page, 'Понятно')
  if (await notice.isVisible()) await notice.click()
}

async function seed(context: BrowserContext, data: {
  profile?: GrinderProfile
  recipes?: Recipe[]
  logs?: BrewLog[]
}) {
  await context.addInitScript(seeded => {
    if (seeded.profile && !localStorage.getItem('brewmate.grinder.v1')) {
      localStorage.setItem('brewmate.grinder.v1', JSON.stringify(seeded.profile))
    }
    if (seeded.recipes && !localStorage.getItem('brewmate.recipes.v1')) {
      localStorage.setItem('brewmate.recipes.v1', JSON.stringify(seeded.recipes))
    }
    if (seeded.logs && !localStorage.getItem('brewmate.logs.v1')) {
      localStorage.setItem('brewmate.logs.v1', JSON.stringify(seeded.logs))
    }
  }, data)
}

async function coldOffline(context: BrowserContext, page: Page, route: string) {
  await page.goto('/')
  await dismiss(page)
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  const viewport = page.viewportSize()
  await context.setOffline(true)
  await page.close()
  const fresh = await context.newPage()
  if (viewport) await fresh.setViewportSize(viewport)
  await fresh.goto(route)
  await dismiss(fresh)
  return fresh
}

async function openTimer(page: Page, id: string) {
  await page.goto('/#/brew/' + id)
  await expect(page.locator('.timer-page')).toContainText('Помол')
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await expect(button(page, 'Старт')).toBeEnabled()
}

async function expectNoHorizontalOverflow(page: Page, width: number) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
}

for (const width of [320, 390]) {
  const viewport = { width, height: width === 320 ? 640 : 844 }

  test(`new Switch without bean takes the exact personal setting at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport)
    await seed(context, { profile: profile(HOME, { medium: '24 клика' }) })
    await page.goto('/#/brew/new')
    await dismiss(page)
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await context.setOffline(true)
    await page.reload()
    await dismiss(page)
    await page.getByRole('combobox', { name: 'Метод', exact: true }).selectOption('hario-switch')
    const offer = page.locator('.recipe-offer')
    await expect(offer).toContainText('24 клика')
    await expect(offer).toContainText('Настройка из твоего профиля кофемолки (Comandante C40): 24 клика')
    await expect(page.getByText(/Настройка из твоего профиля кофемолки/)).toHaveCount(1)
    await button(page, 'Взять настройки').click()
    await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('24 клика')
    await page.getByLabel('Название', { exact: true }).fill('Switch из профиля')
    await button(page, 'Сохранить').click()
    const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(saved.grind).toMatchObject({ size: 'medium', setting: '24 клика', grinder: { id: GRINDER.id } })
    await page.goto('/#/brew/' + saved.id)
    await expect(page.locator('.timer-page')).toContainText('Помол · Comandante C40 · 24 клика · средний')
    await expect(page.locator('.timer-summary')).toContainText('Настройка сохранена в плане.')
    await expect(page.locator('.timer-summary .meta').filter({ hasText: 'Помол ·' })).toHaveCount(1)
    await expect(button(page, 'Указать настройку')).toHaveCount(0)
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await expectNoHorizontalOverflow(page, width)
  })

  test(`new Switch without grinder scale offers quick manual input at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport)
    await seed(context, { profile: profile(HOME) })
    await page.goto('/#/brew/new')
    await dismiss(page)
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    await context.setOffline(true)
    await page.reload()
    await dismiss(page)
    await page.getByRole('combobox', { name: 'Метод', exact: true }).selectOption('hario-switch')
    const offer = page.locator('.recipe-offer')
    await expect(offer).toContainText('В профиле нет настройки для этой крупности')
    await button(page, 'Взять настройки').click()
    // The production look keeps optional sections collapsed.
    for (const more of await page.getByRole('button', { name: 'Изменить помол', exact: true }).all()) await more.click()
    await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('')
    await page.getByLabel('Настройка', { exact: true }).fill('22 клика')
    await page.getByLabel('Название', { exact: true }).fill('Switch вручную')
    await button(page, 'Сохранить').click()
    const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(saved.grind).toMatchObject({ size: 'medium', setting: '22 клика' })
    await page.goto('/#/brew/' + saved.id)
    await expect(page.locator('.timer-page')).toContainText('Помол · Comandante C40 · 22 клика · средний')
    await expect(page.locator('.timer-summary')).toContainText('Настройка сохранена в плане.')
    await expect(page.locator('.timer-summary .meta').filter({ hasText: 'Помол ·' })).toHaveCount(1)
    await expect(page.getByRole('timer')).toHaveText('0:00')
    await expectNoHorizontalOverflow(page, width)
  })

  test(`saved V60 and Switch clicks survive a cold offline launch at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport)
    const grind: Grind = { grinder: HOME, size: 'medium', setting: '24 клика' }
    const recipes = [
      recipe('v60-saved', 'V60 с кликами', 'v60', grind),
      recipe('switch-saved', 'Switch с кликами', 'hario-switch', grind),
    ]
    await seed(context, { profile: profile(HOME), recipes })
    let current = await coldOffline(context, page, '/#/recipes')
    for (const saved of recipes) {
      await openTimer(current, saved.id)
      await expect(current.locator('.timer-summary')).toContainText('Помол · Comandante C40 · 24 клика · средний')
      await expect(current.locator('.timer-summary')).toContainText('Настройка сохранена в плане.')
      await expect(current.locator('.timer-summary .meta').filter({ hasText: 'Помол ·' })).toHaveCount(1)
      await expect(button(current, 'Указать настройку')).toHaveCount(0)
      await expectNoHorizontalOverflow(current, width)
      current = await openColdPage(context, current, saved.id)
    }
    await current.close()
  })

  test(`repeating a cup flags clicks from another profile of the same model at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport)
    const active = { ...HOME, label: 'Дача', profileId: '22222222-2222-4222-8222-222222222222' }
    const cup: BrewLog = {
      ...plan('v60'), id: 'source-cup', title: 'Удачная чашка', startedAt: 1, createdAt: 10, durationS: 90,
      grind: { grinder: HOME, size: 'medium', setting: '24 клика' },
    }
    await seed(context, { profile: profile(active, { medium: '18 кликов' }), logs: [cup] })
    const current = await coldOffline(context, page, '/#/journal/source-cup')
    const originalLogs = await current.evaluate(() => localStorage.getItem('brewmate.logs.v1'))

    await button(current, 'Повторить').click()
    await button(current, 'Сохранить удачный план').click()
    await expect(current.getByRole('timer')).toHaveText('0:00')
    await expect(button(current, 'Старт')).toBeEnabled()
    const [saved] = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(saved.grind).toEqual(cup.grind)
    const summary = current.locator('.timer-summary')
    await expect(summary).toContainText('Настройка из исходного плана')
    await expect(summary).toContainText('24 клика')
    await expect(summary).not.toContainText('18 кликов')
    await expect(summary).not.toContainText('Настройка сохранена в плане.')
    await expect(summary).toContainText('Кофемолка не подтверждена')
    await expectNoHorizontalOverflow(current, width)

    await button(current, 'Указать настройку').click()
    await expect(current).toHaveURL(new RegExp('/brew/' + saved.id + '/edit$'))
    await expect(current.getByRole('heading', { name: 'Редактирование рецепта' })).toBeVisible()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('24 клика')
    await button(current, '← Назад').click()
    await expect(current).toHaveURL(new RegExp('/brew/' + saved.id + '$'))
    await expect(current.getByRole('timer')).toHaveText('0:00')
    expect(await current.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(originalLogs)
    await current.close()
  })

  test(`old Save with category only applies a matching profile setting offline, never rewriting history at ${width}px`, async ({ context, page }) => {
    await page.setViewportSize(viewport)
    const method = 'hario-switch'
    const saved = recipe('switch-category', 'Switch без кликов', method, { grinder: HOME, size: 'medium' })
    const oldCup: BrewLog = {
      id: 'old-cup', recipeId: saved.id, title: 'Старая чашка', method,
      doseG: 12, waterG: 200, tempC: 93, grind: { grinder: HOME, size: 'medium' },
      steps: plan(method).steps, createdAt: 10, startedAt: 1, durationS: 180,
    }
    await seed(context, { profile: profile(HOME, { medium: '24 клика' }), recipes: [saved], logs: [oldCup] })
    let current = await coldOffline(context, page, '/#/recipes')
    await expect(current.locator('.timer-page')).toHaveCount(0)
    await openTimer(current, saved.id)
    await expect(current.locator('.timer-summary')).toContainText('Клики в этом плане не записаны.')
    await expect(current.locator('.timer-summary')).not.toContainText('24 клика')
    await expect(current.locator('.timer-summary .meta').filter({ hasText: 'Помол ·' })).toHaveCount(1)
    await button(current, 'Указать настройку').click()
    await expect(current.getByRole('heading', { name: 'Редактирование рецепта' })).toBeVisible()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('')
    await expect(current.getByText(/Настройка из твоего профиля кофемолки/)).toHaveCount(1)
    await expect(current.getByText(/Настройка из твоего профиля кофемолки/)).toContainText('24 клика')
    await expect(button(current, 'Применить')).toHaveCount(1)
    await button(current, 'Применить').click()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('24 клика')
    await expect(current.getByRole('status').filter({ hasText: 'Настройка из профиля применена: 24 клика' })).toBeVisible()
    await expect(button(current, 'Применить')).toHaveCount(0)
    await button(current, 'Сохранить').click()
    const [updated] = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(updated.grind).toMatchObject({ size: 'medium', setting: '24 клика' })
    const logsBefore = await current.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
    expect(JSON.parse(logsBefore!)).toEqual([oldCup])
    await openTimer(current, saved.id)
    await expect(current.locator('.timer-summary')).toContainText('Помол · Comandante C40 · 24 клика · средний')
    await expect(current.locator('.timer-summary')).toContainText('Настройка сохранена в плане.')
    await expect(current.locator('.timer-summary')).not.toContainText('Клики в этом плане не записаны.')
    await expect(current.locator('.timer-summary .meta').filter({ hasText: 'Помол ·' })).toHaveCount(1)
    await expect(current.getByRole('timer')).toHaveText('0:00')
    await expectNoHorizontalOverflow(current, width)
    current = await openColdPage(context, current, saved.id)
    await expect(current.locator('.timer-summary')).toContainText('Помол · Comandante C40 · 24 клика · средний')
    await expect(current.locator('.timer-summary')).toContainText('Настройка сохранена в плане.')
    await expect(current.getByRole('timer')).toHaveText('0:00')
    expect(await current.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(logsBefore)
    await current.close()
  })

  test(`changing grinder or personal scale never substitutes an old plan at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport)
    const exact = recipe('foreign-exact', 'Чужая кофемолка', 'hario-switch', { grinder: HOME, size: 'medium', setting: '24 клика' })
    const categoryV60 = recipe('category-v60', 'V60 только крупность', 'v60', { grinder: HOME, size: 'medium' })
    const categorySwitch = recipe('category-switch', 'Switch только крупность', 'hario-switch', { grinder: HOME, size: 'medium' })
    await seed(context, {
      profile: profile(OTHER, { medium: '18 кликов' }),
      recipes: [exact, categoryV60, categorySwitch],
    })
    let current = await coldOffline(context, page, '/#/recipes')

    await openTimer(current, exact.id)
    await expect(current.locator('.timer-summary')).toContainText('Настройка из исходного плана')
    await expect(current.locator('.timer-summary')).toContainText('В профиле другая кофемолка. Не переносите настройку напрямую.')
    await button(current, 'Указать настройку').click()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('24 клика')
    await expect(current.getByText(/В профиле другая кофемолка\. Число в поле осталось из сохранённого плана/)).toBeVisible()
    await expect(button(current, 'Применить')).toHaveCount(0)
    await button(current, 'Сохранить').click()
    let stored = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(stored.find(r => r.id === exact.id)?.grind).toEqual(exact.grind)

    for (const item of [categoryV60, categorySwitch]) {
      await openTimer(current, item.id)
      await expect(current.locator('.timer-summary')).toContainText('Клики в этом плане не записаны.')
      await expect(current.locator('.timer-summary')).toContainText('В профиле другая кофемолка. Не переносите настройку напрямую.')
      await expect(current.locator('.timer-summary')).not.toContainText('18 кликов')
      await button(current, 'Указать настройку').click()
      await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('')
      await expect(current.getByText(/В профиле другая кофемолка — настройка из профиля не подставляется/)).toBeVisible()
      await expect(button(current, 'Применить')).toHaveCount(0)
      await button(current, 'Сохранить').click()
      stored = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
      expect(stored.find(r => r.id === item.id)?.grind).toEqual(item.grind)
    }

    // Same grinder, approximate calibration: marked as a reference, never auto-applied.
    await current.evaluate(grinder => localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
      grinder,
      calibration: { medium: '≈ 26 кл.' },
    })), HOME)
    await current.reload()
    await dismiss(current)
    for (const item of [categoryV60, categorySwitch]) {
      await openTimer(current, item.id)
      await expect(current.locator('.timer-summary')).toContainText('Клики в этом плане не записаны.')
      await expect(current.locator('.timer-summary')).not.toContainText('≈ 26 кл.')
      await button(current, 'Указать настройку').click()
      await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('')
      await expect(current.getByText(/Ориентир из профиля: ≈ 26 кл\. — это не сохранённая настройка/)).toBeVisible()
      await expect(button(current, 'Применить')).toHaveCount(0)
      // Re-selecting the same size must not silently write the approximate calibration either.
      const sizeChip = current.getByRole('button', { name: 'средний', exact: true })
      await sizeChip.click()
      await sizeChip.click()
      await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('')
      await button(current, 'Сохранить').click()
      stored = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
      expect(stored.find(r => r.id === item.id)?.grind).toEqual(item.grind)
    }

    // A profile change alone never rewrites an existing plan; the user must press «Применить».
    await current.evaluate(grinder => localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
      grinder,
      calibration: { medium: '24 клика' },
    })), HOME)
    await current.reload()
    await dismiss(current)
    for (const item of [categoryV60, categorySwitch]) {
      await openTimer(current, item.id)
      await expect(current.locator('.timer-summary')).toContainText('Клики в этом плане не записаны.')
      await expect(current.locator('.timer-summary')).not.toContainText('Помол · Comandante C40 · 24 клика')
      await button(current, 'Указать настройку').click()
      await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('')
      await expect(current.getByText(/Настройка из твоего профиля кофемолки/)).toContainText('24 клика')
      await expect(button(current, 'Применить')).toHaveCount(1)
      await button(current, 'Сохранить').click()
      stored = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
      expect(stored.find(r => r.id === item.id)?.grind).toEqual(item.grind)
    }
    await current.close()
  })

  test(`legacy same-name profiles without IDs never confirm or offer the active scale at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport)
    const empty = recipe('legacy-empty', 'Старый без кликов', 'hario-switch', {
      grinder: LEGACY_HOME, size: 'medium',
    })
    const manual = recipe('legacy-48', 'Старый 48', 'hario-switch', {
      grinder: LEGACY_HOME, size: 'medium', setting: '48',
    })
    const approximate = recipe('legacy-approx', 'Старый ≈46', 'hario-switch', {
      grinder: LEGACY_HOME, size: 'medium', setting: '≈ 46',
    })
    await seed(context, {
      profile: profile(LEGACY_HOME, { medium: '51' }),
      recipes: [empty, manual, approximate],
    })
    const current = await coldOffline(context, page, '/#/recipes')

    await openTimer(current, empty.id)
    await expect(current.locator('.timer-summary')).toContainText('Клики в этом плане не записаны.')
    await expect(current.locator('.timer-summary')).toContainText('Кофемолка не подтверждена. Сверьте настройку перед стартом.')
    await expect(current.locator('.timer-summary')).not.toContainText('51')
    await button(current, 'Указать настройку').click()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('')
    await expect(current.getByText(/Кофемолка не подтверждена — настройка из профиля не подставляется/)).toBeVisible()
    await expect(current.getByText(/Настройка из твоего профиля кофемолки/)).toHaveCount(0)
    await expect(button(current, 'Применить')).toHaveCount(0)
    await button(current, 'Сохранить').click()
    let stored = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(stored.find(r => r.id === empty.id)?.grind).toEqual(empty.grind)

    await openTimer(current, manual.id)
    await expect(current.locator('.timer-summary')).toContainText('Настройка из исходного плана · Comandante C40 · 48 · средний')
    await expect(current.locator('.timer-summary')).toContainText('Кофемолка не подтверждена. Сверьте настройку перед стартом.')
    await expect(current.locator('.timer-summary')).not.toContainText('51')
    await button(current, 'Указать настройку').click()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('48')
    await expect(current.getByText(/Кофемолка не подтверждена\. Число в поле осталось из сохранённого плана/)).toBeVisible()
    await expect(button(current, 'Применить')).toHaveCount(0)
    await button(current, 'Сохранить').click()
    stored = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(stored.find(r => r.id === manual.id)?.grind).toEqual(manual.grind)

    await openTimer(current, approximate.id)
    await expect(current.locator('.timer-summary')).toContainText('≈ 46')
    await expect(current.locator('.timer-summary')).toContainText('В плане указан ориентир, а не точная настройка. Проверь его на кофемолке.')
    await expect(current.locator('.timer-summary')).not.toContainText('Настройка сохранена в плане.')
    await expect(current.locator('.timer-summary')).not.toContainText('51')
    await button(current, 'Указать настройку').click()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('≈ 46')
    await expect(current.getByText(/В плане указан ориентир: ≈ 46 — это не точная настройка/)).toBeVisible()
    await expect(button(current, 'Применить')).toHaveCount(0)
    await button(current, 'Сохранить').click()
    stored = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(stored.find(r => r.id === approximate.id)?.grind).toEqual(approximate.grind)
    await expectNoHorizontalOverflow(current, width)
    await current.close()
  })

  test(`legacy recipe without profileId is not confirmed for a new grinder profile at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport)
    const legacy = recipe('legacy-switch', 'Старый Switch', 'hario-switch', {
      grinder: GRINDER, size: 'medium', setting: '24 клика',
    })
    const newGrinder = {
      id: GRINDER.id, label: 'Новая C40', profileId: '22222222-2222-4222-8222-222222222222',
    }
    await seed(context, { profile: profile(newGrinder, { medium: '18 кликов' }), recipes: [legacy] })
    const current = await coldOffline(context, page, '/#/recipes')
    await openTimer(current, legacy.id)
    await expect(current.locator('.timer-summary')).toContainText('Настройка из исходного плана · Comandante C40 · 24 клика · средний')
    await expect(current.locator('.timer-summary')).toContainText('Кофемолка не подтверждена. Сверьте настройку перед стартом.')
    await expect(current.locator('.timer-summary')).not.toContainText('18 кликов')
    await button(current, 'Указать настройку').click()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('24 клика')
    await expect(current.getByText(/Кофемолка не подтверждена\. Число в поле осталось из сохранённого плана/)).toBeVisible()
    await expect(current.getByText(/Настройка из твоего профиля кофемолки/)).toHaveCount(0)
    await expect(button(current, 'Применить')).toHaveCount(0)
    await button(current, 'Сохранить').click()
    const [stored] = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(stored.grind).toEqual(legacy.grind)
    await expectNoHorizontalOverflow(current, width)
    await current.close()
  })

  test(`converter-saved approximate setting is never confirmed for a new grinder at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize(viewport)
    const converted = recipe('converted-switch', 'Switch после конвертера', 'hario-switch', {
      grinder: { id: 'timemore-c3' }, size: 'medium', setting: '≈ 22 клика',
    })
    const newGrinder = {
      id: 'timemore-c3', label: 'Новая C3', profileId: '33333333-3333-4333-8333-333333333333',
    }
    await seed(context, { profile: profile(newGrinder, { medium: '18 кликов' }), recipes: [converted] })
    const current = await coldOffline(context, page, '/#/recipes')
    await openTimer(current, converted.id)
    await expect(current.locator('.timer-summary')).toContainText('≈ 22 клика')
    await expect(current.locator('.timer-summary')).toContainText('В плане указан ориентир, а не точная настройка. Проверь его на кофемолке.')
    await expect(current.locator('.timer-summary')).not.toContainText('Настройка сохранена в плане.')
    await expect(current.locator('.timer-summary')).toContainText('Кофемолка не подтверждена. Сверьте настройку перед стартом.')
    await expect(current.locator('.timer-summary')).not.toContainText('18 кликов')
    await button(current, 'Указать настройку').click()
    await expect(current.getByLabel('Настройка', { exact: true })).toHaveValue('≈ 22 клика')
    await expect(current.getByText(/В плане указан ориентир: ≈ 22 клика — это не точная настройка/)).toBeVisible()
    await expect(current.getByText(/Настройка из твоего профиля кофемолки/)).toHaveCount(0)
    await expect(button(current, 'Применить')).toHaveCount(0)
    await button(current, 'Сохранить').click()
    const [stored] = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
    expect(stored.grind).toEqual(converted.grind)
    await expectNoHorizontalOverflow(current, width)
    await current.close()
  })
}

async function openColdPage(context: BrowserContext, previous: Page, id: string) {
  const viewport = previous.viewportSize()
  await previous.close()
  const fresh = await context.newPage()
  if (viewport) await fresh.setViewportSize(viewport)
  await fresh.goto('/#/brew/' + id)
  await dismiss(fresh)
  await expect(fresh.getByRole('timer')).toHaveText('0:00')
  return fresh
}

test('repeat with another grinder profile records actual V60 time after reload', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const active = { ...HOME, label: 'Дача', profileId: '22222222-2222-4222-8222-222222222222' }
  const steps = [{ duration: 180, pourTo: 250 }]
  const cup: BrewLog = {
    ...plan('v60'), id: 'source-cup', title: 'Удачная чашка', startedAt: 1, createdAt: 10,
    durationS: 180, steps, grind: { grinder: HOME, size: 'medium', setting: '24 клика' },
  }
  await seed(context, { profile: profile(active, { medium: '18 кликов' }), logs: [cup] })
  await page.clock.install()
  await page.goto('/#/journal/source-cup')
  await dismiss(page)
  await button(page, 'Повторить').click()
  await button(page, 'Сохранить удачный план').click()
  await expect(page.getByRole('timer')).toHaveText('0:00')

  const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
  const [saved] = await recipes()
  expect(saved.grind).toEqual(cup.grind)
  expect(saved.steps).toEqual(steps)
  const summary = page.locator('.timer-summary')
  await expect(summary).toContainText('Настройка из исходного плана')
  await expect(summary).toContainText('24 клика')
  await expect(summary).not.toContainText('18 кликов')
  await button(page, 'Указать настройку').click()
  await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('24 клика')
  await button(page, '← Назад').click()
  await expect(page).toHaveURL(url => url.hash === '#/brew/' + saved.id)
  await expect(page.getByRole('timer')).toHaveText('0:00')

  await button(page, 'Старт').click()
  await page.clock.fastForward(240_000)
  await expect(page.getByText('План закончился. Таймер продолжает идти.')).toBeVisible()
  await page.reload()
  await dismiss(page)
  await expect(page.getByRole('timer')).toHaveText('4:00')
  await button(page, 'Продолжить').click()
  await page.clock.fastForward(60_000)
  await button(page, '📓 Записать в журнал').click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)

  const logs = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])
  expect(logs).toHaveLength(2)
  expect(logs.find(log => log.id === cup.id)).toEqual(cup)
  const recorded = logs.find(log => log.id !== cup.id)!
  expect(recorded.durationS).toBeGreaterThanOrEqual(300)
  expect(recorded.durationS).toBeLessThan(303)
  expect(recorded.steps).toEqual(steps)
  expect(recorded.grind).toEqual(cup.grind)
  expect(await recipes()).toEqual([saved])
})


for (const width of [320, 390]) {
  for (const [mode, waterG, doseG] of [
    ['manual-prewet', 1000, 60], ['standard', 1250, 75],
  ] as const) {
    test(`Moccamaster saved grind survives actual journal repeat offline (${mode}, ${width}px)`, async ({ page, context }) => {
      await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
      const grind: Grind = { grinder: HOME, size: 'medium', setting: '24 клика' }
      const initial: Recipe = {
        id: 'mocc-plan', title: 'План Moccamaster', method: 'moccamaster',
        doseG, waterG, tempC: 94, grind, createdAt: 1,
        steps: methodSteps('moccamaster', doseG, waterG, { bloom: 35, moccamasterMode: mode }),
      }
      const withoutGrind: Recipe = { ...initial, id: 'mocc-no-grind', title: 'Moccamaster без помола', grind: undefined }
      await seed(context, { profile: profile(OTHER, { medium: '18 кликов' }), recipes: [initial, withoutGrind] })
      let current = await coldOffline(context, page, '/#/brew/' + initial.id)
      await expect(current.getByRole('timer')).toHaveText('0:00')
      await expect(button(current, 'Старт')).toBeEnabled()
      expect(await current.evaluate(() => navigator.onLine)).toBe(false)
      await current.clock.install()
      await button(current, 'Старт').click()
      await current.clock.fastForward((initial.steps.reduce((sum, step) => sum + step.duration, 0) + 1) * 1000)
      await expect(button(current, '📓 Записать в журнал')).toHaveCount(0)
      await button(current, 'Завершить заваривание').click()
      await button(current, '📓 Записать в журнал').click()
      await expect(current).toHaveURL(/#\/journal\/[^/]+$/)
      const records = () => current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])
      const [cup] = await records()
      expect(cup).toMatchObject({ method: initial.method, doseG, waterG, steps: initial.steps, grind })
      await button(current, 'Повторить').click()
      const before = await current.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
      await button(current, 'Сохранить удачный план').click()
      const [saved] = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
      expect(saved.id).not.toBe(initial.id)
      expect(saved).toMatchObject({ method: initial.method, doseG, waterG, steps: initial.steps, grind })

      const assertSaved = async () => {
        await expect(current.getByRole('timer')).toHaveText('0:00')
        await expect(button(current, 'Старт')).toBeEnabled()
        const summary = current.locator('.timer-summary')
        await expect(summary.locator('.meta').filter({ hasText: 'Помол ·' })).toHaveCount(1)
        await expect(summary).toContainText('Помол · Comandante C40 · 24 клика · средний')
        await expect(summary).not.toContainText('18 кликов')
        await expect(summary).not.toContainText('Timemore C3')
        await expect(button(current, 'Указать настройку')).toHaveCount(0)
        expect(await current.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(before)
        const stored = await current.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
        expect(stored.find(entry => entry.id === saved.id)?.grind).toEqual(grind)
        expect(stored.find(entry => entry.id === initial.id)).toMatchObject(initial)
        await expectNoHorizontalOverflow(current, width)
      }
      await assertSaved()
      current = await openColdPage(context, current, saved.id)
      expect(await current.evaluate(() => navigator.onLine)).toBe(false)
      await assertSaved()

      // An absent saved grind must not be manufactured from the active profile.
      await current.goto('/#/brew/' + withoutGrind.id)
      await expect(current.getByRole('timer')).toHaveText('0:00')
      await expect(button(current, 'Старт')).toBeEnabled()
      await expect(current.locator('.timer-summary .meta').filter({ hasText: 'Помол ·' })).toHaveCount(0)
      expect(await current.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(before)
      await current.close()
    })
  }
}

for (const width of [320, 390]) {
  test(`legacy tilde is a reference in timer and profile at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
    const approximate = recipe('tilde-plan', 'Legacy tilde plan', 'v60', { grinder: HOME, size: 'medium', setting: '  ~ 46' })
    const missing = recipe('tilde-profile', 'Legacy tilde profile', 'hario-switch', { grinder: HOME, size: 'medium' })
    const actual = recipe('manual-plan', 'Manual plan', 'v60', { grinder: HOME, size: 'medium', setting: '24,5 клика' })
    await seed(context, { profile: profile(HOME, { medium: '  ~ 26 кл.' }), recipes: [approximate, missing, actual] })
    const current = await coldOffline(context, page, '/#/recipes')
    const raw = () => current.evaluate(() => ['brewmate.recipes.v1', 'brewmate.grinder.v1'].map(k => localStorage.getItem(k)))
    const before = await raw()
    await openTimer(current, approximate.id)
    await expect(current.locator('.timer-summary')).toContainText('В плане указан ориентир, а не точная настройка.')
    await expect(current.locator('.timer-summary')).not.toContainText('Настройка сохранена в плане.')
    await button(current, 'Указать настройку').click()
    await expect(current.getByText(/В плане указан ориентир: ~ 46/)).toBeVisible()
    await openTimer(current, missing.id)
    await button(current, 'Указать настройку').click()
    await expect(current.getByText(/Ориентир из профиля: ~ 26 кл\./)).toBeVisible()
    await expect(button(current, 'Применить')).toHaveCount(0)
    await openTimer(current, actual.id)
    await expect(current.locator('.timer-summary')).toContainText('24,5 клика')
    await expect(current.locator('.timer-summary')).toContainText('Настройка сохранена в плане.')
    expect(await raw()).toEqual(before)
    await current.close()
  })
}

for (const width of [320, 390]) {
  test(`GrinderSettings reselects current model without losing physical profile at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
    const saved = recipe('identity-plan', 'Physical profile plan', 'v60', { grinder: HOME, size: 'medium', setting: '24 клика' })
    await seed(context, { profile: profile(HOME, { medium: '24 клика' }), recipes: [saved] })
    await page.goto('/#/grinder')
    await dismiss(page)
    const raw = () => page.evaluate(() => [localStorage.getItem('brewmate.grinder.v1'), localStorage.getItem('brewmate.recipes.v1')])
    const before = await raw()
    await openSection(page, 'catalog')
    await page.getByPlaceholder('Comandante, Timemore…').fill('Comandante C40')
    await button(page, 'Comandante C40').click()
    expect(await raw()).toEqual(before)
    await openTimer(page, saved.id)
    await expect(page.locator('.timer-summary')).toContainText('Настройка сохранена в плане.')
    await page.goto('/#/grinder')
    const name = page.getByPlaceholder('Например, домашняя C40')
    page.on('dialog', d => d.accept())
    await openSection(page, 'rename')
    await name.fill('Дача')
    expect(await raw()).toEqual(before)
    await button(page, 'Применить имя').click()
    const changed = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.grinder.v1')!))
    expect(changed.grinder.label).toBe('Дача')
    expect(changed.grinder.profileId).not.toBe(HOME.profileId)
    expect(changed.calibration).toEqual({})
    expect((await raw())[1]).toBe(before[1])
    await openTimer(page, saved.id)
    await expect(page.locator('.timer-summary')).toContainText('Кофемолка не подтверждена.')
  })
}

for(const width of [320,390]) test('RecipeEditor keeps personal UUID separate from a chosen Drogheria '+width,async({page},info)=>{
  await page.setViewportSize({width,height:width===320?568:844})
  const profile={grinder:{id:'comandante-c40',label:'Дом',profileId:'01234567-1234-4321-8123-456789abcdef'},calibration:{medium_fine:'23 клика'}}
  await page.addInitScript(p=>localStorage.setItem('brewmate.grinder.v1',JSON.stringify(p)),profile)
  await page.goto('/#/brew/new')
  const context=page.locator('details.study-context')
  await expect(page.locator('.study-context')).toBeAttached()
  if(await context.count() && !await context.evaluate(el=>(el as HTMLDetailsElement).open)) await context.locator('summary').click()
  // The production look keeps optional sections collapsed.
  for (const more of await page.getByRole('button', { name: 'Изменить воду', exact: true }).all()) await more.click()
  // The production look keeps optional sections collapsed.
  for (const more of await page.getByRole('button', { name: 'Изменить помол', exact: true }).all()) await more.click()
  await page.screenshot({path:info.outputPath('editor-start.png')})
  const button=(name:string)=>page.getByRole('button',{name,exact:true})
  const setting=page.getByLabel('Настройка',{exact:true})
  await expect(setting).toHaveValue('')
  await button('Добавить воду').click()
  await page.getByLabel('Название воды').fill('Вода дома')
  await button('Сохранить и выбрать').click()
  await button('Применить').click()
  await expect(setting).toHaveValue('23 клика')
  for (const accept of [false,true]) {
    await button('Кофемолка · Дом ▾').click()
    await page.getByLabel('Модель для рецепта').fill('Drogheria')
    page.once('dialog',dialog=>accept?dialog.accept():dialog.dismiss())
    await button('Eureka Drogheria MCD4').click()
    await expect(setting).toHaveValue(accept?'':'23 клика')
  }
  await expect(page.getByRole('button',{name:/Перевести из другой кофемолки/})).toHaveCount(0)
  await setting.fill('6,5')
  await expect(setting).toHaveAccessibleDescription(/Деления Drogheria/)
  await setting.evaluate(el=>el.scrollIntoView({block:'center'}))
  await page.screenshot({path:info.outputPath('editor.png')})
  await page.getByLabel('Название',{exact:true}).fill('Проба')
  await button('Сохранить').click()
  await expect.poll(()=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')||'[]')[0]?.grind)).toEqual({
    size:'medium_fine',setting:'6,5',grinder:{id:'eureka-drogheria',label:'Eureka Drogheria MCD4'},
  })
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0].waterPlan)).toEqual({name:'Вода дома'})
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.grinder.v1')!))).toEqual(profile)
})

test('personal calibration remains guarded when only the size chip changes', async ({ page }) => {
  const grinder = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }
  await page.addInitScript(grinder => localStorage.setItem('brewmate.grinder.v1',
    JSON.stringify({ grinder, calibration: { medium_fine: '23 клика' } })), grinder)
  await page.goto('/#/brew/new')
  await expect(page.locator('.study-context')).toBeAttached()
  const context = page.locator('details.study-context:not([open]) > summary')
  if (await context.isVisible()) await context.click()
  await page.getByRole('button', { name: 'Применить', exact: true }).click()
  await page.getByRole('button', { name: 'крупный', exact: true }).click()
  await expect(page.getByLabel('Настройка', { exact: true })).toHaveValue('23 клика')
  await page.getByLabel('Название', { exact: true }).fill('Проба')
  await page.evaluate(() => localStorage.removeItem('brewmate.grinder.v1'))
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
  await expect(page.getByText(/Профиль кофемолки изменился/).first()).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
})
