import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const cfgKey = 'brewmate.sync.v1'
const rawConfig = JSON.stringify({ url: 'https://experiment.invalid', anonKey: 'synthetic-key', code: 'BM-TEST-TEST-TEST' })
const cup = { id: 'experimental-cup', title: 'Experimental V60', method: 'v60', doseG: 15, waterG: 250,
  tempC: 92, finalG: 220, steps: [{ duration: 30, pourTo: 250 }], startedAt: 1, createdAt: 2, updatedAt: 3, durationS: 150 }

test('experimental build preserves connection bytes, blocks sync UI and supports offline measurement and restore (#146)', async ({ context, page, browser }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 })
  const requests: string[] = []
  await context.route('https://experiment.invalid/**', async route => {
    requests.push(route.request().method())
    await route.abort()
  })
  await context.addInitScript(({ cfgKey, rawConfig, cup }) => {
    if (location.origin !== 'http://127.0.0.1:4174' || localStorage.getItem('__experiment_seeded')) return
    localStorage.setItem(cfgKey, rawConfig)
    localStorage.setItem('brewmate.logs.v1', JSON.stringify([cup]))
    localStorage.setItem('__experiment_seeded', 'yes')
  }, { cfgKey, rawConfig, cup })
  const configBytes = () => page.evaluate(key => localStorage.getItem(key), cfgKey)
  const verifySettings = async () => {
    await expect(page.getByRole('note')).toContainText('Экспериментальная версия.')
    await expect(page.getByText('Облачная синхронизация отключена в экспериментальном режиме. Резервные копии доступны.', { exact: false }).last()).toBeVisible()
    await expect(page.getByPlaceholder('https://xxx.supabase.co')).toHaveCount(0)
    await expect(page.getByPlaceholder('eyJ…')).toHaveCount(0)
    await expect(page.getByPlaceholder('BM-…')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /Синхронизировать|Сохранить настройки|Сгенерировать код/ })).toHaveCount(0)
    expect(await configBytes()).toBe(rawConfig)
  }

  await page.goto('/#/settings')
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  const ready = page.getByRole('button', { name: 'Понятно' })
  if (await ready.isVisible()) await ready.click()
  await verifySettings()
  expect(await page.evaluate(() => navigator.onLine)).toBe(true)
  expect(requests).toEqual([])

  await context.setOffline(true)
  await page.goto('/#/journal/' + cup.id)
  await expect(page.getByRole('heading', { name: cup.title })).toBeVisible()
  const panel = page.getByRole('region', { name: 'Экстракция' })
  await panel.getByLabel('TDS 1, %', { exact: true }).fill('1,38')
  await panel.getByRole('button', { name: 'Сохранить измерение', exact: true }).click()
  await expect(panel.getByText('Измерение сохранено на устройстве.', { exact: true })).toBeVisible()
  const observations = await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.extraction-records.v1') ?? '[]'))
  expect(observations).toHaveLength(1)
  await page.reload()
  await expect(panel.getByText('1,38%', { exact: true })).toBeVisible()
  await page.goto('/#/settings')
  await verifySettings()
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию$/ }).click(),
  ])
  const path = testInfo.outputPath('experimental-backup.json')
  await file.saveAs(path)
  const raw = await readFile(path, 'utf8')
  const backup = JSON.parse(raw)
  expect(backup.extractionRecords).toEqual(observations)
  expect(backup.logs).toEqual(expect.arrayContaining([expect.objectContaining({ id: cup.id })]))
  expect(raw).not.toContain('synthetic-key')
  expect(raw).not.toContain('experiment.invalid')
  expect(await configBytes()).toBe(rawConfig)
  expect(requests).toEqual([])

  const restored = await browser.newContext({ baseURL: 'http://127.0.0.1:4174' })
  try {
    const clean = await restored.newPage()
    await clean.goto('/#/settings')
    const [chooser] = await Promise.all([
      clean.waitForEvent('filechooser'),
      clean.getByRole('button', { name: /Загрузить из файла/ }).click(),
    ])
    await chooser.setFiles({ name: 'experimental-backup.json', mimeType: 'application/json', buffer: Buffer.from(raw) })
    await expect(clean.getByText(/Импортировано:/)).toBeVisible()
    expect(await clean.evaluate(() => JSON.parse(localStorage.getItem('brewmate.extraction-records.v1') ?? '[]'))).toEqual(observations)
    expect(await clean.evaluate(key => localStorage.getItem(key), cfgKey)).toBeNull()
    await clean.goto('/#/journal/' + cup.id)
    await expect(clean.getByRole('region', { name: 'Экстракция' }).getByText('1,38%', { exact: true })).toBeVisible()
  } finally { await restored.close() }
})
