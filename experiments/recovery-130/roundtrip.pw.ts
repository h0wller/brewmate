// #130 isolated characterization against a pinned candidate, no product changes.
import { test, expect } from '@playwright/test'
import type { Browser, BrowserContext, Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const origin = 'http://127.0.0.1:4173'
const mapping = {
  recipes: 'brewmate.recipes.v1',
  sessions: 'brewmate.cupping.v1',
  beans: 'brewmate.beans.v1',
  logs: 'brewmate.logs.v1',
  deleted: 'brewmate.deleted.v1',
  extractionRecords: 'brewmate.extraction-records.v1',
  grindChecks: 'brewmate.grindchecks.v1',
  photoProfiles: 'brewmate.photo-grind-profiles.v1',
  dialInProfiles: 'brewmate.dial-in-profiles.v1',
  grinderProfile: 'brewmate.grinder.v1',
} as const
const grinder = { id: 'comandante-c40' }
const grind = { grinder, size: 'medium', setting: '24' }
const bean = { id: 'qa130-bean', name: 'QA synthetic bean', roastDate: '2026-10-01', createdAt: 1, updatedAt: 2 }
const recipe = {
  id: 'qa130-recipe', title: 'QA synthetic recipe', method: 'v60',
  beanId: bean.id, beanRoastDate: bean.roastDate, waterTdsBand: 'low',
  doseG: 15, waterG: 250, tempC: 92, steps: [{ duration: 30, pourTo: 250 }],
  grind, createdAt: 10, updatedAt: 11,
}
const cup = {
  ...recipe, id: 'qa130-cup', recipeId: recipe.id, title: 'QA synthetic cup',
  beanName: bean.name, startedAt: 20, durationS: 120, createdAt: 21, updatedAt: 22,
  curve: [{ t: 120, g: 220, evidence: { version: 9, opaque: { sample: 'qa130' } } }],
  provenance: { version: 9, fields: { futureField: { proof: 'qa130' } } },
}
const anchor = { createdAt: cup.createdAt, startedAt: cup.startedAt }
const observation = {
  version: 1, id: 'qa130-measurement', logId: cup.id, cupAnchor: anchor,
  measurement: {
    version: 1, selectedReadingIndex: 0,
    readings: [{ source: 'manual', instrument: 'difluid-r2', tdsPercent: 1.38, recordedAtMs: 23 }],
    actualDryDose: { grams: 15, source: 'user_reported', recordedAtMs: 23 },
    beverageMass: { grams: 220, source: 'user_reported', recordedAtMs: 23 },
  },
}
const opaqueObservation = {
  version: 1, id: 'qa130-measurement-opaque', logId: cup.id, cupAnchor: anchor,
  measurement: { version: 9, opaque: { values: [1, 2, 3], text: 'retain' } },
}
const check = {
  id: 'qa130-check', at: 24, createdAt: 24, updatedAt: 24, size: 'medium',
  grinderId: grinder.id, source: 'photo', setting: 24, d10: 400, d50: 800, d90: 1000, n: 300, logId: cup.id,
}
const fixture = {
  recipes: [recipe], beans: [bean], logs: [cup],
  sessions: [{ id: 'qa130-cupping', title: 'QA synthetic cupping', form: 'sca', createdAt: 3, updatedAt: 4, lots: [] }],
  deleted: { 'qa130-retired': 42 },
  extractionRecords: [observation, opaqueObservation],
  grindChecks: [check],
  photoProfiles: [{ grinderId: grinder.id, size: 'medium', setting: 24, measuredSetting: 24, d50: 800, updatedAt: 25, checkId: check.id }],
  dialInProfiles: [{
    id: 'qa130-profile', grinderId: grinder.id, method: recipe.method, beanId: bean.id, beanName: bean.name,
    roastDate: bean.roastDate, waterTdsBand: 'low', sourceLogId: cup.id,
    doseG: recipe.doseG, waterG: recipe.waterG, tempC: recipe.tempC, grindSize: 'medium',
    steps: recipe.steps, positiveTrials: 3, totalTrials: 3, savedAt: 26,
  }],
  grinderProfile: { grinder, calibration: { medium: '24' } },
}
const fields = Object.keys(mapping) as (keyof typeof mapping)[]
const brokenExtraction = ' { "version": 999, "opaque": "qa130-unreadable-extraction" } \n'
const marker = 'qa130-fixture-seeded'
const seed = Object.fromEntries(fields.map(field => [mapping[field], JSON.stringify(fixture[field])]))

async function raw(page: Page) {
  return page.evaluate(keys => Object.fromEntries(keys.map(key => [key, localStorage.getItem(key)])), Object.values(mapping))
}
function decoded(snapshot: Record<string, string | null>) {
  return Object.fromEntries(fields.map(field => [field, snapshot[mapping[field]] === null ? null : JSON.parse(snapshot[mapping[field]]!)]))
}
async function contextFor(browser: Browser, data?: Record<string, string>) {
  const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } })
  const unexpected: string[] = []
  await context.route('**/*', async route => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    unexpected.push(route.request().url())
    return route.abort()
  })
  if (data) await context.addInitScript(({ origin, data, marker }) => {
    if (location.origin !== origin || localStorage.getItem(marker)) return
    for (const [key, value] of Object.entries(data)) localStorage.setItem(key, value)
    localStorage.setItem(marker, 'yes')
  }, { origin, data, marker })
  const page = await context.newPage()
  return { context, page, unexpected }
}
async function settings(page: Page) {
  await page.goto(origin + '/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  await expect(page.getByRole('button', { name: /Загрузить из файла/ })).toBeVisible()
  const asset = await page.evaluate(() => Array.from(document.querySelectorAll('script[type="module"][src]'), s => s.getAttribute('src')))
  expect(asset.some(x => x?.includes('/assets/index-'))).toBe(true)
  console.log('actual module assets:', JSON.stringify(asset))
}
async function download(page: Page, name: RegExp) {
  const event = page.waitForEvent('download')
  await page.getByRole('button', { name }).click()
  const file = await event
  return { filename: file.suggestedFilename(), bytes: await readFile(await file.path()) }
}
async function upload(page: Page, file: { filename: string; bytes: Buffer }) {
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /Загрузить из файла/ }).click()
  await (await chooser).setFiles({ name: file.filename, mimeType: 'application/json', buffer: file.bytes })
}
async function freshDestination(browser: Browser) {
  const dest = await contextFor(browser)
  await settings(dest.page)
  expect(JSON.stringify(await raw(dest.page))).not.toContain('qa130-')
  expect(await dest.page.evaluate(marker => localStorage.getItem(marker), marker)).toBeNull()
  return dest
}
function compareCollections(actual: Record<string, unknown>, expected: Record<string, unknown>) {
  // Compare whole JSON values, not counts. Extraction storage order is not the identity contract.
  for (const field of fields) {
    if (field === 'extractionRecords') {
      const byId = (v: unknown) => Array.isArray(v)
        ? [...v].sort((a, b) => String(a.id).localeCompare(String(b.id))) : v
      expect(byId(actual[field]), field).toEqual(byId(expected[field]))
    } else {
      expect(actual[field], field).toEqual(expected[field])
    }
  }
}

