import { expect, test, type Page } from '@playwright/test'

// Proposed contract: for «Меньше сухости» Enso may offer a voluntary side-by-side tasting of the
// finished cup, original vs diluted, at similar temperature. No TDS threshold, nothing is written.
// Not offered when the user marked strength as liked (dilution changes it by definition).
// RED on 8a30d777: proposeInCupTasteTrial excludes dryness (inCupTasteTrial.test.ts asserts so).
const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const plan = { id: 'mocca-tds-plan', title: 'Moccamaster · TDS', method: 'moccamaster', doseG: 55, waterG: 950, tempC: 93,
  grind: { size: 'medium_coarse', grinder, setting: '24 клика' }, steps: [{ duration: 360, pourTo: 950 }], createdAt: 1 }

const panelOf = (page: Page) => page.getByRole('region', { name: 'Быстрая оценка' })
const offer = (page: Page) => panelOf(page).getByText('Проверить прямо сейчас · если чашка ещё есть', { exact: true })
const snapshot = (page: Page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).sort().map(k => [k, localStorage.getItem(k)])))

async function measure(page: Page, tds: string) {
  await page.getByLabel('TDS напитка, %').fill(tds)
  const masses = page.locator('details.extraction-masses')
  if (!(await masses.getAttribute('open') !== null)) await masses.locator('summary').click()
  await page.locator('input[name=dryDose]').fill('55')
  await page.locator('input[name=beverageMass]').fill('900')
  await page.locator('form button[type=submit]').click()
}
const records = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.extraction-records.v1') ?? '[]').length)

async function brew(page: Page, readings: string[]) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(({ plan, grinder }) => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
  }, { plan, grinder })
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(plan.title, { exact: true }).click()
  await page.clock.install()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.fastForward(360_000)
  await expect(page.getByRole('timer')).toHaveText('6:00')
  const finish = page.getByRole('button', { name: 'Завершить заваривание', exact: true })
  if (await finish.isVisible()) await finish.click()
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  if (readings.length) {
    await page.getByText('Измерения TDS и EY', { exact: true }).click()
    for (const [i, tds] of readings.entries()) {
      await measure(page, tds)
      await expect.poll(() => records(page)).toBe(i + 1)
    }
    if (readings[0] === '1,73') await expect(page.locator('body')).toContainText('28,31')
  }
  await panelOf(page).getByRole('button', { name: 'Да', exact: true }).click()
}
async function pick(page: Page, goal: string) {
  const button = panelOf(page).getByRole('button', { name: goal, exact: true })
  if (!(await button.isVisible())) await panelOf(page).locator('.guided-goal-choice > summary').click()
  await button.click()
}

test('baseline: dryness stays dryness, grind trial, dose and water untouched', async ({ page }) => {
  await brew(page, ['1,73'])
  await pick(page, 'Меньше сухости')
  await expect(panelOf(page)).toContainText('Цель: Меньше сухости')
  await expect(panelOf(page)).toContainText('Попробуй помол чуть крупнее')
  await expect(panelOf(page)).toContainText('доза 55 г · вода 950 г')
})

test('baseline: the in-cup surface exists for «Меньше крепости»', async ({ page }) => {
  await brew(page, ['1,73'])
  await pick(page, 'Меньше крепости')
  await expect(offer(page)).toBeVisible()
})

for (const [name, readings] of [['TDS 1,73', ['1,73']], ['no measurement', []], ['conflicting readings', ['1,73', '1,20']]] as const) {
  test('contract: voluntary dilution for dryness · ' + name, async ({ page }) => {
    await brew(page, [...readings])
    await pick(page, 'Меньше сухости')
    await expect(panelOf(page)).toContainText('Попробуй помол чуть крупнее')
    const before = await snapshot(page)
    await expect(offer(page)).toBeVisible() // RED
    await offer(page).click()
    await expect(panelOf(page)).toContainText(/готового напитка[^]*той же воды/)
    await expect(panelOf(page)).toContainText('похожей температуре')
    expect(await snapshot(page)).toEqual(before)
  })
}

test('control: liked strength, no dilution offer', async ({ page }) => {
  await brew(page, ['1,73'])
  await panelOf(page).getByText(/Что понравилось/).click()
  await panelOf(page).getByRole('button', { name: 'Крепость', exact: true }).click()
  await pick(page, 'Меньше сухости')
  await expect(panelOf(page)).toContainText('Цель: Меньше сухости')
  await expect(offer(page)).toHaveCount(0)
})
