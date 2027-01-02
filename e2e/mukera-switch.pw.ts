import { expect, test, type Page } from '@playwright/test'
import { openBeanPassport } from './bean-disclosures'
import { makeRoasterSource } from '../src/beans/roasterPlan'
import type { BeanProfile, BrewLog, BrewStep, Recipe } from '../src/types'

/* Mukera Switch acceptance: manual lot → new recipe → saved plan → Switch timer → offline repeat.
   All data is synthetic and local; nothing is sent to a model or the cloud. */

const MUKERA = { id: 'mukera', name: 'Эфиопия Мукера Соакинг', roastDate: '2026-12-01', createdAt: 10 } satisfies BeanProfile
const OTHER = { id: 'other', name: 'Руанда Киву', roastDate: '2026-12-02', createdAt: 11 } satisfies BeanProfile
const MUKERA_URL = 'https://shop.tastycoffee.ru/coffee/ethiopia-mukera-soaking'

const SWITCH_STEPS: BrewStep[] = [
  { duration: 120, pourTo: 200, valve: 'closed', note: 'Закрой клапан. Залей всю воду и дай кофе настояться.' },
  { duration: 60, pourTo: 200, valve: 'open', note: 'Открой клапан. Дождись, пока кофе стечёт. Время слива ориентировочное.' },
]

const MUKERA_CUP: BrewLog = {
  id: 'switch-cup', title: 'Утренний Switch', method: 'hario-switch',
  beanId: MUKERA.id, beanName: MUKERA.name, beanRoastDate: MUKERA.roastDate,
  doseG: 13, waterG: 210, tempC: 92,
  steps: [
    { duration: 100, pourTo: 210, valve: 'closed', note: 'Настаивай, клапан закрыт.' },
    { duration: 50, pourTo: 210, valve: 'open', note: 'Открой клапан и слей.' },
  ],
  startedAt: 100, durationS: 150, createdAt: 1000,
}

async function openGoalChoice(page: Page) {
  const goals = page.locator('.taste-guided').getByRole('group', {name:'Что хочется улучшить'})
  if (!(await goals.isVisible())) {
    await page.locator('.taste-guided .guided-goal-choice > summary').click()
    await expect(goals).toBeVisible()
  }
}

const decisionKey = (log: Pick<BrewLog, 'id' | 'createdAt'>) =>
  'brewmate.decision.v1.' + JSON.stringify([log.id, log.createdAt])

interface Seed { beans?: unknown[]; logs?: unknown[]; recipes?: unknown[]; decisions?: Record<string, string> }

async function seed(page: Page, data: Seed) {
  await page.addInitScript((data: Seed) => {
    const put = (key: string, value: unknown) => {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, JSON.stringify(value))
    }
    if (data.beans) put('brewmate.beans.v1', data.beans)
    if (data.logs) put('brewmate.logs.v1', data.logs)
    if (data.recipes) put('brewmate.recipes.v1', data.recipes)
    for (const [key, value] of Object.entries(data.decisions ?? {})) {
      if (localStorage.getItem(key) === null) localStorage.setItem(key, value)
    }
  }, data)
}

async function dismissNotice(page: Page) {
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
}

async function openNewRecipe(page: Page, width: number) {
  await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
  await page.goto('/#/brew/new')
  await dismissNotice(page)
  await expect(page.getByRole('heading', { name: 'Новый рецепт', exact: true })).toBeVisible()
}

const beanSelect = (page: Page) => page.getByLabel('Зерно', { exact: true })
const methodSelect = (page: Page) => page.getByRole('combobox', { name: 'Метод', exact: true })
const originPanel = (page: Page) => page.locator('section.recipe-panel')
  .filter({ has: page.getByRole('heading', { name: 'Откуда рецепт', exact: true }) })

async function expectNoOverflow(page: Page) {
  const sizes = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }))
  expect(sizes.scrollWidth, `horizontal overflow: ${sizes.scrollWidth} > ${sizes.innerWidth}`)
    .toBeLessThanOrEqual(sizes.innerWidth)
}

