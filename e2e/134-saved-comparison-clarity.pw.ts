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

// Readability: a word or a number with its unit must stay on one line, measured with DOM Range rects.
const splitValues = (table: import('@playwright/test').Locator) => table.evaluate(element => {
  const broken: string[] = []
  const scope = element.parentElement!
  const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement!.closest('select')) continue
    for (const match of node.textContent!.matchAll(/[+−-]?\d+(?:,\d+)?(?:\s?(?:%|г|п\.\sп\.))?|[^\s]+/g)) {
      const range = document.createRange()
      range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length)
      if (new Set([...range.getClientRects()].map(rect => Math.round(rect.top))).size > 1) broken.push(match[0])
    }
  }
  const clipped = [...element.querySelectorAll('th, td, caption')]
    .filter(cell => cell.scrollWidth > cell.clientWidth + 1).map(cell => cell.textContent!)
  return { broken, clipped, pageOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth }
})

for (const width of [320, 390]) {
  test(`saved comparison keeps words and values whole · ${width}px`, async ({ page }, info) => {
    await page.setViewportSize({ width, height: 844 })
    await page.addInitScript(({ journal, measurements, a, b, savedJson }) => {
      localStorage.setItem(journal, JSON.stringify([a, b]))
      localStorage.setItem(measurements, savedJson)
    }, { journal, measurements, a, b, savedJson: JSON.stringify(saved) })
    await page.goto('/#/journal')
    const consent = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await consent.isVisible()) await consent.click()
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    await page.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
    await page.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
    await page.getByRole('combobox', { name: 'Замер первой чашки', exact: true })
      .selectOption({ label: 'Замер 2 · 8,11% · DiFluid R2, Bluetooth' })
    const table = page.getByRole('table', { name: 'Сохранённые измерения чашек' })
    await expect(page.getByText(/Фактическая доза — масса сухого кофе после подготовки.*не расход из пачки/)).toBeVisible()
    await table.scrollIntoViewIfNeeded()
    await table.screenshot({ path: info.outputPath(`comparison-${width}.png`) })
    const geometry = await splitValues(table)
    console.log('geometry', width, JSON.stringify(geometry))
    expect(geometry).toEqual({ broken: [], clipped: [], pageOverflow: 0 })
  })
}

test('saved comparison inside the cup keeps words and values whole · 320px', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 844 })
  // The in-cup block mounts only for a cup with a repeatable plan.
  const steps = [{ duration: 45, pourTo: 45 }, { duration: 105, pourTo: 250 }]
  const source = { ...a, steps }, trial = { ...b, steps, recipeId: 'R' }
  await page.addInitScript(({ journal, measurements, source, trial, savedJson }) => {
    localStorage.setItem(journal, JSON.stringify([source, trial]))
    localStorage.setItem(measurements, savedJson)
    localStorage.setItem('brewmate.trial-source.v1.R', JSON.stringify([source.id, source.createdAt]))
  }, { journal, measurements, source, trial, savedJson: JSON.stringify(saved) })
  await page.goto('/#/journal/B')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const summary = page.locator('summary').filter({ hasText: /^Сравнить с исходной чашкой$/ })
  const table = page.getByRole('table', { name: 'Сохранённые измерения чашек' })
  // Recipe32 ON shows the comparison open; OFF keeps it behind a disclosure.
  await expect(summary.or(table).first()).toBeVisible()
  if (await summary.isVisible()) await summary.click()
  await table.scrollIntoViewIfNeeded()
  await table.screenshot({ path: info.outputPath('comparison-in-cup-320.png') })
  expect(await splitValues(table)).toEqual({ broken: [], clipped: [], pageOverflow: 0 })
})

// A different system font may make one long word wider than either equal column.
test('narrow comparison keeps both manual sources legible and associated with the right cup', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 844 })
  await page.addInitScript(({ journal, measurements, a, b, savedJson }) => {
    localStorage.setItem(journal, JSON.stringify([a, b]))
    localStorage.setItem(measurements, savedJson)
  }, { journal, measurements, a, b, savedJson: JSON.stringify(saved) })
  await page.goto('/#/journal')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
  await page.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
  await page.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
  await page.getByRole('combobox', { name: 'Замер первой чашки', exact: true })
    .selectOption({ label: 'Замер 1 · 1,2% · Другой рефрактометр, вручную' })
  const table = page.getByRole('table', { name: 'Сохранённые измерения чашек' })
  await table.evaluate(el => {
    const element = el as HTMLElement
    element.style.fontFamily = 'DejaVu Sans, sans-serif'
    element.style.fontSize = '18px'
  })
  const row = table.getByRole('row').filter({ has: page.getByRole('rowheader', { name: 'Источник замера', exact: true }) })
  await expect(row.getByRole('cell')).toHaveText(['Другой рефрактометр, вручную', 'Другой рефрактометр, вручную'])
  await expect(table.getByRole('columnheader', { name: 'Первая чашка', exact: true })).toBeVisible()
  await expect(table.getByRole('columnheader', { name: 'Вторая чашка', exact: true })).toBeVisible()
  const labels = row.locator('.saved-comparison-source-cup')
  await expect(labels).toHaveCount(2)
  await expect(labels.nth(0)).toHaveAttribute('data-cup', 'Первая чашка')
  await expect(labels.nth(1)).toHaveAttribute('data-cup', 'Вторая чашка')
  for (const width of [320, 364, 380, 390, 538, 539]) {
    await page.setViewportSize({ width, height: 844 })
    expect(await splitValues(table)).toEqual({ broken: [], clipped: [], pageOverflow: 0 })
    const sourceFits = await row.evaluate(element => [...element.querySelectorAll('td')].every(cell => {
      const text = [...cell.childNodes].find(node => node.nodeType === Node.TEXT_NODE)!
      const word = 'рефрактометр,'
      const start = text.textContent!.indexOf(word)
      const range = document.createRange()
      range.setStart(text, start); range.setEnd(text, start + word.length)
      const box = cell.getBoundingClientRect()
      const style = getComputedStyle(cell)
      return [...range.getClientRects()].every(rect => rect.left >= box.left + parseFloat(style.paddingLeft) - 1
        && rect.right <= box.right - parseFloat(style.paddingRight) + 1)
    }))
    expect(sourceFits).toBe(true)
    if (width <= 364) {
      await expect(labels.nth(0)).toBeVisible()
      await expect(labels.nth(1)).toBeVisible()
    } else if (width >= 390) {
      await expect(labels.nth(0)).toBeHidden()
      await expect(labels.nth(1)).toBeHidden()
    }
    await table.screenshot({ path: info.outputPath(`comparison-both-manual-${width}.png`) })
  }
})
