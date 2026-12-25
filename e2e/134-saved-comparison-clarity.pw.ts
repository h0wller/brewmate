import { expect, test } from '@playwright/test'
import type { BrewLog } from '../src/types'

test.setTimeout(15_000)
const journal = 'brewmate.logs.v1', measurements = 'brewmate.extraction-records.v1'
const fixture = { title: '', id: '', method: 'v60', doseG: 15, waterG: 250, finalG: 250,
  tempC: 93, steps: [], startedAt: 1, durationS: 150, createdAt: 2 } satisfies BrewLog
const a = { ...fixture, title: 'V60 A', id: 'A' }
const b = { ...fixture, title: 'V60 B', id: 'B', startedAt: 12, createdAt: 13 }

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

function bleRecord(cup: BrewLog, id: string, tdsPercent: number, masses: { dose: number; beverage: number }) {
  return { version: 1, id, logId: cup.id,
    cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt },
    measurement: { version: 1, selectedReadingIndex: 0,
      readings: [{
        source: 'ble', instrument: 'difluid-r2', tdsPercent, recordedAtMs: 99,
        sampleTemperature: { value: 17.9, unit: 'C' },
        evidence: { version: 1, transport: 'web_bluetooth', model: 'DFT-R102', firmware: 'V230',
          mode: 'single', receivedAtMs: 99, confirmedAtMs: 100,
          samples: [{ tdsPercent, refractiveIndex: 1.34741, sampleTemperature: { value: 17.9, unit: 'C' } }] },
      }],
      actualDryDose: { source: 'user_reported', grams: masses.dose, recordedAtMs: 99 },
      beverageMass: { source: 'user_reported', grams: masses.beverage, recordedAtMs: 99 } },
  }
}

const saved = [
  manualRecord(a, 'a-manual', 1.2),
  bleRecord(a, 'a-ble', 8.11, { dose: 25, beverage: 100 }),
  manualRecord(b, 'b-manual', 1.4, { dose: 15, beverage: 225 }),
]

test('saved comparison names selected measurements and sources, and computes EY delta only with actual masses', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const savedJson = JSON.stringify(saved)
  await page.addInitScript(({ journal, measurements, a, b, savedJson }) => {
    if (localStorage.getItem('qa134-compare-seeded')) return
    localStorage.setItem(journal, JSON.stringify([a, b]))
    localStorage.setItem(measurements, savedJson)
    localStorage.setItem('qa134-compare-seeded', 'true')
  }, { journal, measurements, a, b, savedJson })
  await page.goto('/#/journal')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  await page.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
  await page.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
  const panel = page.getByRole('region', { name: 'Сравнение чашек' })
  const table = panel.getByRole('table', { name: 'Сохранённые измерения чашек' })
  const firstSelect = panel.getByRole('combobox', { name: 'Замер первой чашки', exact: true })
  const deltaLine = panel.getByRole('status').filter({ hasText: 'Вторая минус первая:' })
  const row = (name: RegExp) => table.getByRole('row', { name }).getByRole('cell')

  await expect(row(/Выбранный замер/)).toHaveText(['—', 'Замер 1'])
  await expect(row(/Источник замера/)).toHaveText(['—', 'Другой рефрактометр, вручную'])
  await expect(row(/TDS напитка/)).toHaveText(['—', '1,4%'])
  await expect(row(/Расчётный EY/)).toHaveText(['—', '21%'])
  await expect(deltaLine).toHaveText('Вторая минус первая: TDS нет данных; EY нет данных')
  await expect(firstSelect.getByRole('option')).toHaveText([
    'Выбери замер',
    'Замер 1 · 1,2% · Другой рефрактометр, вручную',
    'Замер 2 · 8,11% · DiFluid R2, Bluetooth',
  ])

  await firstSelect.selectOption({ label: 'Замер 1 · 1,2% · Другой рефрактометр, вручную' })
  await expect(row(/Выбранный замер/)).toHaveText(['Замер 1', 'Замер 1'])
  await expect(row(/Источник замера/)).toHaveText(['Другой рефрактометр, вручную', 'Другой рефрактометр, вручную'])
  await expect(row(/TDS напитка/)).toHaveText(['1,2%', '1,4%'])
  await expect(row(/Расчётный EY/)).toHaveText(['—', '21%'])
  await expect(deltaLine).toHaveText(/Вторая минус первая: TDS \+0,2 п\. п\.; EY не рассчитано/)
  await expect(panel).not.toContainText(/лучш/i)

  await firstSelect.selectOption({ label: 'Замер 2 · 8,11% · DiFluid R2, Bluetooth' })
  await expect(row(/Выбранный замер/)).toHaveText(['Замер 2', 'Замер 1'])
  await expect(row(/Источник замера/)).toHaveText(['DiFluid R2, Bluetooth', 'Другой рефрактометр, вручную'])
  await expect(row(/TDS напитка/)).toHaveText(['8,11%', '1,4%'])
  await expect(row(/Расчётный EY/)).toHaveText(['32,44%', '21%'])
  await expect(deltaLine).toHaveText(/Вторая минус первая: TDS [−-]6,71 п\. п\.; EY [−-]11,44 п\. п\./)

  const bytes = () => page.evaluate(({ journal, measurements }) =>
    [localStorage.getItem(journal), localStorage.getItem(measurements)], { journal, measurements })
  const before = await bytes()
  expect(before).toEqual([JSON.stringify([a, b]), savedJson])

  await page.reload()
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  await page.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
  await page.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
  const reloaded = page.getByRole('region', { name: 'Сравнение чашек' })
  await reloaded.getByRole('combobox', { name: 'Замер первой чашки', exact: true })
    .selectOption({ label: 'Замер 2 · 8,11% · DiFluid R2, Bluetooth' })
  const reloadedTable = reloaded.getByRole('table', { name: 'Сохранённые измерения чашек' })
  const reloadedRow = (name: RegExp) => reloadedTable.getByRole('row', { name }).getByRole('cell')
  await expect(reloadedRow(/Выбранный замер/)).toHaveText(['Замер 2', 'Замер 1'])
  await expect(reloadedRow(/Источник замера/)).toHaveText(['DiFluid R2, Bluetooth', 'Другой рефрактометр, вручную'])
  await expect(reloadedRow(/TDS напитка/)).toHaveText(['8,11%', '1,4%'])
  await expect(reloadedRow(/Расчётный EY/)).toHaveText(['32,44%', '21%'])
  expect(await bytes()).toEqual(before)
})
