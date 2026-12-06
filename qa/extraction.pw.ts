import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { BrewLog } from '../src/types'
import { readFile } from 'node:fs/promises'

const key = 'brewmate.extraction-records.v1'
const logKey = 'brewmate.logs.v1'
const cup: BrewLog = {
  id: 'extraction-cup', title: 'V60 — тест', method: 'v60',
  doseG: 15, waterG: 250, tempC: 92, finalG: 220,
  steps: [{ duration: 30, pourTo: 250 }], startedAt: 1, createdAt: 2, updatedAt: 3, durationS: 150,
}
const reading = { version: 1, readings: [{ source: 'manual', instrument: 'difluid-r2', tdsPercent: 1.38, recordedAtMs: 100 }], selectedReadingIndex: 0 }
const record = { version: 1, id: 'prior', logId: cup.id, measurement: reading }

async function open(page: Page, initial: unknown = []) {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.addInitScript(({ cup, initial, key, logKey }) => {
    if (localStorage.getItem('extraction-fixture')) return
    localStorage.setItem(logKey, JSON.stringify([cup]))
    localStorage.setItem(key, JSON.stringify(initial))
    localStorage.setItem('extraction-fixture', 'yes')
  }, { cup, initial, key, logKey })
  await page.goto('/#/journal/' + cup.id)
  await expect(page.getByRole('heading', { name: cup.title })).toBeVisible()
}
const panel = (page: Page) => page.getByRole('region', { name: 'Экстракция' })
const saved = (page: Page) => panel(page).getByRole('list', { name: 'Сохранённые измерения' })
const disk = (page: Page) => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), key)
const fill = async (page: Page, full = true) => {
  await panel(page).getByLabel('TDS 1, %', { exact: true }).fill('1,38')
  if (full) {
    await panel(page).getByLabel('Фактическая доза, г').fill('15')
    await panel(page).getByLabel('Масса напитка, г').fill('220')
  }
}
const save = (page: Page) => panel(page).getByRole('button', { name: 'Сохранить измерение', exact: true })

test('manual reading offline, explicit masses, reload and repeat exclude measurements', async ({ page, context }, testInfo) => {
  await open(page)
  await expect(panel(page)).toBeVisible({ timeout: 3000 })
  expect(await panel(page).getByLabel('Фактическая доза, г').inputValue()).toBe('')
  expect(await panel(page).getByLabel('Масса напитка, г').inputValue()).toBe('')
  await context.setOffline(true)
  await fill(page)
  await expect(panel(page).getByText('20,24%', { exact: true })).toBeVisible()
  expect(await disk(page)).toEqual([])
  await save(page).click()
  await expect(saved(page).getByText('20,24%', { exact: true })).toBeVisible()
  const records = await disk(page)
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({ logId: cup.id, measurement: { selectedReadingIndex: 0, readings: [{ tdsPercent: 1.38, source: 'manual', instrument: 'difluid-r2' }], actualDryDose: { grams: 15 }, beverageMass: { grams: 220 } } })
  expect(await panel(page).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
  await panel(page).scrollIntoViewIfNeeded()
  await panel(page).screenshot({ path: testInfo.outputPath('mobile-extraction.png') })
  await context.setOffline(false)
  await page.reload()
  await expect(saved(page).getByText('20,24%', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Создать рецепт по плану записи' }).click()
  await expect(page.getByRole('button', { name: 'Старт' })).toBeEnabled()
  const recipes = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  expect(recipes[0]).not.toHaveProperty('measurement')
  expect(recipes[0]).not.toHaveProperty('extractionRecords')
  expect(await disk(page)).toEqual(records)
})

test('multiple readings, explicit selection and optional temperature, TDS-only', async ({ page }) => {
  await open(page)
  await expect(panel(page)).toBeVisible({ timeout: 3000 })
  await fill(page, false)
  await panel(page).getByRole('button', { name: 'Добавить показание' }).click()
  await panel(page).getByLabel('TDS 2, %', { exact: true }).fill('1,42')
  await panel(page).getByLabel('Выбрать показание 2').check()
  await panel(page).getByLabel('Температура образца 2').fill('19,5')
  await save(page).click()
  const records = await disk(page)
  expect(records[0].measurement).toMatchObject({ selectedReadingIndex: 1, readings: [{ tdsPercent: 1.38 }, { tdsPercent: 1.42, sampleTemperature: { value: 19.5, unit: 'C' } }] })
  expect(records[0].measurement).not.toHaveProperty('actualDryDose')
  expect(records[0].measurement).not.toHaveProperty('beverageMass')
  await expect(saved(page).getByText('1,42%', { exact: true })).toBeVisible()
})

test('invalid input and storage failure never appear as saved; retry keeps exact observation', async ({ page }) => {
  await open(page)
  await expect(panel(page)).toBeVisible({ timeout: 3000 })
  await panel(page).getByLabel('TDS 1, %', { exact: true }).fill('1,38x')
  await expect(save(page)).toBeDisabled()
  await fill(page)
  // Simulate a committed write whose acknowledgement was lost.
  await page.evaluate(key => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function(k, v) {
      original.call(this, k, v)
      if (k === key) { Storage.prototype.setItem = original; throw new Error('lost acknowledgement') }
    }
  }, key)
  await save(page).click()
  await expect(panel(page).getByRole('alert')).toContainText('Не удалось сохранить')
  expect(await panel(page).getByLabel('TDS 1, %', { exact: true }).inputValue()).toBe('1,38')
  await expect(saved(page).getByText('20,24%', { exact: true })).toHaveCount(0)
  const first = await disk(page)
  expect(first).toHaveLength(1)
  await panel(page).getByRole('button', { name: 'Повторить сохранение измерения' }).click()
  await expect(saved(page).getByText('20,24%', { exact: true })).toBeVisible()
  expect(await disk(page)).toEqual(first)
})

test('unknown nested and unmatched recovery records are not presented as TDS', async ({ page }) => {
  await open(page, { version: 1, records: [{ ...record, measurement: { version: 9, tdsPercent: 99 } }], staged: [{ record: { ...record, id: 'recovery' }, anchor: { createdAt: 999, startedAt: 1 } }] })
  await expect(panel(page)).toBeVisible({ timeout: 3000 })
  await expect(saved(page).getByText('Неподдерживаемый формат измерения')).toBeVisible()
  await expect(saved(page).getByText('1,38%', { exact: true })).toHaveCount(0)
  await expect(saved(page).getByText('99%', { exact: true })).toHaveCount(0)
})

test('new measurement is included in actual backup without local staging metadata', async ({ page }, testInfo) => {
  await open(page)
  await expect(panel(page)).toBeVisible({ timeout: 3000 })
  await fill(page)
  await save(page).click()
  await page.getByRole('button', { name: /Заваривание/ }).click()
  await page.getByRole('button', { name: 'Настройки' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click()])
  const path = testInfo.outputPath('extraction-backup.json')
  await download.saveAs(path)
  const backup = JSON.parse(await readFile(path, 'utf8'))
  expect(backup.extractionRecords).toEqual(await disk(page))
  expect(backup).not.toHaveProperty('stagedExtraction')
})