test.describe('Mukera Switch new recipe', () => {
  test.use({ serviceWorkers: 'block' })

  for (const width of [320, 390]) {
    test(`manual Mukera lot names the Switch base plan at ${width}px`, async ({ page }, info) => {
      await seed(page, { beans: [MUKERA] })
      await openNewRecipe(page, width)
      const rawData = () => page.evaluate(() => ({
        beans: localStorage.getItem('brewmate.beans.v1'),
        recipes: localStorage.getItem('brewmate.recipes.v1'),
      }))
      const beforeDraft = await rawData()
      // Keyboard only for the bean and the method select.
      await beanSelect(page).focus()
      await page.keyboard.press('ArrowDown')
      await expect(beanSelect(page)).toHaveValue(MUKERA.id)
      await page.screenshot({ path: info.outputPath('mukera-new-recipe-1.png') })

      await methodSelect(page).focus()
      await page.keyboard.press('ArrowDown')
      await expect(methodSelect(page)).toHaveValue('hario-switch')
      const origin = originPanel(page)
      await origin.scrollIntoViewIfNeeded()
      await expect(origin).toBeVisible()
      await expect(origin).toContainText('Базовый план · Базовый рецепт Hario Switch')
      await page.screenshot({ path: info.outputPath('mukera-new-recipe-2.png') })

      const explanation = origin.locator('details.compact-explainer')
      await expect(explanation).not.toHaveAttribute('open', '')
      await explanation.locator('summary').click()
      const reason = await explanation.locator('p.small').first().innerText()
      expect(reason).toContain('Для лота «Эфиопия Мукера Соакинг» нет подтверждённого рецепта обжарщика.')
      expect(reason).toContain('2 мин настаивания')
      expect(reason).not.toMatch(/95\s*°C|\+\s*1\s*г|идеальн/i)
      await expect(origin).toContainText('В подсказке учтено: Метод · Hario Switch')
      await expect(origin).toContainText('Tasty Coffee · Эфиопия Мукера Соакинг · для фильтра')
      await expect(origin).toContainText('Гедео')
      await expect(origin.getByRole('link', { name: 'Открыть карточку лота' })).toHaveAttribute('href', MUKERA_URL)
      await page.getByRole('button', { name: 'Взять настройки', exact: true }).click()
      await expect(page.getByLabel('Кофе, г', { exact: true })).toHaveValue('12')
      await expect(page.getByLabel('Вода, г', { exact: true })).toHaveValue('200')
      await expect(page.getByLabel('Температура, °C', { exact: true })).toHaveValue('93')
      await expect(page.getByLabel('Шаг 1: секунды')).toHaveValue('120')
      await expect(page.getByLabel('Шаг 2: секунды')).toHaveValue('60')
      await expect(page.getByLabel('Шаг 1: клапан')).toHaveValue('closed')
      await expect(page.getByLabel('Шаг 2: клапан')).toHaveValue('open')
      await page.screenshot({ path: info.outputPath('mukera-new-recipe-3.png') })
      await page.locator('section.recipe-steps').scrollIntoViewIfNeeded()
      await page.screenshot({ path: info.outputPath('mukera-new-recipe-4.png') })
      await expectNoOverflow(page)

      // This is an unsaved plan. Reject leaving first, then explicitly discard
      // it before inspecting the lot card; neither action may persist the plan.
      const lotPath = '/#/beans/' + MUKERA.id
      const leave = async (discard: boolean) => {
        const prompt = page.waitForEvent('dialog')
        const navigation = page.goto(lotPath)
        const dialog = await prompt
        expect(dialog.type()).toBe('confirm')
        expect(dialog.message()).toBe('Есть несохранённые изменения рецепта. Выйти без сохранения?')
        if (discard) await dialog.accept()
        else await dialog.dismiss()
        await navigation
      }
      await leave(false)
      await expect(page).toHaveURL(/#\/brew\/new$/)
      await expect(methodSelect(page)).toHaveValue('hario-switch')
      await expect(page.getByLabel('Кофе, г', { exact: true })).toHaveValue('12')
      expect(await rawData()).toEqual(beforeDraft)
      await leave(true)
      await expect(page).toHaveURL(/#\/beans\/mukera$/)
      expect(await rawData()).toEqual(beforeDraft)
      // Open the bean passport to reach the lot facts and original source.
      await openBeanPassport(page)
      const lot = page.locator('details.bean-glossary').filter({ hasText: 'Что известно о лоте' })
      await expect(lot).toHaveCount(1)
      await lot.locator('summary').click()
      await expect(lot.getByRole('link', { name: 'Открыть карточку лота' })).toBeVisible()
      await expect(lot).toContainText('Регион')
      await expect(lot).toContainText('Гедео')
      await expect(lot).toContainText('Обработка')
      await expect(lot.getByRole('link', { name: 'Открыть карточку лота' })).toHaveAttribute('href', MUKERA_URL)
      await expectNoOverflow(page)
    })

    test(`another lot inherits neither the Mukera lot nor its plan at ${width}px`, async ({ page }) => {
      await seed(page, { beans: [MUKERA, OTHER], logs: [MUKERA_CUP], decisions: { [decisionKey(MUKERA_CUP)]: 'Повторить' } })
      await openNewRecipe(page, width)
      await beanSelect(page).selectOption(OTHER.id)
      await methodSelect(page).selectOption('hario-switch')
      const origin = originPanel(page)
      await expect(origin).toContainText('Базовый план · Базовый рецепт Hario Switch')
      await expect(origin).toContainText('Для этой партии и метода нет подтверждённого рецепта обжарщика.')
      await expect(origin).not.toContainText('Из твоей истории')
      await expect(origin).not.toContainText('Мукера')
      await expect(origin.getByRole('link', { name: 'Открыть карточку лота' })).toHaveCount(0)
      await page.getByRole('button', { name: 'Взять настройки', exact: true }).click()
      await expect(page.getByLabel('Кофе, г', { exact: true })).toHaveValue('12')
      await expect(page.getByLabel('Вода, г', { exact: true })).toHaveValue('200')
      await expect(page.getByLabel('Температура, °C', { exact: true })).toHaveValue('93')
      await page.goto('/#/beans/' + OTHER.id)
      await expect(page.locator('details.bean-glossary').filter({ hasText: 'Что известно о лоте' })).toHaveCount(0)
      await expectNoOverflow(page)
    })

    test(`exact Mukera lots stay distinct and a bare name is not linked at ${width}px`, async ({ page }) => {
      const SOAKING = { ...MUKERA, id: 'soaking' }
      const ANAEROBIC = { ...MUKERA, id: 'anaerobic', name: 'Эфиопия Мукера Анаэробный' }
      const BARE = { ...MUKERA, id: 'bare', name: 'Мукера' }
      await seed(page, { beans: [SOAKING, ANAEROBIC, BARE] })
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      const openLot = async (id: string) => {
        await page.goto('/#/beans/' + id)
        await openBeanPassport(page)
        return page.locator('details.bean-glossary').filter({ hasText: 'Что известно о лоте' })
      }
      const soaking = await openLot(SOAKING.id)
      await expect(soaking).toHaveCount(1)
      await soaking.locator('summary').click()
      await expect(soaking.getByRole('link', { name: 'Открыть карточку лота' })).toBeVisible()
      await expect(soaking.getByRole('link', { name: 'Открыть карточку лота' })).toHaveAttribute('href', MUKERA_URL)
      await expect(soaking).toContainText('Гедео')
      const anaerobic = await openLot(ANAEROBIC.id)
      await expect(anaerobic).toHaveCount(1)
      await anaerobic.locator('summary').click()
      await expect(anaerobic.getByRole('link', { name: 'Открыть карточку лота' })).toBeVisible()
      await expect(anaerobic.getByRole('link', { name: 'Открыть карточку лота' }))
        .toHaveAttribute('href', 'https://shop.tastycoffee.ru/coffee/ethiopia-mukera-anaerobic')
      await expect(anaerobic).toContainText('Гедеб')
      await expect(await openLot(BARE.id)).toHaveCount(0)

      // A bare "Мукера" also gets no lot facts in the new-recipe origin block.
      await openNewRecipe(page, width)
      await beanSelect(page).selectOption(BARE.id)
      await methodSelect(page).selectOption('hario-switch')
      const origin = originPanel(page)
      await expect(origin).toContainText('Базовый рецепт Hario Switch')
      await expect(origin).not.toContainText('Tasty Coffee')
      await expect(origin.getByRole('link', { name: 'Открыть карточку лота' })).toHaveCount(0)
      await expectNoOverflow(page)
    })

    test(`a successful Switch cup becomes the source of the plan at ${width}px`, async ({ page }) => {
      await seed(page, { beans: [MUKERA], logs: [MUKERA_CUP], decisions: { [decisionKey(MUKERA_CUP)]: 'Повторить' } })
      await openNewRecipe(page, width)
      await beanSelect(page).selectOption(MUKERA.id)
      await methodSelect(page).selectOption('hario-switch')
      const origin = originPanel(page)
      await expect(origin).toContainText('Из твоей истории · Чашка · Утренний Switch · Повторить')
      await expect(origin).toContainText('В прошлой чашке ты отметил «Повторить».')
      await expect(origin).not.toContainText('Базовый рецепт Hario Switch')
      await page.getByRole('button', { name: 'Взять настройки', exact: true }).click()
      await expect(page.getByLabel('Кофе, г', { exact: true })).toHaveValue('13')
      await expect(page.getByLabel('Вода, г', { exact: true })).toHaveValue('210')
      await expect(page.getByLabel('Температура, °C', { exact: true })).toHaveValue('92')
      await expectNoOverflow(page)
    })

    test(`a confirmed V60 roaster plan does not leak into Switch at ${width}px`, async ({ page }) => {
      const v60: Recipe = {
        id: 'v60-roaster', title: 'V60 Tasty Coffee', method: 'v60',
        beanId: MUKERA.id, beanRoastDate: MUKERA.roastDate,
        doseG: 15, waterG: 250, tempC: 92,
        steps: [{ duration: 45, pourTo: 50 }, { duration: 75, pourTo: 250 }],
        createdAt: 1,
      }
      const source = makeRoasterSource(v60, 'https://roaster.example/v60')
      expect(source).toBeDefined()
      // Switch cannot carry a confirmed roaster source: the same claim must not be trusted.
      const switchClaim: Recipe = {
        id: 'switch-roaster', title: 'Switch от обжарщика', method: 'hario-switch',
        beanId: MUKERA.id, beanRoastDate: MUKERA.roastDate,
        doseG: 12, waterG: 200, tempC: 93, steps: SWITCH_STEPS, createdAt: 2,
        roasterSource: { version: 1, url: 'https://roaster.example/switch', planSnapshot: 'not-a-plan' },
      }
      await seed(page, { beans: [MUKERA], recipes: [{ ...v60, roasterSource: source }, switchClaim] })
      await openNewRecipe(page, width)
      await beanSelect(page).selectOption(MUKERA.id)
      await methodSelect(page).selectOption('v60')
      const origin = originPanel(page)
      await expect(origin).toContainText('Рецепт обжарщика')
      await expect(origin).toContainText('https://roaster.example/v60')

      await methodSelect(page).selectOption('hario-switch')
      await expect(origin).toContainText('Базовый план · Базовый рецепт Hario Switch')
      await expect(origin.locator('p').first()).not.toContainText('Рецепт обжарщика')
      await expect(origin).not.toContainText('roaster.example')
      await expectNoOverflow(page)
    })

    test(`Switch records actual time beyond its plan at ${width}px`, async ({ page }, info) => {
      const steps: BrewStep[] = [
        { duration: 40, pourTo: 45, valve: 'open', note: 'Влей 45 г' },
        { duration: 30, pourTo: 140, valve: 'open', note: 'Долей до 140 г' },
        { duration: 75, pourTo: 240, valve: 'closed', note: 'Выдержи' },
        { duration: 60, pourTo: 240, valve: 'open', note: 'Дождись слива' },
      ]
      const saved: Recipe = { id: 'switch-saved', title: 'Switch на две чашки', method: 'hario-switch',
        beanId: MUKERA.id, beanRoastDate: MUKERA.roastDate, doseG: 15, waterG: 240, tempC: 92, steps, createdAt: 1 }
      await seed(page, { beans: [MUKERA], recipes: [saved] })
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await page.goto('/#/brew/switch-saved')
      await dismissNotice(page)
      await page.clock.install()
      await page.getByRole('button', { name: 'Старт', exact: true }).click()
      await page.clock.fastForward(145_000)
      await expect(page.locator('.now')).toContainText('Клапан: открой вручную')
      await page.clock.fastForward(105_000)
      const timer = page.getByRole('timer')
      await expect(timer).toHaveText(/4:1[0-2]/)
      await expect(page.getByText('План · 3:25')).toBeVisible()
      await expect(page.getByText('План закончился. Таймер продолжает идти.')).toBeVisible()
      await expect(page.getByRole('button', { name: /Записать в журнал/ })).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('mukera-switch-overtime.png') })
      await expectNoOverflow(page)

      await page.reload()
      await expect(page.getByText(/Восстановлено незавершённое заваривание/)).toBeVisible()
      await expect(timer).toHaveText(/4:1[0-3]/)
      await page.getByRole('button', { name: 'Продолжить', exact: true }).click()
      await page.clock.fastForward(10_000)
      await page.getByRole('button', { name: 'Завершить заваривание', exact: true }).click()
      await expect(timer).toHaveText(/4:2[0-4]/)
      await page.getByRole('button', { name: /Записать в журнал/ }).click()
      await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
      await page.reload()
      const [cup] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
      expect(cup.steps).toEqual(steps)
      expect(cup.durationS).toBeGreaterThanOrEqual(260)
      expect(cup.durationS).toBeLessThan(265)
    })

    test(`a shown cup is not the saved source unless applied at ${width}px`, async ({ page }) => {
      const v60Cup = {
        ...MUKERA_CUP, id: 'cup-91', title: 'Утренний V60', method: 'v60', tempC: 91, createdAt: 1001,
        doseG: 15, waterG: 250, steps: [{ duration: 45, pourTo: 50 }, { duration: 75, pourTo: 250 }],
      }
      await seed(page, { beans: [MUKERA], logs: [v60Cup], decisions: { [decisionKey(v60Cup)]: 'Повторить' } })
      await openNewRecipe(page, width)
      await beanSelect(page).selectOption(MUKERA.id)
      await expect(originPanel(page)).toContainText('Из твоей истории')
      await expect(originPanel(page)).toContainText('Текущий план: свой. Подсказка ещё не применена.')
      // The suggestion is shown but not taken: the saved plan keeps the user's own temperature.
      await page.getByLabel('Температура, °C', { exact: true }).fill('93')
      await page.getByLabel('Название', { exact: true }).fill('Свой V60')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])
      expect(saved.planOrigin).toMatchObject({ kind: 'manual', source: 'Свой план' })
      expect(JSON.stringify(saved.planOrigin)).not.toMatch(/истори/i)
      await expect(page.locator('.recipe-card').filter({ hasText: 'Свой V60' })).not.toContainText('Из твоей истории')
    })

    test(`an applied cup edited afterwards is marked as edited at ${width}px`, async ({ page }) => {
      const cup91 = { ...MUKERA_CUP, id: 'cup-91', tempC: 91, createdAt: 1001 }
      await seed(page, { beans: [MUKERA], logs: [cup91], decisions: { [decisionKey(cup91)]: 'Повторить' } })
      await openNewRecipe(page, width)
      await beanSelect(page).selectOption(MUKERA.id)
      await methodSelect(page).selectOption('hario-switch')
      await page.getByRole('button', { name: 'Взять настройки', exact: true }).click()
      await expect(page.getByLabel('Температура, °C', { exact: true })).toHaveValue('91')
      await page.getByLabel('Температура, °C', { exact: true }).fill('92')
      await page.getByLabel('Название', { exact: true }).fill('Мукера 92')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])
      expect(saved.planOrigin).toMatchObject({ kind: 'history', source: 'На основе прошлой чашки, с правками' })
      expect(saved.planOrigin.reason).toContain('изменены после применения')
    })

    test(`reopening a saved Switch plan marks only brewing edits at ${width}px`, async ({ page }) => {
      await seed(page, { beans: [MUKERA] })
      await openNewRecipe(page, width)
      await beanSelect(page).selectOption(MUKERA.id)
      await methodSelect(page).selectOption('hario-switch')
      await page.getByRole('button', { name: 'Взять настройки', exact: true }).click()
      await page.getByLabel('Название', { exact: true }).fill('Switch на завтра')
      const save = page.getByRole('button', { name: 'Сохранить', exact: true })
      const saved = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])
      await save.click()
      await expect(page).toHaveURL(/#\/recipes$/)
      const before = await saved()
      expect(before.planOrigin.source).toBe('Базовый рецепт Hario Switch')

      const edit = () => page.goto('/#/brew/' + before.id + '/edit')
      await edit()
      await page.getByLabel('Название', { exact: true }).fill('Утренний Switch')
      await save.click()
      await expect(page).toHaveURL(/#\/recipes$/)
      expect((await saved()).planOrigin).toEqual(before.planOrigin)

      await edit()
      await page.getByLabel('Температура, °C', { exact: true }).fill('91')
      await save.click()
      await expect(page).toHaveURL(/#\/recipes$/)
      expect(await saved()).toMatchObject({
        id: before.id, tempC: 91,
        planOrigin: { kind: 'base', source: 'На основе базового плана, с правками', lotSourceUrl: MUKERA_URL },
      })
      await expect(page.locator('.recipe-card').filter({ hasText: 'Утренний Switch' }))
        .toContainText('Откуда: На основе базового плана, с правками')
    })

    test(`changing the bag after applying drops the old lot origin at ${width}px`, async ({ page }) => {
      const cup91 = { ...MUKERA_CUP, id: 'cup-91', tempC: 91, createdAt: 1001 }
      await seed(page, { beans: [MUKERA, OTHER], logs: [cup91], decisions: { [decisionKey(cup91)]: 'Повторить' } })
      await openNewRecipe(page, width)
      await beanSelect(page).selectOption(MUKERA.id)
      await methodSelect(page).selectOption('hario-switch')
      await page.getByRole('button', { name: 'Взять настройки', exact: true }).click()
      await expect(originPanel(page)).toContainText('Применено · Чашка · Утренний Switch · Повторить')
      await expect(originPanel(page)).not.toContainText('Подсказка ещё не применена.')
      await beanSelect(page).selectOption(OTHER.id)
      await page.getByLabel('Название', { exact: true }).fill('Другая пачка')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)
      const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)[0])
      expect(saved.planOrigin).toMatchObject({ kind: 'manual', source: 'Свой план' })
      expect(saved.planOrigin.lotSourceUrl).toBeUndefined()
      expect(JSON.stringify(saved.planOrigin)).not.toMatch(/Мукера|истори/i)
    })
  }
})

