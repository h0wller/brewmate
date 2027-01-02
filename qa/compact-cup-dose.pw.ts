import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { createBrewLogProvenance } from '../src/brewlog/provenance'
import type { BrewLog, Recipe } from '../src/types'

const KEYS = {
  logs: 'brewmate.logs.v1', recipes: 'brewmate.recipes.v1', measurements: 'brewmate.extraction-records.v1',
  ledger: 'brewmate.bag-ledger.v1', beans: 'brewmate.beans.v1', deleted: 'brewmate.deleted.v1',
}
const snapshot = (page: Page) => page.evaluate(() => Object.fromEntries(
  Object.keys(localStorage).sort().map(key => [key, localStorage.getItem(key)]),
))
async function expectBuildMode(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.recipeStudy ?? ''))
    .toBe(process.env.VITE_BM_RECIPE_STUDY === '1' ? 'recipe32' : '')
}
async function openMeasurements(page: Page, study: boolean) {
  if (study) {
    const add = page.getByRole('button', { name: 'Добавить замер', exact: true })
    if (await add.isVisible()) { await add.focus(); await page.keyboard.press('Enter') }
  } else {
    const summary = page.locator('summary').filter({ hasText: /^Измерения TDS и EY$/ })
    if (!await summary.evaluate(el => (el.parentElement as HTMLDetailsElement | null)?.open)) {
      await summary.focus(); await page.keyboard.press('Enter')
    }
  }
}
const measurementPanel = (page: Page, study: boolean) =>
  page.getByRole('region', { name: study ? 'Замер TDS и EY' : 'Экстракция', exact: true })
async function openStoredDecision(page: Page, study: boolean) {
  if (!study) return
  const stored = page.getByRole('region', { name: 'Быстрая оценка' }).locator('details.guided-stored-decision')
  if (await stored.count() && !await stored.evaluate(el => (el as HTMLDetailsElement).open)) {
    await stored.locator(':scope > summary').focus()
    await page.keyboard.press('Enter')
  }
}
type BackupRecord = {
  version: 1; id: string; logId: string
  cupAnchor?: { createdAt: number; startedAt: number }
  measurement: Record<string, unknown>
}
async function readV4Backup(path: string) {
  const exported = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  expect(Object.keys(exported).sort()).toEqual(['app', 'ledger', 'version', 'wire'])
  expect(exported).toMatchObject({ app: 'brewmate-measurements-backup', version: 4 })
  expect(typeof exported.wire).toBe('string')
  expect(typeof exported.ledger).toBe('string')
  expect(exported).not.toHaveProperty('rawExtractionRecordsRecovery')
  const inner = JSON.parse(exported.wire as string) as { app: string; version: number; data: Record<string, unknown> }
  expect(Object.keys(inner).sort()).toEqual(['app', 'data', 'version'])
  expect(inner.app).toBe('brewmate-measurements-backup')
  expect([1, 2, 3]).toContain(inner.version)
  expect(inner.data).toMatchObject({ app: 'brewmate', version: 1 })
  expect(inner.data).not.toHaveProperty('rawExtractionRecordsRecovery')
  expect(Array.isArray(inner.data.extractionRecords)).toBe(true)
  return {
    ledger: exported.ledger as string,
    records: inner.data.extractionRecords as BackupRecord[],
  }
}
const remainingMg = (ledgerText: string) => {
  const actions = JSON.parse(ledgerText) as { kind: string; initialMg?: number; actualMg?: number }[]
  const initial = actions.find(action => action.kind === 'open')?.initialMg
  expect(initial).toBe(200000)
  return initial! - actions.filter(action => action.kind === 'confirm').reduce((sum, action) => sum + (action.actualMg ?? 0), 0)
}

