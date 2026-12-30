import { expect, test, type Page, type TestInfo } from '@playwright/test'
import { repeatPlanFromLog } from '../src/brewlog/repeatPlan'
import { triedCups } from '../src/brewlog/triedTrials'
import type { BrewLog, Recipe } from '../src/types'

const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const water = { name: 'Вода A', gh: 60, alkalinity: 40, tds: 100 }
const other = { name: 'Вода B', gh: 120, alkalinity: 70, tds: 200 }
// Synthetic lot: the app compares only cups with a known bean and roast date.
const lot = { id: 'sweet-lot', name: 'Синтетическое зерно', origin: 'Кения', roastDate: '2026-12-10', notes: '', createdAt: 1 }
const source: Recipe = { beanId: lot.id, beanRoastDate: lot.roastDate, id: 'sweet-source', title: 'V60 сладость', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  waterPlan: water, grind: { size: 'medium', grinder, setting: '24 клика' }, createdAt: 1,
  steps: [{ duration: 45, pourTo: 45 }, { duration: 45, pourTo: 150 }, { duration: 90, pourTo: 250 }] }

const card = (page: Page) => page.getByRole('region', { name: 'Быстрая оценка' })
const stored = (page: Page) => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).sort()))
const read = <T>(page: Page, key: string) => page.evaluate(k => JSON.parse(localStorage.getItem(k)!), key) as Promise<T>
// Same wording as the existing bitterness and dryness reviews.
const confirmButton = (page: Page) => card(page).getByRole('button', { name: 'Подтверждаю условия', exact: true })
const sweetness = (page: Page) => card(page).getByRole('group', { name: /сладост/i })
  .filter({ has: page.getByRole('button', { name: /^так же$/i }) })

// Real timer and journal. The actual water is chosen for this cup, not copied from the plan.
async function brew(page: Page, waterId: 'profile:a' | 'profile:b', goal: string) {
  await page.getByRole('combobox', { name: /Вода для этой чашки/ }).selectOption(waterId)
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.fastForward(181_000)
  await page.getByRole('button', { name: /записать в журнал/i }).click()
  await card(page).getByRole('button', { name: 'Да', exact: true }).click()
  await card(page).getByText('Что понравилось?').click()
  await card(page).getByRole('group', { name: 'Что понравилось' }).getByRole('button', { name: 'Аромат', exact: true }).click()
  await card(page).getByRole('button', { name: goal, exact: true }).click()
  await card(page).getByRole('group', { name: 'Что было на самом деле' }).getByRole('button', { name: 'Равномерно', exact: true }).click()
}