test.describe('Mukera Switch offline repeat', () => {
  for (const width of [320, 390]) {
    test(`a saved Switch plan and its origin survive an offline reload at ${width}px`, async ({ page, context, request }, info) => {
      test.setTimeout(90_000)
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await seed(page, { beans: [MUKERA] })
      expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
      await page.goto('/#/brew/new')
      await dismissNotice(page)
      await beanSelect(page).selectOption(MUKERA.id)
      await methodSelect(page).selectOption('hario-switch')
      await page.getByRole('button', { name: 'Взять настройки', exact: true }).click()
      await page.getByLabel('Название', { exact: true }).fill('Мукера Switch')
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)

      const title = 'Мукера Switch'
      const card = page.locator('.recipe-card').filter({ hasText: title })
      await expect(card).toContainText('Откуда: Базовый рецепт Hario Switch')
      await expect(card).toContainText('Эфиопия Мукера Соакинг')
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toMatchObject([
        { method: 'hario-switch', planOrigin: { kind: 'base', source: 'Базовый рецепт Hario Switch', lotSourceUrl: MUKERA_URL } },
      ])

      // Warm the service worker, then reload with the network cut.
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      await context.setOffline(true)
      await page.reload()
      await dismissNotice(page)
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await expect(card).toContainText('Откуда: Базовый рецепт Hario Switch')
      await expect(card).toContainText('Эфиопия Мукера Соакинг')
      await page.screenshot({ path: info.outputPath('mukera-offline-repeat.png') })

      await card.getByText(title, { exact: true }).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.locator('.timer-facts span')).toHaveText(['12 г кофе', '200 г воды', '93 °C'])
      const why = page.locator('.timer-summary details.timer-origin')
      await expect(why).toHaveCount(1)
      await why.locator('summary').click()
      await expect(why.locator('p')).toBeVisible()
      await expect(why.locator('p')).toContainText('Для лота «Эфиопия Мукера Соакинг» нет подтверждённого рецепта обжарщика.')
      await why.locator('summary').click()
      await expect(page.locator('.pour-plan')).toContainText('Клапан: закрой вручную')
      await expect(page.locator('.pour-plan')).toContainText('Клапан: открой вручную')
      await page.screenshot({ path: info.outputPath('mukera-offline-timer.png') })
      await expectNoOverflow(page)
    })
  }
})