test('Moccamaster dose comes from this brew, not its live recipe or water amount', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const log: BrewLog = {
    id: 'moccamaster-cup', title: 'Проба Moccamaster', recipeId: 'live-recipe', method: 'moccamaster',
    doseG: 65, waterG: 1002, tempC: 96, durationS: 1, startedAt: 1000, createdAt: 2000,
    steps: [{ duration: 30, pourTo: 50, note: 'Смочить кофе' }, { duration: 270, pourTo: 1002, note: 'Дождаться окончания' }],
  }
  await page.addInitScript(log => {
    if (!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1', JSON.stringify([log]))
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([{
      id: log.recipeId, title: 'Отредактированный Moccamaster', method: log.method,
      doseG: 55, waterG: log.waterG, tempC: log.tempC, steps: log.steps, createdAt: 3000,
    }]))
  }, { ...log, provenance: createBrewLogProvenance(log, 2000) })
  await page.goto('/#/journal/moccamaster-cup')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()

  const study = await page.evaluate(() => document.documentElement.dataset.recipeStudy === 'recipe32')
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  const question = decision.getByRole('heading', { name: 'Хочешь улучшить?' })
  await expect(question).toBeVisible()
  // The primary question and its answers stay compact; secondary record
  // controls live below them (and are collapsible in the Study layout).
  const questionBox = await question.boundingBox()
  const answersBox = await decision.getByRole('group', { name: 'Хочешь улучшить?' }).boundingBox()
  expect(questionBox && answersBox && answersBox.y + answersBox.height - questionBox.y).toBeLessThan(160)
  const stored = decision.locator('details.guided-stored-decision')
  if (study && await stored.count() && !await stored.evaluate(el => (el as HTMLDetailsElement).open))
    await stored.locator(':scope > summary').click()
  await decision.getByRole('button', { name: 'Повторить', exact: true }).click()
  await expect(decision.getByRole('button', { name: 'Сохранить удачный план' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Как получилась чашка?' })).toBeVisible()
  await page.getByRole('button', { name: 'Оценка: 4 из 5' }).click()
  const notes = page.getByLabel('Заметка о вкусе или следующей пробе')
  await notes.fill('Карамель. Повторить.')
  const details = page.getByText('Детали заваривания', { exact: true })
  await expect(page.getByLabel('Зерно', { exact: true })).not.toBeVisible()
  await details.focus()
  await page.keyboard.press('Enter')
  await expect(page.getByLabel('Зерно', { exact: true })).toBeVisible()
  await expect(page.getByText('Температура по плану: 96 °C')).toBeVisible()
  const plan = page.getByRole('region', { name: 'Шаги по плану' })
  await expect(plan.getByText('Показаний весов нет. Ниже только план этой чашки.')).toBeVisible()
  await expect(plan.getByRole('listitem')).toHaveText([
    'Смочить кофе0:00 → 0:30 · 50 г воды к концу шага',
    'Дождаться окончания0:30 → 5:00 · 1002 г воды к концу шага',
  ])
  await details.click()
  await expect(page.getByLabel('Зерно', { exact: true })).not.toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)

  if (study) await page.getByRole('button', { name: 'Добавить замер', exact: true }).click()
  else await page.getByText('Измерения TDS и EY', { exact: true }).click()
  const panel = page.getByRole('region', { name: study ? 'Замер TDS и EY' : 'Экстракция', exact: true })
  const dose = panel.getByLabel('Фактическая доза, г (необязательно)', { exact: true })
  const mass = panel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true })
  await expect(dose).not.toBeVisible()
  const doseSummary = panel.locator('summary').filter({ hasText: 'Рассчитать EY' })
  await expect(doseSummary).toHaveText('Рассчитать EY или записать массы · доза по плану 65 г, не подтверждена')
  await doseSummary.click()
  await expect(dose).toHaveValue('')
  await expect(dose).toHaveAttribute('placeholder','По плану: 65 г')
  await expect(mass).toHaveValue('')
  await panel.getByLabel('TDS напитка, %', { exact: true }).fill('1,3')
  await mass.fill('900')
  await panel.getByRole('checkbox', { name: 'Я использовал 65 г кофе' }).check()
  await panel.getByRole('button', { name: 'Сохранить замер', exact: true }).click()
  await expect(panel.getByRole('listitem')).toContainText('расчётный EY 18%')
  await expect(dose).toHaveValue('')
  await expect(dose).toHaveAttribute('placeholder','По плану: 65 г')
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!)[0])
  expect(saved).toMatchObject({ doseG: 65, rating: 4, notes: 'Карамель. Повторить.' })
  const measurementBytes = await page.evaluate(() => localStorage.getItem('brewmate.extraction-records.v1'))
  await page.reload()
  await expect(notes).toHaveValue('Карамель. Повторить.')
  if (!study) {
    const disclosure = page.getByText('Измерения TDS и EY', { exact: true })
    if (!await disclosure.evaluate(el => el.parentElement?.hasAttribute('open'))) await disclosure.click()
  }
  await expect(panel.getByRole('listitem')).toContainText('расчётный EY 18%')
  expect(await page.evaluate(() => localStorage.getItem('brewmate.extraction-records.v1'))).toBe(measurementBytes)
})