async function linkedPair(page: Page, childWater: 'profile:a' | 'profile:b' = 'profile:a', childGoal = 'Больше сладости') {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(([recipe, a, b, bean]) => {
    if (sessionStorage.getItem('seeded')) return
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ ...a, id: 'a' }, { ...b, id: 'b' }]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: recipe.grind?.grinder, calibration: {} }))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([recipe]))
    sessionStorage.setItem('seeded', 'true')
  }, [source, water, other, lot] as const)
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(source.title, { exact: true }).click()
  await page.clock.install()
  await brew(page, 'profile:a', 'Больше сладости')
  await card(page).getByText('Настроить вручную', { exact: true }).click()
  await card(page).getByLabel('Что изменить').selectOption('tempC')
  await card(page).getByLabel('Новая температура воды, °C').fill('94')
  await card(page).getByRole('button', { name: 'Создать пробу с новой температурой', exact: true }).click()
  await page.clock.fastForward(60_000)
  await brew(page, childWater, childGoal)

  const recipes = await read<Recipe[]>(page, 'brewmate.recipes.v1')
  const logs = await read<BrewLog[]>(page, 'brewmate.logs.v1')
  expect([recipes.length, logs.length]).toEqual([2, 2])
  const child = recipes.find(r => r.id !== source.id)!
  const first = logs.find(l => l.recipeId === source.id)!
  const second = logs.find(l => l.recipeId === child.id)!
  // Exact link: this source cup by id and time, not just some recipe.
  expect(await page.evaluate(id => localStorage.getItem('brewmate.trial-source.v1.' + id), child.id))
    .toBe(JSON.stringify([first.id, first.createdAt]))
  expect(second.id).not.toBe(first.id)
  expect(second.startedAt).toBeGreaterThan(first.createdAt)
  expect(second.createdAt).toBeGreaterThan(first.createdAt)
  // The only planned change is 93 → 94.
  const planned = ({ id: _i, createdAt: _c, updatedAt: _u, title: _t, tempC: _v, ...rest }: Recipe) => rest
  expect(planned(child)).toEqual(planned(recipes.find(r => r.id === source.id)!))
  expect([source.tempC, child.tempC]).toEqual([93, 94])
  // Comparability of what actually happened, not only of the plan.
  const facts = (l: BrewLog) => ({ method: l.method, beanId: l.beanId, beanRoastDate: l.beanRoastDate, doseG: l.doseG,
    waterG: l.waterG, grind: l.grind, steps: l.steps, durationS: l.durationS, waterPlan: l.waterPlan })
  expect(facts(second)).toEqual(facts(first))
  expect([first.tempC, second.tempC]).toEqual([93, 94])
  for (const cup of [first, second]) {
    expect([cup.beanId, cup.beanRoastDate]).toEqual([lot.id, lot.roastDate])
    for (const field of ['method', 'doseG', 'waterG', 'tempC', 'grind', 'steps', 'beanId', 'beanRoastDate', 'durationS', 'startedAt'] as const) {
      expect(cup.provenance?.fields?.[field]?.kind, field).toBeTruthy()
      expect(cup.provenance?.fields?.[field]?.kind, field).not.toBe('estimated')
    }
    expect(cup.provenance?.fields?.durationS).toMatchObject({ kind: 'timer' })
  }
  expect(first.waterSnapshot).toMatchObject(water)
  expect(second.waterSnapshot).toMatchObject(childWater === 'profile:a' ? water : other)
  // The app's own gate, called the way temperatureReview.ts calls it.
  const dump = await stored(page)
  const matches = (cup: BrewLog) => triedCups({ ...repeatPlanFromLog(cup)!, tempC: first.tempC }, cup, logs, key => dump[key] ?? null)
    .map(row => row.id)
  expect(matches(second)).toEqual(childWater === 'profile:a' ? [first.id] : [])
}

// Open the same trial cup again and give the same session answers.
async function reopen(page: Page) {
  await page.reload()
  await expect(card(page)).toBeVisible()
  const yes = card(page).getByRole('button', { name: 'Да', exact: true })
  if (await yes.isVisible()) await yes.click()
  const goal = card(page).getByRole('button', { name: 'Больше сладости', exact: true })
  if (await goal.isVisible()) await goal.click()
  const flow = card(page).getByRole('group', { name: 'Что было на самом деле' })
  if (await flow.isVisible()) await flow.getByRole('button', { name: 'Равномерно', exact: true }).click()
  await expect(card(page).getByText('Больше сладости').first()).toBeVisible()
  await expect(card(page).getByRole('button', { name: /^Слив: равномерно/ })).toBeVisible()
}

// Holds on the base: looking around writes nothing, no new numeric trial, manual repeat stays reachable.
async function safe(page: Page, before: Record<string, string>, info: TestInfo) {
  await card(page).screenshot({ path: info.outputPath('child.png') })
  await expect(card(page).locator('.guided-values')).toHaveCount(0)
  await expect(card(page).getByText('Другая проба V60: температура или вливания', { exact: true })).toHaveCount(0)
  await expect(card(page).getByRole('button', { name: /попробовать|заварить пробу|продолжить пробу|(вернуться|повторить).*°C/i })).toHaveCount(0)
  // Open once: a second click would close the panel on the GREEN path.
  if (!(await card(page).getByLabel('Что изменить').isVisible()))
    await card(page).getByText('Настроить вручную', { exact: true }).click()
  await expect(card(page).getByLabel('Что изменить')).toBeVisible()
  expect(await stored(page)).toEqual(before)
}

