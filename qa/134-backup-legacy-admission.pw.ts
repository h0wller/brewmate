import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const cup = {
  id: 'legacy-admission-synthetic-cup', title: 'Synthetic V60', method: 'v60',
  doseG: 15, waterG: 250, tempC: 93, steps: [],
  startedAt: 1, durationS: 120, createdAt: 2, updatedAt: 3,
}
const observation = {
  version: 1, id: 'synthetic-measurement', logId: cup.id,
  cupAnchor: { createdAt: 2, startedAt: 1 },
  measurement: { version: 99, opaque: { bytes: [1, 2, 3] } },
}
const plain = { app: 'brewmate', version: 1, exportedAt: '2026-01-01T00:00:00Z', logs: [cup] }
const flat = { ...plain, extractionRecords: [observation] }
// Deliberately illustrative format, NOT a proposed or approved production contract.
const nested = { app: 'brewmate', version: 2, payload: flat }

const snapshot = (page: Page) => page.evaluate(() => Object.fromEntries(
  Object.keys(localStorage).filter(key => key.startsWith('brewmate.')).sort()
    .map(key => [key, localStorage.getItem(key)]),
))
async function upload(page: Page, data: unknown) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await chooser.setFiles({
    name: 'synthetic-legacy-admission.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(data)),
  })
}

for (const scenario of [
  { title: 'ordinary flat v1 control', data: plain },
  { title: 'flat v1 with unknown sidecar loses the sidecar on export', data: flat },
  { title: 'flat version 2 does not fence legacy import', data: { ...flat, version: 2 } },
]) {
  test(scenario.title, async ({ page, context }, testInfo) => {
    await context.route('**/*', route => {
      const url = new URL(route.request().url())
      return url.origin === 'http://127.0.0.1:4173' ? route.continue() : route.abort()
    })
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    await upload(page, scenario.data)
    await expect(page.getByText(/✅ Импортировано:.*завариваний 1/)).toBeVisible()
    await page.reload()
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const stored = await snapshot(page)
    expect(JSON.parse(stored['brewmate.logs.v1'] ?? '[]')).toEqual([expect.objectContaining({ id: cup.id, title: cup.title })])
    expect(stored['brewmate.extraction-records.v1']).toBeUndefined()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: /Скачать копию$/ }).click(),
    ])
    const path = testInfo.outputPath('export.json')
    await download.saveAs(path)
    const exported = JSON.parse(await readFile(path, 'utf8'))
    expect(exported.logs).toEqual([expect.objectContaining({ id: cup.id })])
    expect(exported).not.toHaveProperty('extractionRecords')
    console.log(JSON.stringify({ scenario: scenario.title, accepted: true, logs: exported.logs.length, sidecarPresent: Object.hasOwn(exported, 'extractionRecords') }))
  })
}

test('nested full payload is rejected without changing stored collections', async ({ context, page }) => {
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === 'http://127.0.0.1:4173' ? route.continue() : route.abort()
  })
  // Existing local data must survive rejection, not just an empty origin.
  await page.goto('/#/settings')
  await upload(page, { ...plain, logs: [{ ...cup, id: 'existing-synthetic-cup' }] })
  await expect(page.getByText(/✅ Импортировано:.*завариваний 1/)).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const before = await snapshot(page)
  expect(JSON.parse(before['brewmate.logs.v1'] ?? '[]')).toEqual([expect.objectContaining({ id: 'existing-synthetic-cup' })])
  await upload(page, nested)
  await expect(page.getByText(/❌ Импорт: в файле нет данных BrewMate/)).toBeVisible()
  await expect(page.getByText(/✅ Импортировано:/)).toHaveCount(0)
  expect(await snapshot(page)).toEqual(before)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  expect(await snapshot(page)).toEqual(before)
  console.log(JSON.stringify({ scenario: 'nested full payload', accepted: false, persistedBytesUnchanged: true }))
})