test.describe('Starter origin from the lot card', () => {
  for (const width of [320, 390]) {
    test(`a V60 starter keeps its base origin and survives an offline reload at ${width}px`, async ({ page, context }, info) => {
      test.setTimeout(90_000)
      await seed(page, { beans: [MUKERA] })
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await page.goto('/#/beans/' + MUKERA.id)
      await dismissNotice(page)
      await page.getByRole('button', { name: 'V60', exact: true }).click()
      await page.getByRole('button', { name: '15 г', exact: true }).click()
      const cardOrigin = page.locator('p.small').filter({ hasText: 'Откуда рецепт?' }).first()
      await expect(cardOrigin).toContainText('Стартовый рецепт BrewMate')
      await expect(cardOrigin).toContainText('Учтено: Метод · V60 · Доза · 15 г')
      await expect(cardOrigin).toContainText('не степень обжарки')
      const other = await context.newPage()
      await openNewRecipe(other, width)
      await beanSelect(other).selectOption(MUKERA.id)
      await methodSelect(other).selectOption('v60')
      await expect(originPanel(other)).toContainText('Базовый план · Стартовый рецепт BrewMate')
      await other.close()
      await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()

      await expect(page.getByRole('heading', { name: 'Новый рецепт', exact: true })).toBeVisible()
      const origin = originPanel(page)
      await expect(origin).toBeVisible()
      await expect(origin).toContainText('Базовый план · Стартовый рецепт BrewMate')
      await expect(origin).toContainText('Базовый V60 — на 1 г кофе берём 16 г воды.')
      await expect(origin).toContainText('Tasty Coffee · Эфиопия Мукера Соакинг · для фильтра')
      await expect(origin).toContainText('Это справка о лоте')
      await expect(origin).toContainText('не степень обжарки')
      await expect(origin).not.toContainText('подобран')
      await expect(origin.locator('p').filter({ hasText: 'Учтено:' })).toHaveText('Учтено: Метод · V60 · Доза · 15 г')
      await expect(page.getByLabel('Кофе, г', { exact: true })).toHaveValue('15')
      await expect(page.getByLabel('Вода, г', { exact: true })).toHaveValue('240')
      await expect(page.getByLabel('Температура, °C', { exact: true })).toHaveValue('93')
      await page.screenshot({ path: info.outputPath('starter-origin-v60-editor.png') })
      await expectNoOverflow(page)

      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)
      const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
      expect(saved.planOrigin).toMatchObject({ kind: 'base', source: 'Стартовый рецепт BrewMate' })
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toHaveLength(1)
      await page.goto('/#/brew/' + saved.id)
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.locator('.timer-summary')).toContainText('Откуда: Стартовый рецепт BrewMate')
      await expect(page.locator('.timer-facts span')).toHaveText(['15 г кофе', '240 г воды', '93 °C'])
      await page.screenshot({ path: info.outputPath('starter-origin-v60-timer.png') })

      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      await context.setOffline(true)
      await page.reload()
      await dismissNotice(page)
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.locator('.timer-summary')).toContainText('Откуда: Стартовый рецепт BrewMate')
      const why = page.locator('.timer-summary details.timer-origin')
      await expect(why).not.toHaveAttribute('open', '')
      await why.locator('summary').click()
      await expect(why.getByText('Страница лота «Эфиопия Мукера Соакинг» числа не меняла.', { exact: false })).toBeVisible()
      await why.locator('summary').click()
      await expect(page.locator('.timer-facts span')).toHaveText(['15 г кофе', '240 г воды', '93 °C'])
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toHaveLength(1)
      await page.screenshot({ path: info.outputPath('starter-origin-v60-offline.png') })
      await expectNoOverflow(page)
    })

    test(`a Switch starter names the base plan before Start at ${width}px`, async ({ page, context }, info) => {
      await seed(page, { beans: [MUKERA] })
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await page.goto('/#/beans/' + MUKERA.id)
      await dismissNotice(page)
      await page.getByRole('button', { name: 'Hario Switch', exact: true }).click()
      await page.getByRole('button', { name: '15 г', exact: true }).click()
      const cardOrigin = page.locator('p.small').filter({ hasText: 'Откуда рецепт?' }).first()
      await expect(cardOrigin).toContainText('Базовый рецепт Hario Switch')
      await expect(cardOrigin).toContainText('Учтено: Метод · Hario Switch · Доза · 15 г')
      await page.getByRole('button', { name: 'Создать рецепт', exact: true }).click()

      const origin = originPanel(page)
      await expect(origin).toContainText('Базовый план · Базовый рецепт Hario Switch')
      await expect(origin).toContainText('Базовый план BrewMate для выбранного метода и дозы.')
      await expect(origin).toContainText('Tasty Coffee · Эфиопия Мукера Соакинг · для фильтра')
      await expect(origin.locator('p').filter({ hasText: 'Учтено:' })).toHaveText('Учтено: Метод · Hario Switch · Доза · 15 г')
      await expect(origin).not.toContainText('подобран')
      await page.screenshot({ path: info.outputPath('starter-origin-switch-editor.png') })

      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
      await page.getByRole('button', { name: 'Сохранить', exact: true }).click()
      await expect(page).toHaveURL(/#\/recipes$/)
      const [saved] = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
      await page.goto('/#/brew/' + saved.id)
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.locator('.timer-summary')).toContainText('Откуда: Базовый рецепт Hario Switch')
      await expect(page.locator('.timer-facts span')).toHaveText(['15 г кофе', '251 г воды', '93 °C'])
      await page.screenshot({ path: info.outputPath('starter-origin-switch-timer.png') })

      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      await context.setOffline(true)
      await page.reload()
      await dismissNotice(page)
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.locator('.timer-summary')).toContainText('Откуда: Базовый рецепт Hario Switch')
      await expect(page.locator('.timer-facts span')).toHaveText(['15 г кофе', '251 г воды', '93 °C'])
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toHaveLength(1)
      await page.screenshot({ path: info.outputPath('starter-origin-switch-offline.png') })
      await expectNoOverflow(page)
    })
  }
})