test('after confirmed comparability asks how sweetness changed', async ({ page }, info) => {
  await linkedPair(page)
  const before = await stored(page)
  await safe(page, before, info)
  await expect(confirmButton(page), 'comparability confirmation').toHaveCount(1)
  await expect(sweetness(page), 'no result question before confirmation').toHaveCount(0)
  await confirmButton(page).click()
  await expect(sweetness(page)).toHaveCount(1)
  await expect(card(page).getByRole('heading', { name: /сладости по сравнению/i })).toBeFocused()
  for (const name of [/больше$/i, /^так же$/i, /меньше$/i, /^не знаю$/i])
    await expect(sweetness(page).getByRole('button', { name })).toHaveCount(1)
  await sweetness(page).getByRole('button', { name: /больше$/i }).click()
  // Aroma stays the stated preference of this session; nothing claims it was preserved.
  await expect(card(page).getByRole('button', { name: 'Аромат', exact: true, includeHidden: true })).toHaveAttribute('aria-pressed', 'true')
  await expect(card(page)).not.toContainText(
    /аромат[^.\n]{0,40}(сохранил|сохран[её]н|остал(?!ьн)|не изменил|на месте)(?![а-я]*\s+ли)|(сохранил|остался)(?![а-я]*\s+ли)[^.\n]{0,40}аромат/i,
    { useInnerText: true })
  await safe(page, before, info)
})

test('unknown answer records nothing and recommends nothing', async ({ page }, info) => {
  await linkedPair(page)
  const before = await stored(page)
  await safe(page, before, info)
  await expect(confirmButton(page), 'comparability confirmation').toHaveCount(1)
  await confirmButton(page).click()
  await sweetness(page).getByRole('button', { name: /^не знаю$/i }).click()
  await safe(page, before, info)
})

test('refusing to confirm asks nothing, also after reopening the cup', async ({ page }, info) => {
  await linkedPair(page)
  const before = await stored(page)
  await reopen(page)
  await safe(page, before, info)
  const refuse = card(page).getByRole('button', { name: 'Не могу подтвердить условия', exact: true })
  await expect(refuse, 'refusal').toHaveCount(1)
  await refuse.click()
  await expect(refuse).toHaveAttribute('aria-pressed', 'true')
  await expect(sweetness(page)).toHaveCount(0)
  await safe(page, before, info)
  await reopen(page)
  // A refusal is not remembered as a confirmation.
  await expect(confirmButton(page)).toHaveCount(1)
  await expect(sweetness(page)).toHaveCount(0)
  await safe(page, before, info)
})

test('skipping the comparison writes nothing and recommends nothing', async ({ page }, info) => {
  await linkedPair(page)
  const before = await stored(page)
  // Skipping is not the same answer as «Не могу подтвердить условия».
  const skip = card(page).getByRole('button', { name: /не сейчас|не сравнивать|пропустить/i })
  await expect(skip, 'skip').toHaveCount(1)
  await skip.click()
  await expect(confirmButton(page)).toHaveCount(0)
  await expect(sweetness(page)).toHaveCount(0)
  await safe(page, before, info)
})

for (const [label, childWater, goal] of [
  ['another goal', 'profile:a', 'Меньше крепости'],
  ['another actual water', 'profile:b', 'Больше сладости'],
] as const) {
  test(`control: ${label} gets no sweetness comparison`, async ({ page }, info) => {
    await linkedPair(page, childWater, goal)
    const before = await stored(page)
    await expect(confirmButton(page)).toHaveCount(0)
    await expect(sweetness(page)).toHaveCount(0)
    await safe(page, before, info)
  })
}

test('control: an uneven flow gets no sweetness comparison', async ({ page }) => {
  await linkedPair(page)
  const flow = card(page).getByRole('group', { name: 'Что было на самом деле' })
  if (!await flow.isVisible()) await card(page).getByRole('button', { name: /^Слив: равномерно/ }).click()
  await flow.getByRole('button', { name: /быстр/i }).click()
  await expect(confirmButton(page)).toHaveCount(0)
  await expect(sweetness(page)).toHaveCount(0)
})