test('ordinary backup restores all ten populated collections into a fresh browser profile (#130)', async ({ browser }) => {
  const source = await contextFor(browser, seed)
  let dest: Awaited<ReturnType<typeof freshDestination>> | undefined
  try {
    await settings(source.page)
    // Verify every fixture made it to the real origin before any export.
    const original = await raw(source.page)
    compareCollections(decoded(original), fixture)
    const file = await download(source.page, /Скачать копию$/)
    expect(file.filename).toMatch(/^brewmate-\d{4}-\d{2}-\d{2}\.json$/)
    const backup = JSON.parse(file.bytes.toString('utf8'))
    expect(backup).toMatchObject({ app: 'brewmate', version: 1 })
    compareCollections(backup, fixture)
    expect(backup).not.toHaveProperty('stagedExtraction')
    expect(backup).not.toHaveProperty('rawExtractionRecordsRecovery')
    expect(await raw(source.page)).toEqual(original)
    dest = await freshDestination(browser)
    await upload(dest.page, file)
    await expect(dest.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    compareCollections(decoded(await raw(dest.page)), fixture)
    await dest.page.close()
    dest.page = await dest.context.newPage()
    await settings(dest.page)
    compareCollections(decoded(await raw(dest.page)), fixture)
    await dest.page.goto(origin + '/#/journal/' + cup.id)
    await expect(dest.page.getByRole('heading', { name: cup.title })).toBeVisible()
    await expect(dest.page.getByRole('region', { name: 'Экстракция' }).getByText('1,38%', { exact: true })).toBeVisible()
    await expect(dest.page.getByText('Неподдерживаемый формат измерения')).toBeVisible()
    expect(await raw(source.page)).toEqual(original)
    expect(source.unexpected).toEqual([])
    expect(dest.unexpected).toEqual([])
    console.log('PASS ordinary decoded ten-collection restore; source unchanged, distinct context, new page reopen; no physical measurement or raw recovery claim')
  } finally { await dest?.context.close(); await source.context.close() }
})

test('characterize ordinary import of actual memory backup containing raw extraction recovery (#130)', async ({ browser }) => {
  const source = await contextFor(browser, { ...seed, [mapping.extractionRecords]: brokenExtraction })
  let dest: Awaited<ReturnType<typeof freshDestination>> | undefined
  try {
    await settings(source.page)
    const original = await raw(source.page)
    expect(original[mapping.extractionRecords]).toBe(brokenExtraction)
    const recovery = await download(source.page, /Скачать копию$/)
    expect(recovery.filename).toMatch(/^brewmate-extraction-recovery-/)
    expect(recovery.bytes.toString('utf8')).toBe(brokenExtraction)
    const memory = await download(source.page, /Скачать отдельную копию из памяти/)
    expect(memory.filename).toMatch(/^brewmate-memory-/)
    const envelope = JSON.parse(memory.bytes.toString('utf8'))
    expect(envelope.rawExtractionRecordsRecovery).toBe(brokenExtraction)
    expect(envelope).not.toHaveProperty('extractionRecords')
    expect(envelope.deleted).toEqual(fixture.deleted)
    expect(await raw(source.page)).toEqual(original)
    dest = await freshDestination(browser)
    await upload(dest.page, memory)
    // Expected existing hazard; passing means reproduced, not safe recovery.
    await expect(dest.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    const after = await raw(dest.page)
    expect(JSON.parse(after[mapping.recipes]!)).toEqual(fixture.recipes)
    expect(JSON.parse(after[mapping.deleted]!)).toEqual(fixture.deleted)
    expect(JSON.stringify(after)).not.toContain('qa130-unreadable-extraction')
    const restored = after[mapping.extractionRecords]
    expect(restored === null || JSON.stringify(JSON.parse(restored)) === '[]').toBe(true)
    await dest.page.close()
    dest.page = await dest.context.newPage()
    await settings(dest.page)
    expect(JSON.parse((await raw(dest.page))[mapping.recipes]!)).toEqual(fixture.recipes)
    expect(JSON.stringify(await raw(dest.page))).not.toContain('qa130-unreadable-extraction')
    expect(await raw(source.page)).toEqual(original)
    expect(source.unexpected).toEqual([])
    expect(dest.unexpected).toEqual([])
    console.log('OBSERVED incomplete memory backup imported with ordinary success, raw extraction recovery not restored; NOT complete recovery acceptance')
  } finally { await dest?.context.close(); await source.context.close() }
})

test('stale-backup replay after explicit cup deletion preserves tombstones and unrelated observations (#130)', async ({ browser }) => {
  // A second independent cup is a positive control for unintended collateral loss.
  const survivor = { ...cup, id: 'qa130-survivor', title: 'QA surviving cup', createdAt: 31, startedAt: 30, updatedAt: 32 }
  const survivorObservation = {
    ...observation, id: 'qa130-survivor-measurement', logId: survivor.id,
    cupAnchor: { createdAt: survivor.createdAt, startedAt: survivor.startedAt },
  }
  const twoCups = {
    ...fixture,
    logs: [survivor, cup],
    extractionRecords: [survivorObservation, observation, opaqueObservation],
  }
  const source = await contextFor(browser, Object.fromEntries(fields.map(field => [mapping[field], JSON.stringify(twoCups[field])])))
  let dest: Awaited<ReturnType<typeof freshDestination>> | undefined
  let restored: Awaited<ReturnType<typeof freshDestination>> | undefined
  try {
    await settings(source.page)
    const original = await raw(source.page)
    compareCollections(decoded(original), twoCups)
    const stale = await download(source.page, /Скачать копию$/)
    const staleData = JSON.parse(stale.bytes.toString('utf8'))
    compareCollections(staleData, twoCups)
    dest = await freshDestination(browser)
    await upload(dest.page, stale)
    await expect(dest.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    compareCollections(decoded(await raw(dest.page)), twoCups)
    // Delete through the real application, not by manufacturing a tombstone.
    await dest.page.goto(origin + '/#/journal/' + cup.id)
    await expect(dest.page.getByRole('heading', { name: cup.title })).toBeVisible()
    await dest.page.getByRole('button', { name: 'Удалить запись', exact: true }).click()
    await expect(dest.page).toHaveURL(/#\/journal$/)
    const afterDelete = decoded(await raw(dest.page))
    const deleted = afterDelete.deleted as Record<string, number>
    expect(deleted['qa130-retired']).toBe(42)
    expect(Number.isFinite(deleted[cup.id])).toBe(true)
    expect(deleted[cup.id]).toBeGreaterThan(cup.updatedAt)
    expect(Object.keys(deleted).sort()).toEqual([cup.id, 'qa130-retired'].sort())
    expect(afterDelete.logs).toEqual([survivor])
    expect(afterDelete.extractionRecords).toEqual([survivorObservation])
    // Check exact expected persisted data, including all unrelated collections.
    // Historical dial-in/photo references are not rewritten by this test.
    const expected = { ...twoCups, logs: [survivor], extractionRecords: [survivorObservation], deleted }
    compareCollections(afterDelete, expected)
    await dest.page.close()
    dest.page = await dest.context.newPage()
    await settings(dest.page)
    compareCollections(decoded(await raw(dest.page)), expected)
    for (let attempt = 0; attempt < 2; attempt++) {
      // Remount Settings for each attempt to avoid a stale success message.
      await dest.page.goto(origin + '/#/journal')
      await settings(dest.page)
      await expect(dest.page.getByText(/Импортировано: рецептов/)).toHaveCount(0)
      await upload(dest.page, stale)
      await expect(dest.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
      compareCollections(decoded(await raw(dest.page)), expected)
      console.log('PASS stale file replay ' + (attempt + 1) + ': confirmed marker and surviving observation unchanged')
    }
    const current = await download(dest.page, /Скачать копию$/)
    compareCollections(JSON.parse(current.bytes.toString('utf8')), expected)
    // Move the confirmed tombstone to another fresh profile using the actual
    // post-deletion export, then attempt the same stale file there as well.
    restored = await freshDestination(browser)
    await upload(restored.page, current)
    await expect(restored.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    compareCollections(decoded(await raw(restored.page)), expected)
    await restored.page.close()
    restored.page = await restored.context.newPage()
    await settings(restored.page)
    await upload(restored.page, stale)
    await expect(restored.page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    compareCollections(decoded(await raw(restored.page)), expected)
    await restored.page.goto(origin + '/#/journal/' + survivor.id)
    await expect(restored.page.getByRole('heading', { name: survivor.title })).toBeVisible()
    await expect(restored.page.getByRole('region', { name: 'Экстракция' }).getByText('1,38%', { exact: true })).toBeVisible()
    expect(await raw(source.page)).toEqual(original)
    expect(source.unexpected).toEqual([])
    expect(dest.unexpected).toEqual([])
    expect(restored.unexpected).toEqual([])
    console.log('PASS actual stale-backup replay after deletion and restored tombstone: no resurrected cup or observations, unrelated cup retained')
  } finally { await restored?.context.close(); await dest?.context.close(); await source.context.close() }
})

test('refuse incomplete extraction recovery before any destination write (#130)', async ({ browser }) => {
  const source = await contextFor(browser, { ...seed, [mapping.extractionRecords]: brokenExtraction })
  const otherRecipe = { ...recipe, id: 'qa130-destination-recipe', title: 'Distinct destination' }
  const otherCup = { ...cup, id: 'qa130-destination-cup', recipeId: otherRecipe.id, title: 'Distinct destination cup', createdAt: 101, startedAt: 100, updatedAt: 102 }
  const otherObservation = { ...observation, id: 'qa130-destination-measurement', logId: otherCup.id, cupAnchor: { createdAt: 101, startedAt: 100 } }
  const destinationSeed = { ...seed,
    [mapping.recipes]: JSON.stringify([otherRecipe]),
    [mapping.logs]: JSON.stringify([otherCup]),
    [mapping.extractionRecords]: JSON.stringify([otherObservation]),
    [mapping.deleted]: JSON.stringify({ 'qa130-destination-retired': 103 }),
  }
  const dest = await contextFor(browser, destinationSeed)
  try {
    await settings(source.page)
    const original = await raw(source.page)
    expect(original[mapping.extractionRecords]).toBe(brokenExtraction)
    const recovery = await download(source.page, /Скачать копию$/)
    expect(recovery.bytes.toString('utf8')).toBe(brokenExtraction)
    const memory = await download(source.page, /Скачать отдельную копию из памяти/)
    expect(memory.filename).toMatch(/^brewmate-memory-/)
    const envelope = JSON.parse(memory.bytes.toString('utf8'))
    expect(envelope.rawExtractionRecordsRecovery).toBe(brokenExtraction)
    expect(envelope).not.toHaveProperty('extractionRecords')
    await settings(dest.page)
    const before = await raw(dest.page)
    expect(JSON.parse(before[mapping.recipes]!)).toEqual([otherRecipe])
    expect(JSON.parse(before[mapping.extractionRecords]!)).toEqual([otherObservation])
    expect(JSON.parse(before[mapping.deleted]!)).toEqual({ 'qa130-destination-retired': 103 })
    await upload(dest.page, memory)
    const result = dest.page.getByText(/^(❌ Импорт:|✅ Импортировано:)/).first()
    await expect(result).toBeVisible()
    const message = await result.innerText()
    console.log('recovery refusal outcome:', JSON.stringify({ message, unchanged: JSON.stringify(await raw(dest.page)) === JSON.stringify(before) }))
    expect(message, 'RECOVERY_REFUSAL_REQUIRED').toMatch(/Импорт:.*необработанные измерения.*Сохраните исходный файл/i)
    expect(await raw(dest.page)).toEqual(before)
    await expect(dest.page.getByText(/✅ Импортировано:/)).toHaveCount(0)
    await dest.page.close()
    dest.page = await dest.context.newPage()
    await settings(dest.page)
    expect(await raw(dest.page)).toEqual(before)
    expect(await raw(source.page)).toEqual(original)
    expect(source.unexpected).toEqual([])
    expect(dest.unexpected).toEqual([])
    console.log('PASS actual incomplete recovery download refused, populated destination and source raw slots unchanged after reopen')
  } finally { await dest.context.close(); await source.context.close() }
})