test.describe('Taste-first next trial', () => {
  for (const width of [320, 390]) {
    test(`guided Switch taste asks once and opens one idle trial at ${width}px`, async ({ page }, info) => {
      await seed(page, { beans: [MUKERA], logs: [MUKERA_CUP] })
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await page.goto('/#/journal/' + MUKERA_CUP.id)
      await dismissNotice(page)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.getByRole('group', { name: 'Вкус' }).getByRole('button', { name: 'Кисло', exact: true }).click()
      await expect(page.getByRole('group', { name: 'Вкус' }).getByRole('button', { name: 'Кисло', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await button('Доработать').click()
      const guided = page.locator('.taste-guided')
      await expect(guided).toBeVisible()
      await expect(guided).toContainText('Уже отмечено: Кисло')
      await expect(guided).not.toContainText('Кислота резкая, как лимон, или мягкая, как ягоды?')
      await expect(guided.getByRole('button', { name: 'Попробовать этот вариант' })).toHaveCount(0)
      const improve = guided.getByRole('group', { name: 'Что хочется улучшить' })
      await expect(improve.getByRole('button', { name: 'Мягче кислотность', exact: true })).toBeVisible()
      await improve.getByRole('button', { name: 'Мягче кислотность', exact: true }).click()
      await expect(guided).toContainText('Кислота резкая, как лимон, или мягкая, как ягоды?')
      await page.screenshot({ path: info.outputPath('mukera-taste-01-switch-questions.png') })
      await openGoalChoice(page)
      await improve.getByRole('button', { name: 'Плотнее тело', exact: true }).click()
      const proposal = guided.locator('.taste-trial')
      await proposal.locator('details.compact-explainer > summary').click()
      for (const text of ['Было', 'Проба', 'Не изменится:', 'Что сравнить:', 'Закрытый залив:']) {
        await expect(proposal).toContainText(text)
      }
      await expect(guided.getByText(/кофемолк/i)).toHaveCount(0)
      await page.screenshot({ path: info.outputPath('mukera-taste-02-switch-proposal.png') })
      const before = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))
      await proposal.getByRole('button', { name: 'Попробовать этот вариант' }).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(button('Старт')).toBeEnabled()
      await page.screenshot({ path: info.outputPath('mukera-taste-03-switch-timer.png') })
      const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
      expect(recipes).toHaveLength(1)
      expect(recipes[0]).toMatchObject({ method: 'hario-switch', doseG: MUKERA_CUP.doseG, waterG: 200 })
      expect(recipes[0].trial).toBeUndefined()
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual(before)

      await page.goto('/#/journal/' + MUKERA_CUP.id)
      await expect(page.locator('.taste-guided')).toContainText('Такая проба уже есть')
      await expect(page.locator('.taste-guided').getByRole('button', { name: 'Попробовать этот вариант' })).toHaveCount(0)
      expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toHaveLength(1)
    })

    test(`Switch won't create a 402 g closed pour with unknown capacity at ${width}px`, async ({ page }, info) => {
      const cup = { ...MUKERA_CUP, id: 'switch-383-closed', doseG: 23, waterG: 383,
        steps: [
          { duration: 120, pourTo: 383, valve: 'closed' as const },
          { duration: 60, pourTo: 383, valve: 'open' as const },
        ],
      }
      await seed(page, { beans: [MUKERA], logs: [cup], recipes: [] })
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await page.goto('/#/journal/' + cup.id)
      await dismissNotice(page)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const study = await page.locator('html').getAttribute('data-recipe-study') === 'recipe32'
      await button(study ? 'Да' : 'Доработать').click()
      const guided = page.locator('.taste-guided')
      await guided.getByRole('button', { name: 'Меньше крепости', exact: true }).click()
      const proposal = guided.locator('.taste-trial')
      await expect(proposal.locator('.guided-values strong')).toHaveText(['23 г', '21.8 г'])
      await expect(proposal).toContainText('вода 383 г')
      await expect(proposal).not.toContainText('402 г')
      await expect(page.getByRole('timer')).toHaveCount(0)
      const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
      const logs = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])
      expect(await recipes()).toEqual([])
      await proposal.evaluate(el => el.scrollIntoView({ block: 'start' }))
      await page.screenshot({ path: info.outputPath('mukera-switch-dose-only.png') })
      await button('Попробовать этот вариант').click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      const expected = { method: cup.method, beanId: cup.beanId, doseG: 21.8, waterG: 383, tempC: cup.tempC }
      const plans = await recipes()
      expect(plans).toMatchObject([expected])
      expect(plans[0].steps).toEqual(cup.steps)
      expect(await logs()).toEqual([cup])

      await page.reload()
      await dismissNotice(page)
      await expect(button('Старт')).toBeEnabled()
      expect(await recipes()).toEqual(plans)
      await button('Старт').click()
      await expect(page.getByRole('timer')).not.toHaveText('0:00')
      await button('Пауза').click()
      await page.getByRole('button', { name: /Закончить и записать/ }).click()
      await expect(page).toHaveURL(/#\/journal\//)
      await page.reload()
      const journal = await logs()
      expect(journal).toHaveLength(2)
      expect(journal.find(row => row.id === cup.id)).toEqual(cup)
      const trial = journal.find(row => row.recipeId === plans[0].id)
      expect(trial).toMatchObject(expected)
      expect(trial?.steps).toEqual(cup.steps)
      await expectNoOverflow(page)
    })

    test(`V60 keeps context after settings and offers a new base cup at ${width}px`, async ({ page }, info) => {
      const cup = {
        id: 'v60-cup', title: 'Утренний V60', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
        beanId: MUKERA.id, beanName: MUKERA.name, beanRoastDate: MUKERA.roastDate,
        grind: {
          grinder: { id: 'comandante-c40', label: 'Профиль A', profileId: '01234567-1234-4321-8123-456789abcdef' },
          setting: '24 клика', size: 'medium_fine',
        },
        steps: [{ duration: 45, pourTo: 45 }, { duration: 75, pourTo: 250 }],
        startedAt: 100, durationS: 120, createdAt: 1000,
      }
      await seed(page, { beans: [MUKERA], logs: [cup] })
      await page.addInitScript(() => {
        if (localStorage.getItem('brewmate.grinder.v1')) return
        localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
          grinder: { id: 'comandante-c40', label: 'Профиль B', profileId: 'fedcba98-4321-4321-8123-456789abcdef' },
          calibration: {},
        }))
      })
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
      await page.goto('/#/journal/' + cup.id)
      await dismissNotice(page)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('Доработать').click()
      const guided = page.locator('.taste-guided')
      await expect(guided).toContainText('Сначала выбери, что улучшить')
      await guided.getByRole('button', { name: 'Мягче кислотность', exact: true }).click()
      await expect(guided).toContainText('Кислота резкая, как лимон, или мягкая, как ягоды?')
      await expect(guided.getByRole('group', { name: 'Что известно о чашке', exact: true })).toBeVisible()
      await expect(guided.locator('.taste-question')).toHaveAccessibleName('Кислота резкая, как лимон, или мягкая, как ягоды?')
      await page.screenshot({ path: info.outputPath('acidity.png'), fullPage: true })
      await expect(guided.locator('.taste-question')).not.toContainText(/\d+\s*(°C|г|клик)/)
      await guided.getByRole('button', { name: 'Мягкая', exact: true }).click()
      await expect(guided).toContainText('Числовой совет по кислоте не даю')
      await page.screenshot({ path: info.outputPath('mukera-taste-01-v60-questions.png') })
      await page.getByText('Настроить вручную', { exact: true }).click()
      const grinderNote = page.locator('.taste-grinder')
      await expect(grinderNote).toContainText('Исходная кофемолка: Профиль A')
      await expect(grinderNote).toContainText('Сейчас активна Профиль B')
      await expect(grinderNote).toContainText('Точный ID профиля нельзя переактивировать')
      await page.screenshot({ path: info.outputPath('mukera-taste-02-v60-grinder.png') })
      await grinderNote.getByRole('button', { name: 'Открыть настройки кофемолки' }).click()
      await expect(page.getByRole('heading', { name: 'Моя кофемолка' })).toBeVisible()
      await page.goBack()
      await expect(page.getByRole('button', { name: 'Доработать', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.taste-guided')).toContainText('Числовой совет по кислоте не даю')
      await page.screenshot({ path: info.outputPath('mukera-taste-03-v60-return.png') })
      await page.getByText('Настроить вручную', { exact: true }).click()
      const logsBefore = await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
      await page.locator('.taste-grinder').getByRole('button', { name: 'Новая базовая чашка с текущей кофемолкой' }).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(button('Старт')).toBeEnabled()
      await page.screenshot({ path: info.outputPath('mukera-taste-04-v60-new-base.png') })
      const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
      expect(recipes).toHaveLength(1)
      expect(recipes[0].trial).toBeUndefined()
      expect(recipes[0].grind.grinder).toMatchObject({ id: 'comandante-c40', label: 'Профиль B' })
      expect(recipes[0].grind.setting).toBeUndefined()
      expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(logsBefore)
    })
  }
})