for (const width of [320, 390]) test(`Moccamaster 57/55 g cycle: 1.73% EY, mass-only cup, repeat choice and restore · ${width}px`, async ({ page }, info) => {
  test.setTimeout(60_000)
  const study = process.env.VITE_BM_RECIPE_STUDY === '1'
  await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
  const lot = { id: 'moccamaster-lot', name: 'Кения QA', origin: 'Кения', roastDate: '2026-10-10', notes: '', createdAt: 1 }
  const steps = [{ duration: 300, pourTo: 1000, note: 'Дождаться окончания' }]
  const plan: Recipe = {
    id: 'moccamaster-plan', title: 'Moccamaster · 57 г', method: 'moccamaster', beanId: lot.id,
    beanRoastDate: lot.roastDate, doseG: 57, waterG: 1000, tempC: 93, steps, createdAt: 1,
  }
  const baseLog = {
    id: 'moccamaster-cup-57', title: 'Проба Moccamaster 57', recipeId: plan.id, beanId: lot.id,
    method: 'moccamaster' as const, doseG: 57, waterG: 1000, tempC: 93, durationS: 300,
    startedAt: 1000, createdAt: 2000, steps,
  }
  const cup = { ...baseLog, provenance: createBrewLogProvenance(baseLog, 2000) }
  await page.addInitScript(({ plan, lot, cup }) => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([lot]))
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup]))
  }, { plan, lot, cup })
  await page.goto('/#/journal/' + cup.id)
  await expectBuildMode(page)
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const decisionRegion = page.getByRole('region', { name: 'Быстрая оценка' })
  const questionBox = await decisionRegion.getByRole('heading', { name: 'Хочешь улучшить?' }).boundingBox()
  const answersBox = await decisionRegion.getByRole('group', { name: 'Хочешь улучшить?' }).boundingBox()
  expect(questionBox && answersBox && answersBox.y + answersBox.height - questionBox.y).toBeLessThan(160)

  // One bag, 57 g consumed from it. The dose that enters the brewer (55 g)
  // is recorded separately from package consumption.
  const bag = page.locator('details.log-view-disclosure').filter({ has: page.locator('summary', { hasText: 'Пачка кофе' }) })
  await bag.locator(':scope > summary').click()
  await bag.getByRole('button', { name: 'Добавить пачку', exact: true }).click()
  await bag.getByLabel('Уникальная метка пачки').fill('A')
  await bag.getByLabel('Масса до расхода, г').fill('200')
  await bag.getByRole('button', { name: 'Сохранить пачку', exact: true }).click()
  await expect(bag.getByRole('status')).toHaveText('Пачка добавлена. Расход не списан.')
  await bag.getByRole('button', { name: 'Учесть расход', exact: true }).click()
  const bagDose = bag.getByLabel('Фактический расход из пачки, г')
  await bagDose.fill('57')
  await bag.getByRole('button', { name: 'Подтвердить расход', exact: true }).click()
  await expect(bag.getByRole('status')).toHaveText('Расход сохранён.')
  await expect(bag.getByText('Остаток 143 г', { exact: true })).toBeVisible()
  await expect(bag.locator(':scope > summary')).toContainText('учтено 57 г')
  const bagAfterCharge = await page.evaluate(key => localStorage.getItem(key), KEYS.ledger)
  expect(JSON.parse(bagAfterCharge!)).toEqual([
    { kind: 'open', bag: 'A', bean: lot.id, initialMg: 200000 },
    { kind: 'confirm', bag: 'A', revision: 0, actualMg: 57000, cup: { id: cup.id, createdAt: cup.createdAt, startedAt: cup.startedAt, beanId: lot.id } },
  ])
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)

  // 55 g actual dry dose in 900 g beverage with 1.73% TDS: EY uses 55 g (28.31%), not 57 g.
  await openMeasurements(page, study)
  const panel = measurementPanel(page, study)
  const dose = panel.getByLabel('Фактическая доза, г (необязательно)', { exact: true })
  const mass = panel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true })
  await expect(dose).not.toBeVisible()
  const doseSummary = panel.locator('summary').filter({ hasText: 'Рассчитать EY' })
  await expect(doseSummary).toHaveText('Рассчитать EY или записать массы · доза по плану 57 г, не подтверждена')
  await doseSummary.focus()
  await page.keyboard.press('Enter')
  await expect(dose).toHaveValue('')
  await expect(dose).toHaveAttribute('placeholder', 'По плану: 57 г')
  await dose.fill('55')
  await mass.fill('900')
  await panel.getByLabel('TDS напитка, %', { exact: true }).fill('1,73')
  await panel.getByRole('button', { name: 'Сохранить замер', exact: true }).click()
  await expect(panel.getByRole('listitem')).toContainText('TDS 1,73%')
  await expect(panel.getByRole('listitem')).toContainText('расчётный EY 28,31%')
  await expect(panel.getByRole('listitem')).not.toContainText('27,32%')
  const savedFirst = await page.evaluate(({ logs, measurements }) => ({
    logs: localStorage.getItem(logs), measurements: localStorage.getItem(measurements),
  }), { logs: KEYS.logs, measurements: KEYS.measurements })
  const firstRecords = JSON.parse(savedFirst.measurements!) as { logId: string; measurement: Record<string, unknown> }[]
  expect(firstRecords).toHaveLength(1)
  expect(firstRecords[0]).toMatchObject({
    logId: cup.id,
    measurement: { version: 1, actualDryDose: { grams: 55, source: 'user_reported' }, beverageMass: { grams: 900, source: 'user_reported' } },
  })
  expect((firstRecords[0].measurement as { readings: { tdsPercent: number }[] }).readings[0].tdsPercent).toBe(1.73)

  // Editing the live recipe must not rewrite the historical cup, its plan or its dose.
  await page.evaluate(key => {
    const [live] = JSON.parse(localStorage.getItem(key)!) as Recipe[]
    localStorage.setItem(key, JSON.stringify([{
      ...live, title: 'Отредактированный Moccamaster', doseG: 40, waterG: 700, tempC: 90,
      steps: [{ duration: 120, pourTo: 700, note: 'Новый шаг' }],
    }]))
  }, KEYS.recipes)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Проба Moccamaster 57', exact: true })).toBeVisible()
  const planFacts = page.getByLabel('План и время')
  await expect(planFacts).toContainText('57 г')
  await expect(planFacts).toContainText('1000 г')
  await page.getByText('Детали заваривания', { exact: true }).click()
  await expect(page.getByText('Температура по плану: 93 °C')).toBeVisible()
  const plannedSteps = page.getByRole('region', { name: 'Шаги по плану' })
  await expect(plannedSteps.getByRole('listitem')).toHaveText(['Дождаться окончания0:00 → 5:00 · 1000 г воды к концу шага'])
  await openMeasurements(page, study)
  await expect(measurementPanel(page, study).getByRole('listitem')).toContainText('расчётный EY 28,31%')
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.logs)).toBe(savedFirst.logs)
  expect(await page.evaluate(key => localStorage.getItem(key), KEYS.measurements)).toBe(savedFirst.measurements)

  // Repeat asks which dose to use. Cancel writes nothing; choosing 55 g copies
  // the historical conditions, not the edited live recipe.
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  await openStoredDecision(page, study)
  const repeatMark = decision.getByRole('button', { name: 'Повторить', exact: true })
  await repeatMark.click()
  const savePlan = decision.getByRole('button', { name: 'Сохранить удачный план', exact: true })
  await expect(savePlan).toBeVisible()
  await decision.scrollIntoViewIfNeeded()
  await expect(savePlan).toBeInViewport()
  const beforeRepeat = await snapshot(page)
  await savePlan.focus()
  await page.keyboard.press('Enter')
  const dialog = page.getByRole('dialog', { name: 'Какую дозу взять для повтора?' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Фактическая доза: 55 г', exact: true })).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Доза по плану: 57 г', exact: true })).toBeVisible()
  await expect(dialog).toContainText('не расход из пачки')
  expect(await snapshot(page)).toEqual(beforeRepeat)
  await dialog.getByRole('button', { name: 'Отмена', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(await snapshot(page)).toEqual(beforeRepeat)
  await savePlan.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: 'Фактическая доза: 55 г', exact: true }).click()
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  const afterRepeat = await snapshot(page)
  const [repeated] = JSON.parse(afterRepeat[KEYS.recipes]!) as Recipe[]
  expect(repeated.title).toBe('Повтор · Проба Moccamaster 57')
  expect(repeated).toMatchObject({
    method: 'moccamaster', doseG: 55, waterG: 1000, tempC: 93, beanId: lot.id,
    steps: [{ duration: 300, pourTo: 1000, note: 'Дождаться окончания' }],
  })
  expect(repeated.id).not.toBe(plan.id)
  expect(afterRepeat[KEYS.logs]).toBe(savedFirst.logs)
  expect(afterRepeat[KEYS.measurements]).toBe(savedFirst.measurements)
  expect(afterRepeat[KEYS.ledger]).toBe(bagAfterCharge)

  // Brew the repeated cup, then record only the masses with an empty TDS field.
  // It must stay a V2 mass observation without an invented EY.
  await page.clock.install()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.fastForward(300_000)
  await expect(page.getByRole('timer')).toHaveText('5:00')
  const finish = page.getByRole('button', { name: 'Завершить заваривание', exact: true })
  if (await finish.isVisible()) await finish.click()
  await page.getByRole('button', { name: /Записать в журнал/i }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const secondLogs = JSON.parse(await page.evaluate(key => localStorage.getItem(key), KEYS.logs) ?? '[]') as BrewLog[]
  const secondCup = secondLogs.find(row => row.id !== cup.id)
  expect(secondCup).toMatchObject({ recipeId: repeated.id, doseG: 55, waterG: 1000, tempC: 93 })
  await openMeasurements(page, study)
  const secondPanel = measurementPanel(page, study)
  await secondPanel.locator('summary').filter({ hasText: 'Рассчитать EY' }).focus()
  await page.keyboard.press('Enter')
  const secondDose = secondPanel.getByLabel('Фактическая доза, г (необязательно)', { exact: true })
  const secondMass = secondPanel.getByLabel('Масса напитка без тары, г (необязательно)', { exact: true })
  await expect(secondPanel.getByLabel('TDS напитка, %', { exact: true })).toHaveValue('')
  await secondDose.fill('55')
  await secondMass.fill('900')
  await expect(secondPanel.getByText(/Сохранится фактическая доза и масса напитка, без TDS и EY/)).toBeVisible()
  await secondPanel.getByRole('button', { name: 'Сохранить замер', exact: true }).click()
  await expect(secondPanel.getByRole('listitem')).toContainText('фактическая доза 55 г · напиток 900 г; со слов пользователя. TDS не записан, EY не рассчитано.')
  await expect(secondPanel).not.toContainText('расчётный EY')
  const afterSecond = await snapshot(page)
  const records = JSON.parse(afterSecond[KEYS.measurements]!) as { logId: string; measurement: Record<string, unknown> }[]
  expect(records).toHaveLength(2)
  const secondRecord = records.find(record => record.logId === secondCup!.id)!
  expect(secondRecord.measurement).toMatchObject({
    version: 2, actualDryDose: { grams: 55, source: 'user_reported' }, beverageMass: { grams: 900, source: 'user_reported' },
  })
  expect(Object.keys(secondRecord.measurement).sort()).toEqual(['actualDryDose', 'beverageMass', 'version'])

  // Reload keeps both measurements and the single 57 g bag charge.
  await page.reload()
  await openMeasurements(page, study)
  await expect(measurementPanel(page, study).getByRole('listitem')).toContainText('TDS не записан, EY не рассчитано.')
  await page.goto('/#/journal/' + cup.id)
  const bagAfterReload = page.locator('details.log-view-disclosure').filter({ has: page.locator('summary', { hasText: 'Пачка кофе' }) })
  await bagAfterReload.locator(':scope > summary').click()
  await expect(bagAfterReload.getByText('Расход уже учтён из пачки «A».', { exact: false })).toBeVisible()
  await expect(bagAfterReload.locator(':scope > summary')).toContainText('учтено 57 г')
  expect((await snapshot(page))[KEYS.ledger]).toBe(bagAfterCharge)
  expect((await snapshot(page))[KEYS.measurements]).toBe(afterSecond[KEYS.measurements])
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0)

  // Export and restore the same backup twice: restoration brings back both
  // records and the single charge; re-importing must not duplicate either.
  await page.goto('/#/settings')
  const backup = page.getByRole('region', { name: 'Резервная копия' })
  const pending = page.waitForEvent('download')
  await backup.getByRole('button', { name: 'Скачать копию', exact: true }).click()
  const path = info.outputPath('moccamaster-57-55-backup.json')
  await (await pending).saveAs(path)
  const firstBackup = await readV4Backup(path)
  expect(firstBackup.ledger).toBe(bagAfterCharge)
  expect(firstBackup.records).toEqual(JSON.parse(afterSecond[KEYS.measurements]!))
  expect(firstBackup.records).toHaveLength(2)
  const exportedFirst = firstBackup.records.find(record => record.logId === cup.id)!
  const exportedSecond = firstBackup.records.find(record => record.logId === secondCup!.id)!
  expect(exportedFirst.cupAnchor).toEqual({ createdAt: cup.createdAt, startedAt: cup.startedAt })
  expect(exportedSecond.cupAnchor).toEqual({ createdAt: secondCup!.createdAt, startedAt: secondCup!.startedAt })
  expect(exportedFirst.measurement).toMatchObject({
    version: 1, actualDryDose: { grams: 55, source: 'user_reported' }, beverageMass: { grams: 900, source: 'user_reported' },
  })
  expect(exportedSecond.measurement).toMatchObject({
    version: 2, actualDryDose: { grams: 55, source: 'user_reported' }, beverageMass: { grams: 900, source: 'user_reported' },
  })
  expect(remainingMg(firstBackup.ledger)).toBe(143000)
  await page.evaluate(keys => keys.forEach(key => localStorage.removeItem(key)), [KEYS.logs, KEYS.ledger, KEYS.measurements])
  await page.reload()
  const input = backup.locator('input[type=file]')
  const status = backup.getByRole('status')
  await input.setInputFiles(path)
  await expect(status).toContainText('Импорт завершён')
  await expect(status).toContainText('История пачек подтверждена')
  const restored = await snapshot(page)
  expect(restored[KEYS.logs]).toBe(afterSecond[KEYS.logs])
  expect(restored[KEYS.ledger]).toBe(bagAfterCharge)
  expect(restored[KEYS.measurements]).toBe(afterSecond[KEYS.measurements])
  expect(JSON.parse(restored[KEYS.measurements]!)).toEqual(firstBackup.records)
  expect(JSON.parse(restored[KEYS.ledger]!)).toHaveLength(2)
  expect(JSON.parse(restored[KEYS.ledger]!).filter((action: { kind: string }) => action.kind === 'confirm')).toHaveLength(1)
  expect(remainingMg(restored[KEYS.ledger]!)).toBe(143000)
  await page.goto('/#/journal')
  await page.goto('/#/settings')
  await page.reload()
  const freshBackup = page.getByRole('region', { name: 'Резервная копия' })
  const freshStatus = freshBackup.getByRole('status')
  await expect(freshStatus).toHaveText('')
  await freshBackup.locator('input[type=file]').setInputFiles(path)
  await expect(freshStatus).toContainText('Импорт завершён')
  const reimported = await snapshot(page)
  expect(reimported).toEqual(restored)
  const reimportedLedger = JSON.parse(reimported[KEYS.ledger]!) as { kind: string }[]
  expect(reimportedLedger).toHaveLength(2)
  expect(reimportedLedger.filter(action => action.kind === 'confirm')).toHaveLength(1)
  expect(remainingMg(reimported[KEYS.ledger]!)).toBe(143000)
  expect(JSON.parse(reimported[KEYS.measurements]!)).toEqual(firstBackup.records)
  const pendingAgain = page.waitForEvent('download')
  await freshBackup.getByRole('button', { name: 'Скачать копию', exact: true }).click()
  const pathAgain = info.outputPath('moccamaster-57-55-backup-again.json')
  await (await pendingAgain).saveAs(pathAgain)
  const reexported = await readV4Backup(pathAgain)
  expect(reexported.ledger).toBe(bagAfterCharge)
  expect(reexported.records).toEqual(firstBackup.records)
  expect(remainingMg(reexported.ledger)).toBe(143000)
})
