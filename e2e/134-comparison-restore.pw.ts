import { expect, test } from '@playwright/test'
import type { BrewLog } from '../src/types'

test.setTimeout(30_000)
const journal = 'brewmate.logs.v1', measurements = 'brewmate.extraction-records.v1'
const selectionKey = 'brewmate.comparison.v1'
const fixture = { title: '', id: '', method: 'v60', doseG: 15, waterG: 250, finalG: 230,
  tempC: 93, steps: [], startedAt: 1, durationS: 150, createdAt: 2 } satisfies BrewLog
const a = { ...fixture, title: 'V60 A', id: 'A' }
const b = { ...fixture, title: 'V60 B', id: 'B', startedAt: 12, createdAt: 13 }
const c = { ...fixture, title: 'V60 C', id: 'C', startedAt: 22, createdAt: 23 }

function manualRecord(cup: BrewLog, id: string, tdsPercent: number, masses?: { dose: number; beverage: number }) {
  return { version: 1, id, logId: cup.id,
    cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt },
    measurement: { version: 1, selectedReadingIndex: 0,
      readings: [{ source: 'manual', instrument: 'other-refractometer', tdsPercent, recordedAtMs: 99 }],
      ...(masses ? {
        actualDryDose: { source: 'user_reported', grams: masses.dose, recordedAtMs: 99 },
        beverageMass: { source: 'user_reported', grams: masses.beverage, recordedAtMs: 99 },
      } : {}) },
  }
}

const saved = [
  manualRecord(a, 'a1', 1.2),
  manualRecord(a, 'a2', 2.0, { dose: 20, beverage: 100 }),
  manualRecord(b, 'b1', 1.4, { dose: 15, beverage: 225 }),
]

test('restores comparison refs offline and asks to choose again when a record is gone', async ({ context, page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const logsJson = JSON.stringify([a, b, c]), recordsJson = JSON.stringify(saved)
  await page.addInitScript(({ journal, measurements, logsJson, recordsJson }) => {
    if (localStorage.getItem('qa134-restore-seeded')) return
    localStorage.setItem(journal, logsJson)
    localStorage.setItem(measurements, recordsJson)
    localStorage.setItem('qa134-restore-seeded', '1')
  }, { journal, measurements, logsJson, recordsJson })
  await page.goto('/#/journal')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await context.setOffline(true)

  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  const panel = page.getByRole('region', { name: 'Сравнение чашек' })
  const firstCup = panel.getByRole('combobox', { name: 'Первая чашка', exact: true })
  const secondCup = panel.getByRole('combobox', { name: 'Вторая чашка', exact: true })
  await firstCup.selectOption('A')
  await secondCup.selectOption('B')
  const table = panel.getByRole('table', { name: 'Сохранённые измерения чашек' })
  const row = (name: RegExp) => table.getByRole('row', { name }).getByRole('cell')
  const picker = panel.getByRole('combobox', { name: 'Замер первой чашки', exact: true })
  await expect(picker.getByRole('option')).toHaveText(['Выбери замер', 'Замер 1 · 1,2% · Другой рефрактометр, вручную', 'Замер 2 · 2% · Другой рефрактометр, вручную'])
  await picker.selectOption({ label: 'Замер 2 · 2% · Другой рефрактометр, вручную' })
  await expect(row(/TDS напитка/)).toHaveText(['2%', '1,4%'])
  await expect(row(/Расчётный EY/)).toHaveText(['10%', '21%'])

  const selection = () => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null'), selectionKey)
  const expected = { version: 1, firstId: 'A', secondId: 'B', firstRecordId: 'a2', secondRecordId: 'b1' }
  await expect.poll(selection).toEqual(expected)
  const bytes = () => page.evaluate(({ journal, measurements, selectionKey }) => ({
    logs: localStorage.getItem(journal),
    records: localStorage.getItem(measurements),
    selection: localStorage.getItem(selectionKey),
  }), { journal, measurements, selectionKey })
  const before = await bytes()
  expect(before.logs).toBe(logsJson)
  expect(before.records).toBe(recordsJson)
  expect(Object.keys(await selection())).toEqual(['version', 'firstId', 'secondId', 'firstRecordId', 'secondRecordId'])

  const reloaded = await page.reload()
  expect(reloaded?.fromServiceWorker()).toBe(true)
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  const restored = page.getByRole('region', { name: 'Сравнение чашек' })
  await expect(restored.getByRole('combobox', { name: 'Первая чашка', exact: true })).toHaveValue('A')
  await expect(restored.getByRole('combobox', { name: 'Вторая чашка', exact: true })).toHaveValue('B')
  await expect(restored.getByRole('combobox', { name: 'Замер первой чашки', exact: true })).toHaveValue('a2')
  const restoredTable = restored.getByRole('table', { name: 'Сохранённые измерения чашек' })
  await expect(restoredTable.getByRole('row', { name: /TDS напитка/ }).getByRole('cell')).toHaveText(['2%', '1,4%'])
  await expect(restoredTable.getByRole('row', { name: /Расчётный EY/ }).getByRole('cell')).toHaveText(['10%', '21%'])
  expect(await bytes()).toEqual(before)

  await page.evaluate(key => {
    const records = JSON.parse(localStorage.getItem(key) ?? '[]')
    localStorage.setItem(key, JSON.stringify(records.filter((record: { id: string }) => record.id !== 'a2')))
  }, measurements)
  await page.reload()
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  const missing = page.getByRole('region', { name: 'Сравнение чашек' })
  await expect(missing.getByText('Первая чашка: Ранее выбранный замер удалён или недоступен. Выбери замер заново.')).toBeVisible()
  const missingPicker = missing.getByRole('combobox', { name: 'Замер первой чашки', exact: true })
  await expect(missingPicker).toHaveValue('')
  await expect(missingPicker.getByRole('option')).toHaveText(['Выбери замер', 'Замер 1 · 1,2% · Другой рефрактометр, вручную'])
  const missingTable = missing.getByRole('table', { name: 'Сохранённые измерения чашек' })
  await expect(missingTable.getByRole('row', { name: /TDS напитка/ }).getByRole('cell')).toHaveText(['—', '1,4%'])
  expect(await selection()).toEqual(expected)
  await missingPicker.selectOption({ label: 'Замер 1 · 1,2% · Другой рефрактометр, вручную' })
  await expect(missing.getByText(/Ранее выбранный замер удалён или недоступен/)).toHaveCount(0)
  await expect(missingTable.getByRole('row', { name: /TDS напитка/ }).getByRole('cell')).toHaveText(['1,2%', '1,4%'])
  await expect(missingTable.getByRole('row', { name: /Расчётный EY/ }).getByRole('cell')).toHaveText(['—', '21%'])
  await expect.poll(selection).toEqual({ ...expected, firstRecordId: 'a1' })

  await page.evaluate(key => {
    const logs = JSON.parse(localStorage.getItem(key) ?? '[]')
    localStorage.setItem(key, JSON.stringify(logs.filter((log: { id: string }) => log.id !== 'B')))
  }, journal)
  await page.reload()
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  const missingCup = page.getByRole('region', { name: 'Сравнение чашек' })
  await expect(missingCup.getByText('Ранее выбранная чашка удалена или недоступна. Выбери чашки заново.')).toBeVisible()
  await expect(missingCup.getByRole('combobox', { name: 'Первая чашка', exact: true })).toHaveValue('A')
  await expect(missingCup.getByRole('combobox', { name: 'Вторая чашка', exact: true })).toHaveValue('')
  await expect(missingCup.getByRole('table', { name: 'Сохранённые измерения чашек' })).toHaveCount(0)
})