test.describe('Astringency experiment without a forced extraction diagnosis', () => {
  for (const width of [320, 390]) for (const method of ['hario-switch', 'v60'] as const) {
    test(`guided dry cup → single grind trial → offline repeat ${method} at ${width}px`, async ({ page, context, request }, info) => {
      test.setTimeout(90_000)
      const grinder = { id: 'timemore-c3-esp', label: 'Домашняя C3 ESP Pro', profileId: '01234567-1234-4321-8123-456789abcdef' }
      const steps: BrewStep[] = method === 'hario-switch'
        ? [{ duration: 150, pourTo: 200, valve: 'closed' }, { duration: 30, pourTo: 200, valve: 'open' }]
        : [{ duration: 45, pourTo: 40 }, { duration: 135, pourTo: 200 }]
      const source: BrewLog = {
        ...MUKERA_CUP, id: 'sweet-dry', title: 'Индонезия · тестовая чашка', method,
        beanId: 'wono', beanName: 'Индонезия Воносалам A', beanRoastDate: '2026-12-09', doseG: 12, waterG: 200, tempC: 92,
        grind: { grinder, setting: '48 кликов', size: 'medium' }, steps, durationS: 220,
        notes: 'Сладко, тропические и косточковые фрукты, сухое послевкусие.',
        provenance: { version: 1, fields: { notes: { kind: 'user_reported', capturedAtMs: 1000 } } },
      }
      await seed(page, { beans: [{ id:'wono', name:'Индонезия Воносалам A', roastDate:'2026-12-09', createdAt:10 }], logs: [source], recipes: [] })
      await page.addInitScript(grinder => {
        if (!localStorage.getItem('brewmate.grinder.v1')) localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
      }, grinder)
      await page.setViewportSize({ width, height: 844 })
      expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
      await page.goto('/#/journal/' + source.id)
      await dismissNotice(page)
      const button = (name:string) => page.getByRole('button', { name, exact: true })
      const readRecipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!) as Recipe[])
      const readLogs = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!) as BrewLog[])
      const guided = page.locator('.taste-guided')
      const proposal = guided.locator('.taste-trial')
      await button('Доработать').click()
      const liked = guided.locator('details.taste-liked')
      await expect(liked).not.toHaveAttribute('open')
      await liked.locator('summary').click()
      await guided.getByRole('button', { name: 'Сладость', exact: true }).click()
      await guided.getByRole('button', { name: 'Фруктовость', exact: true }).click()
      await liked.locator('summary').click()
      await expect(liked.locator('summary')).toContainText('выбрано: 2')
      await guided.getByRole('button', { name: 'Меньше сухости', exact: true }).click()
      await proposal.locator('details.compact-explainer > summary').click()
      await expect(proposal).toContainText('48 кликов')
      await expect(proposal).toContainText('Не изменится: доза 12 г · вода 200 г · температура 92 °C')
      await expect(proposal).toContainText('меньше ли вяжет, сохранились ли сладость и фруктовость')
      await expect(proposal).toContainText('гипотеза')
      const input = guided.getByLabel('Настройка для пробного помола')
      const apply = guided.getByRole('button', { name: 'Попробовать более крупный помол' })
      await expect(input).toHaveValue('')
      await expect(apply).toBeDisabled()
      await input.fill('48 кликов')
      await expect(apply).toBeDisabled()
      await input.fill('50 кликов')
      await expectNoOverflow(page)
      await page.reload()
      await expect(input).toHaveValue('50 кликов')
      await openGoalChoice(page)
      await expect(liked.locator('summary')).toContainText('выбрано: 2')
      await liked.locator('summary').click()
      await expect(guided.getByRole('button', { name: 'Сладость', exact: true })).toHaveAttribute('aria-pressed','true')
      await liked.locator('summary').click()
      await proposal.scrollIntoViewIfNeeded()
      await proposal.screenshot({path:info.outputPath('coarser-hypothesis.png')})
      // Refuse the actual recipe write and keep the original cup and visible input.
      await page.evaluate(() => {
        const original = Storage.prototype.setItem
        Storage.prototype.setItem = function(key, value) {
          if (key === 'brewmate.recipes.v1') throw new Error('test quota')
          original.call(this,key,value)
        }
      })
      await apply.click()
      await expect(page.getByText('Проба не сохранена. Проверьте хранилище и обновите список рецептов.',{exact:true})).toBeVisible()
      await expect(input).toHaveValue('50 кликов')
      expect(await readRecipes()).toEqual([])
      expect(await readLogs()).toEqual([source])
      expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('brewmate.trial-source.v1.')))).toEqual([])
      await page.reload()
      await expect(input).toHaveValue('50 кликов')
      await apply.click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      const [trial] = await readRecipes()
      expect(trial).toMatchObject({method, doseG:12,waterG:200,tempC:92,steps,grind:{...source.grind,setting:'50 кликов'}})
      expect(await readLogs()).toEqual([source])
      await page.goto('/#/journal/' + source.id)
      await expect(guided).toContainText('Такая проба уже есть')
      await expect(apply).toHaveCount(0)
      await page.getByRole('button',{name:/Продолжить пробу · помол/}).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
      await context.setOffline(true)
      await page.reload()
      await expect(button('Старт')).toBeEnabled()
      await page.clock.install()
      await button('Старт').click()
      await page.clock.fastForward(221_000)
      if (method === 'hario-switch') await button('Завершить заваривание').click()
      await page.getByRole('button',{name:/Записать в журнал/}).click()
      await expect(page.getByLabel('Заметка о вкусе или следующей пробе')).toBeVisible()
      await page.getByLabel('Заметка о вкусе или следующей пробе').fill('Сухость меньше, сладость осталась.')
      await page.getByText('Сравнить с исходной чашкой',{exact:true}).click()
      const comparison = page.locator('.journal-comparison')
      await expect(comparison).toContainText(/Одна проба не (объясняет разницу во вкусе|доказывает причину различия вкуса)/)
      await expect(comparison).toContainText('Сухость меньше, сладость осталась.')
      await expect(comparison).toContainText(source.notes!)
      await expect(comparison.getByRole('list',{name:'Что изменилось в плане'}).getByRole('listitem')).toHaveText(['Помол по плану: 48 кликов · средний → 50 кликов · средний'])
      const entries = await readLogs()
      expect(entries).toHaveLength(2)
      expect(entries.find(row=>row.id === source.id)).toEqual(source)
      await button('Повторить').click()
      await button('Сохранить удачный план').click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await page.reload()
      await expect(button('Старт')).toBeEnabled()
      expect(await readLogs()).toHaveLength(2)
      const saved = (await readRecipes()).find(row=>page.url().endsWith(row.id))
      expect(saved).toMatchObject({ method, doseG:12,waterG:200,tempC:92,steps,grind:{...source.grind,setting:'50 кликов'} })
      await expectNoOverflow(page)
    })
  }
  for (const width of [320,390]) test(`unknown V60 grinder has no invented clicks at ${width}px`, async ({page}) => {
    const source = {...MUKERA_CUP,id:'unknown-dry',method:'v60',grind:{setting:'48 кликов'},steps:[{duration:180,pourTo:210}]}
    await seed(page,{logs:[source],recipes:[]})
    await page.setViewportSize({width,height:844})
    await page.goto('/#/journal/'+source.id)
    await dismissNotice(page)
    await page.getByRole('button',{name:'Доработать',exact:true}).click()
    const guided=page.locator('.taste-guided')
    await guided.getByRole('button',{name:'Меньше сухости',exact:true}).click()
    await expect(guided).toContainText('Сначала нужна новая базовая чашка')
    await expect(guided.getByLabel('Настройка для пробного помола')).toHaveCount(0)
    await expect(guided.getByRole('button',{name:'Новая базовая чашка с текущей кофемолкой'})).toBeVisible()
    await openGoalChoice(page)
    await guided.getByRole('button',{name:'Больше сладости',exact:true}).click()
    await expect(guided).toContainText('Проверить сладость при остывании')
    await openGoalChoice(page)
    await guided.getByRole('button',{name:'Меньше горечи',exact:true}).click()
    await expect(guided).toContainText('Числовой совет по горечи не даю')
    await expectNoOverflow(page)
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))).toEqual([])
  })
})

test.describe('Positive taste goals', () => {
  for (const width of [320, 390, 786]) test(`taste goals name the desired next cup at ${width}px`, async ({ page }, info) => {
    const source = { ...MUKERA_CUP, id: 'qa-taste-target', title: 'QA V60', method: 'v60', doseG: 15, waterG: 250,
      steps: [{ duration: 180, pourTo: 250 }] }
    await seed(page, { logs: [source], recipes: [] })
    await page.setViewportSize({ width, height: 844 })
    await page.goto('/#/journal/' + source.id)
    await dismissNotice(page)
    await page.getByRole('button', { name: 'Доработать', exact: true }).click()
    const guided = page.locator('.taste-guided')
    const goals = guided.getByRole('group', { name: 'Что хочется улучшить' })
    await expect(goals.getByRole('button')).toHaveText(['Меньше крепости','Плотнее тело','Мягче кислотность','Меньше горечи','Меньше сухости','Больше сладости'])
    await goals.getByRole('button', { name: 'Больше сладости', exact: true }).click()
    await expect(guided).toContainText('Проверить сладость при остывании')
    await openGoalChoice(page)
    await goals.getByRole('button', { name: 'Плотнее тело', exact: true }).click()
    const proposal = guided.locator('.taste-trial')
    await proposal.locator('details.compact-explainer > summary').click()
    await expect(proposal.locator('dt')).toHaveText(['Было','Проба'])
    await expect(proposal).toContainText('Кофе 15.8 г · вода 250 г')
    await expect(proposal).toContainText('Проверить более насыщенную чашку')
    await expect(proposal).toContainText('Сравни насыщенность и тело')
    await expectNoOverflow(page)
    await guided.screenshot({ path: info.outputPath('taste-goals.png') })
    const original = await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
    await proposal.getByRole('button', { name: 'Попробовать этот вариант' }).click()
    await expect(page.getByRole('timer')).toHaveText('0:00')
    expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toEqual(original)
    const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1')!))
    expect(recipes).toHaveLength(1)
    expect(recipes[0]).toMatchObject({ method: 'v60', doseG: 15.8, waterG: 250, tempC: source.tempC })
  })
})
