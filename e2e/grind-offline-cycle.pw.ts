import { expect, test, chromium, webkit, type Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { readFile } from 'node:fs/promises'
import { deflateSync } from 'node:zlib'

/* Storage keys owned by the app; kept as literals so this browser test never depends on app internals. */
const GRIND_CHECKS_KEY = 'brewmate.grindchecks.v1'
const HISTORY = 'История замеров'
const COMPARISON = 'Сравнение замеров'
const BACKUP = 'Резервная копия'

interface StoredCheck {
  id: string
  at: number
  source?: string
  grinderId?: string
  setting?: number
  size: string
  d10: number
  d50: number
  d90: number
  n: number
  taste?: string
  calibrationFactor?: number
  flags?: string[]
  sieveBracket?: string
  rawD50?: number
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const history = (page: Page) => page.getByRole('region', { name: HISTORY })
const comparison = (page: Page) => page.getByRole('region', { name: COMPARISON })
const backup = (page: Page) => page.getByRole('region', { name: BACKUP })

const noOverflow = async (page: Page) => expect(await page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth)).toBe(true)

const readChecks = (page: Page) =>
  page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), GRIND_CHECKS_KEY) as Promise<StoredCheck[]>

async function dismissPrompt(page: Page) {
  const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await prompt.isVisible()) await prompt.click()
}

/* ---------- Synthetic grind photo (pure Node PNG encoder, no fixtures on disk) ---------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, crc])
}

function encodePng(width: number, height: number, rgb: Uint8Array): Buffer {
  const stride = width * 3
  const raw = Buffer.alloc((stride + 1) * height)
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0 // filter: none
    Buffer.from(rgb.buffer, rgb.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // colour type: RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}

/* White paper, a grey coin disc where the app looks for the scale coin (10–28% of the short side, upper part),
   and a grid of separate dark particles with no contact between them, so segmentation sees single grounds. */
function grindPhoto(seed: number, radius: [number, number], count = 391): Buffer {
  const W = 900
  const H = 1200
  const rgb = new Uint8Array(W * H * 3).fill(245)
  const disc = (cx: number, cy: number, r: number, tone: number) => {
    for (let y = Math.max(0, Math.floor(cy - r)); y <= Math.min(H - 1, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x <= Math.min(W - 1, Math.ceil(cx + r)); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 > r * r) continue
        const i = (y * W + x) * 3
        rgb[i] = tone
        rgb[i + 1] = Math.max(0, tone - 4)
        rgb[i + 2] = Math.min(255, tone + 2)
      }
    }
  }
  disc(Math.round(W * 0.72), Math.round(H * 0.22), 150, 112)
  let state = seed >>> 0
  const rand = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32 }
  for (let row = 0; row < 17; row++) {
    for (let col = 0; col < 23; col++) {
      if (row * 23 + col >= count) break
      const cx = 94 + col * 31 + (rand() * 10 - 5)
      const cy = 566 + row * 31 + (rand() * 10 - 5)
      const r = radius[0] + rand() * (radius[1] - radius[0])
      disc(cx, cy, r, 60 + Math.floor(rand() * 26))
    }
  }
  return encodePng(W, H, rgb)
}

async function uploadGrindPhoto(page: Page, image: Buffer) {
  const chooser = page.waitForEvent('filechooser')
  await button(page, 'Сфотографировать помол').click()
  await (await chooser).setFiles({ name: 'grind.png', mimeType: 'image/png', buffer: image })
}

async function measureToResult(page: Page) {
  await button(page, 'Измерить помол').click()
  const save = button(page, 'Сохранить замер')
  const failure = /(Не нашёл[^\n]*|Не удалось[^\n]*|Подгони[^\n]*)/
  await expect.poll(async () => (await save.isVisible()) || failure.test(await page.locator('body').innerText()), { timeout: 30_000 })
    .toBe(true)
  if (!(await save.isVisible())) {
    const text = await page.locator('body').innerText()
    throw new Error('Photo measurement did not reach the result: ' + (text.match(failure)?.[1] ?? text.slice(0, 400)))
  }
  await expect(save).toBeVisible()
}

/* ---------- Seeds for legacy / seeded checks ---------- */

const LEGACY_18 = { id: 'legacy-18', at: 1_700_000_000_000, setting: 18, grinderId: 'comandante-c40', size: 'medium', d10: 420, d50: 740, d90: 980, n: 260 }
const LEGACY_26 = { id: 'legacy-26', at: 1_700_100_000_000, setting: 26, grinderId: 'comandante-c40', size: 'medium', d10: 500, d50: 900, d90: 1300, n: 240 }
const SIEVE_600_900 = {
  id: 'sieve-600-900', at: 1_700_200_000_000, source: 'sieve', grinderId: 'comandante-c40', size: 'medium',
  sieveBracket: '600-900', rawD50: 810, calibrationFactor: 0.91, d10: 600, d50: 735, d90: 900, n: 280,
}

/* ================= 1+2. Main offline cycle, history, comparison, backup and restore ================= */

for (const width of [320, 390]) {
  test(`grind lab offline cycle at ${width}px: photo checks, history, comparison, backup and restore`, async ({ browserName, baseURL, request }, info) => {
    test.setTimeout(180_000)
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    const engine = browserName === 'webkit' ? webkit : chromium
    const launch = (dir: string, offline = false) => engine.launchPersistentContext(info.outputPath(dir), {
      baseURL, offline, isMobile: true, hasTouch: true, viewport: { width, height: 740 },
    })
    const photoA = grindPhoto(11, [4.2, 5.8])
    const photoB = grindPhoto(29, [4.9, 6.6])

    /* --- online: grinder, two photo checks --- */
    const original = await launch('original')
    let firstId = ''
    try {
      const page = await original.newPage()
      await page.goto('/#/grinder')
      await dismissPrompt(page)
      await page.getByPlaceholder('Comandante, Timemore, 1Zpresso…').fill('Comandante C40')
      await button(page, 'Comandante C40').click()

      await page.goto('/#/grind')
      await dismissPrompt(page)
      await expect(page.getByRole('heading', { name: 'Помощь с помолом' })).toBeVisible()
      await expect(history(page)).toBeVisible()
      await expect(history(page)).toContainText('Замеров пока нет.')
      await expect(page.getByRole('button', { name: /Comandante C40/ })).toBeVisible()

      // Warm the service worker so the same profile can start cold and offline.
      await page.evaluate(async () => { await navigator.serviceWorker.ready })
      await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 20_000 }).toBe(true)

      const setting = page.getByRole('textbox', { name: 'Настройка кофемолки', exact: true })
      await page.getByLabel('Целевая крупность').selectOption('medium')
      await setting.fill('20')
      await uploadGrindPhoto(page, photoA)
      await expect(button(page, 'Измерить помол')).toBeVisible()
      await measureToResult(page)
      await expect(page.getByText(/Оценка помола ≈/).first()).toBeVisible()
      expect(await page.locator('body').innerText()).not.toMatch(/идеальн/i)

      const save = button(page, 'Сохранить замер')
      await expect(save).toBeEnabled()
      await save.click()
      await expect(button(page, 'Замер сохранён')).toBeDisabled()
      let checks = await readChecks(page)
      expect(checks).toHaveLength(1)
      expect(checks[0]).toMatchObject({ source: 'photo', setting: 20, size: 'medium', grinderId: 'comandante-c40', calibrationFactor: 1 })
      expect(checks[0].taste).toBeUndefined() // empty taste is allowed
      expect(checks[0].d50).toBeGreaterThan(0)
      expect(checks[0].d10).toBeLessThanOrEqual(checks[0].d50)
      expect(checks[0].d50).toBeLessThanOrEqual(checks[0].d90)
      expect(checks[0].n).toBeGreaterThanOrEqual(150)
      expect(Array.isArray(checks[0].flags)).toBe(true)
      firstId = checks[0].id

      await button(page, 'Переснять').click()
      await expect(setting).toBeVisible()
      await expect(history(page).locator('li[data-check-id]')).toHaveCount(1)
      await setting.fill('24')
      await uploadGrindPhoto(page, photoB)
      await measureToResult(page)
      await button(page, 'Сохранить замер').click()
      await expect(button(page, 'Замер сохранён')).toBeDisabled()
      checks = await readChecks(page)
      expect(checks).toHaveLength(2)
      expect(new Set(checks.map(c => c.id)).size).toBe(2)
      expect(checks.map(c => c.setting).sort((a, b) => (a ?? 0) - (b ?? 0))).toEqual([20, 24])
    } finally { await original.close() }

    /* --- cold offline restart on the same profile --- */
    const backupPath = info.outputPath('grind-backup.json')
    const reopened = await launch('original', true)
    try {
      const page = await reopened.newPage()
      await page.goto('/#/grind')
      expect(await page.evaluate(() => navigator.onLine)).toBe(false)
      await expect(page.getByRole('heading', { name: 'Помощь с помолом' })).toBeVisible({ timeout: 15_000 })
      await dismissPrompt(page)

      const rows = history(page).locator('li[data-check-id]')
      await expect(rows).toHaveCount(2)
      await expect(history(page).locator(`li[data-check-id="${firstId}"]`)).toBeVisible()
      const historyText = await history(page).innerText()
      expect(historyText).toMatch(/настройка 20/)
      expect(historyText).toMatch(/настройка 24/)
      expect(historyText).toMatch(/по фото · оптическая оценка/)
      expect(historyText).toMatch(/D50 по фото ≈ \d+ мкм \(оценка, не измерение\)/)
      expect(historyText).not.toMatch(/идеальн/i)
      // «Уточнить» is advice to gather evidence, not an exactness claim.
      // Exclude only the expected advice sentence; retain the original
      // negative guard everywhere else and verify each measurement row.
      const advice = 'Чтобы уточнить совет по настройке, сделай замеры на двух разных настройках.'
      expect(historyText).toContain(advice)
      expect(historyText.replace(advice, '')).not.toMatch(/точн/i)
      for (const row of await rows.all()) {
        await expect(row).toContainText(/D50 по фото ≈ \d+ мкм \(оценка, не измерение\)/)
        await expect(row).toContainText('Справочно · физический профиль не подтверждён')
      }
      await noOverflow(page)
      await page.screenshot({ path: info.outputPath(`grind-history-${width}-${browserName}.png`), fullPage: true })

      // Keyboard: switches are native buttons with aria-pressed and a spoken name.
      const pick20 = history(page).getByRole('button', { name: /^(Сравнить|Выбрано): настройка 20,/ })
      const pick24 = history(page).getByRole('button', { name: /^(Сравнить|Выбрано): настройка 24,/ })
      await expect(pick20).toHaveAttribute('aria-pressed', 'false')
      await expect(pick24).toHaveAttribute('aria-pressed', 'false')
      await pick20.focus()
      await expect(pick20).toBeFocused()
      await page.keyboard.press('Enter')
      await expect(pick20).toHaveAttribute('aria-pressed', 'true')
      await expect(comparison(page)).toHaveCount(0)
      await pick24.focus()
      await expect(pick24).toBeFocused()
      await page.keyboard.press('Space')
      await expect(pick24).toHaveAttribute('aria-pressed', 'true')

      const compare = comparison(page)
      await expect(compare).toBeVisible()
      for (const name of ['Замер A', 'Замер B', 'Что изменилось', 'Чего не хватает']) {
        await expect(compare.getByRole('heading', { name, exact: true })).toBeVisible()
      }
      const compareText = await compare.innerText()
      expect(compareText).toMatch(/по фото · оптическая оценка/)
      expect(compareText).toMatch(/D50 по фото ≈ \d+ мкм \(оценка, не измерение\)/)
      expect(compareText).toMatch(/Настройка: 20 → 24 \(\+4\)/)
      expect(compareText).toContain('Физический профиль не подтверждён: разница записанных настроек только справочная.')
      expect(compareText).toMatch(/Оценка D50: ≈ \d+ → ≈ \d+ мкм \(Δ ≈ [+-]?\d+ мкм\)/)
      expect(compareText).toMatch(/Вкус не отмечен \(необязательно\)/)
      expect(compareText).not.toMatch(/идеальн/i)
      expect(compareText).not.toMatch(/точн/i)
      await noOverflow(page)
      await page.screenshot({ path: info.outputPath(`grind-compare-${width}-${browserName}.png`), fullPage: true })

      await compare.getByRole('button', { name: 'Очистить сравнение', exact: true }).click()
      await expect(comparison(page)).toHaveCount(0)
      await expect(pick20).toHaveAttribute('aria-pressed', 'false')
      await expect(pick24).toHaveAttribute('aria-pressed', 'false')
      await expect(rows).toHaveCount(2)

      /* --- offline backup download --- */
      await page.goto('/#/settings')
      await expect(backup(page)).toBeVisible()
      const downloading = page.waitForEvent('download')
      await backup(page).getByRole('button', { name: /Скачать копию/ }).click()
      await (await downloading).saveAs(backupPath)
      const file = JSON.parse(await readFile(backupPath, 'utf8'))
      expect(file.app).toBe('brewmate')
      expect(file.grindChecks).toHaveLength(2)
      expect(file.grindChecks.map((c: StoredCheck) => c.setting).sort((a: number, b: number) => a - b)).toEqual([20, 24])
      for (const check of file.grindChecks as StoredCheck[]) {
        expect(check).toMatchObject({ source: 'photo', grinderId: 'comandante-c40', size: 'medium', calibrationFactor: 1 })
        expect(typeof check.id).toBe('string')
        expect(typeof check.at).toBe('number')
        expect(check.d50).toBeGreaterThan(0)
        expect(check.d10).toBeLessThanOrEqual(check.d50)
        expect(check.d50).toBeLessThanOrEqual(check.d90)
        expect(check.n).toBeGreaterThanOrEqual(150)
        expect(Array.isArray(check.flags)).toBe(true)
        expect(check).not.toHaveProperty('photo')
        expect(check).not.toHaveProperty('grinderProfile') // model-only is not a physical witness
      }
      // Existing backup fields are still there.
      expect(file.grinderProfile.grinder.id).toBe('comandante-c40')
      for (const key of ['recipes', 'sessions', 'beans', 'logs', 'deleted']) expect(file).toHaveProperty(key)
    } finally { await reopened.close() }

    /* --- clean profile: import twice, no duplicates, history and comparison work --- */
    const clean = await launch('clean')
    try {
      const page = await clean.newPage()
      await page.goto('/#/settings')
      await dismissPrompt(page)
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), GRIND_CHECKS_KEY)).toHaveLength(0)
      const region = backup(page)
      const upload = region.locator('input[type=file]')
      await upload.setInputFiles(backupPath)
      await expect(region.getByRole('status')).toContainText(/замеров помола[^0-9]*2\b/)
      const imported = await readChecks(page)
      expect(imported).toHaveLength(2)
      const importedIds = imported.map(c => c.id).sort()

      // Same file again on a fresh screen: the import runs (status starts empty) and adds no duplicates.
      await page.reload()
      await dismissPrompt(page)
      await expect(backup(page).getByRole('status')).toHaveText('')
      await upload.setInputFiles(backupPath)
      await expect(backup(page).getByRole('status')).toContainText('Импорт завершён')
      expect(await readChecks(page)).toHaveLength(2)
      expect((await readChecks(page)).map(c => c.id).sort()).toEqual(importedIds)

      await page.goto('/#/grind')
      await expect(page.getByRole('heading', { name: 'Помощь с помолом' })).toBeVisible()
      await expect(page.getByRole('button', { name: /Comandante C40/ })).toBeVisible()
      const rows = history(page).locator('li[data-check-id]')
      await expect(rows).toHaveCount(2)
      await expect(history(page)).toContainText('настройка 20')
      await expect(history(page)).toContainText('настройка 24')
      await history(page).getByRole('button', { name: /^(Сравнить|Выбрано): настройка 20,/ }).click()
      await history(page).getByRole('button', { name: /^(Сравнить|Выбрано): настройка 24,/ }).click()
      const compare = comparison(page)
      await expect(compare).toBeVisible()
      const compareText = await compare.innerText()
      expect(compareText).toMatch(/Настройка: 20 → 24/)
      expect(compareText).toMatch(/Δ ≈ [+-]?\d+ мкм/)
      expect(compareText).toContain('Физический профиль не подтверждён: разница записанных настроек только справочная.')
      for (const row of await rows.all()) {
        await expect(row).toContainText(/D50 по фото ≈ \d+ мкм \(оценка, не измерение\)/)
        await expect(row).toContainText('Справочно · физический профиль не подтверждён')
      }
      expect(compareText).not.toMatch(/идеальн/i)
      await noOverflow(page)
      await page.screenshot({ path: info.outputPath(`grind-restored-${width}-${browserName}.png`), fullPage: true })
    } finally { await clean.close() }
  })
}

/* ================= 3. Legacy records, sieve reference and old backups ================= */

test('legacy checks and a sieve reference stay honest and are never compared numerically', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  await page.addInitScript(({ key, seed }) => { localStorage.setItem(key, JSON.stringify(seed)) },
    { key: GRIND_CHECKS_KEY, seed: [LEGACY_18, LEGACY_26, SIEVE_600_900] })
  await page.goto('/#/grind')
  await dismissPrompt(page)

  const rows = history(page).locator('li[data-check-id]')
  await expect(rows).toHaveCount(3)
  const legacy = history(page).locator('li[data-check-id="legacy-18"]')
  await expect(legacy).toContainText('старая запись · способ не указан')
  await expect(legacy).toContainText('D50 ≈ 740 мкм (способ не указан, оценка)')
  await expect(legacy).toContainText('Не записано:')
  await expect(legacy).toContainText('Способ замера не указан (старая запись).')
  await expect(legacy).toContainText('Качество снимка не записано (старая запись).')
  await expect(legacy).toContainText('Поправка калибровки не записана.')
  const sieve = history(page).locator('li[data-check-id="sieve-600-900"]')
  await expect(sieve).toContainText('по ситам · номинальный ориентир')
  await expect(sieve).toContainText('Сырой D50 камеры ≈ 810 мкм; номинал фракции 735 мкм (не измерение)')
  await expect(sieve).toContainText('настройка не указана')
  await expect(sieve).not.toContainText('D50 по фото')

  // Reading does not invent fields for old records: no source/flags/calibrationFactor are added.
  const stored = await readChecks(page)
  const legacyStored = stored.find(c => c.id === 'legacy-18')!
  expect(legacyStored).not.toHaveProperty('source')
  expect(legacyStored).not.toHaveProperty('flags')
  expect(legacyStored).not.toHaveProperty('calibrationFactor')
  expect(legacyStored).toMatchObject({ setting: 18, d10: 420, d50: 740, d90: 980, n: 260 })
  const sieveStored = stored.find(c => c.id === 'sieve-600-900')!
  expect(sieveStored).toMatchObject({ source: 'sieve', sieveBracket: '600-900', rawD50: 810, calibrationFactor: 0.91, d50: 735 })
  expect(sieveStored).not.toHaveProperty('setting')
  const rawAfterRead = await page.evaluate(key => localStorage.getItem(key), GRIND_CHECKS_KEY)

  await history(page).getByRole('button', { name: /^(Сравнить|Выбрано): настройка 18,/ }).click()
  await history(page).getByRole('button', { name: /^(Сравнить|Выбрано): настройка не указана,/ }).click()
  const compare = comparison(page)
  await expect(compare).toBeVisible()
  const text = await compare.innerText()
  expect(text).toContain('старая запись · способ не указан')
  expect(text).toContain('по ситам · номинальный ориентир')
  expect(text).toContain('Способ замера не указан (старая запись): размеры не сравниваются.')
  expect(text).not.toMatch(/Δ/)
  expect(text).not.toMatch(/Настройка: \d/)
  expect(text).not.toMatch(/идеальн/i)
  await noOverflow(page)

  // Opening the comparison is read-only: the stored bytes are the same as right after loading the history.
  expect(await page.evaluate(key => localStorage.getItem(key), GRIND_CHECKS_KEY)).toBe(rawAfterRead)
  expect(pageErrors).toEqual([])
})

test('old backup without new grind fields restores checks without inventing data', async ({ page }) => {
  await page.goto('/#/settings')
  await dismissPrompt(page)
  const oldBackup = {
    app: 'brewmate', version: 1,
    grinderProfile: { grinder: { id: 'comandante-c40', label: 'Comandante C40' }, calibration: {} },
    grindChecks: [LEGACY_18, SIEVE_600_900],
  }
  await backup(page).locator('input[type=file]').setInputFiles({
    name: 'old-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(oldBackup)),
  })
  await expect(backup(page).getByRole('status')).toContainText(/замеров помола[^0-9]*2\b/)
  const stored = await readChecks(page)
  expect(stored).toHaveLength(2)
  expect(stored.find(c => c.id === 'legacy-18')).not.toHaveProperty('source')
  expect(stored.find(c => c.id === 'legacy-18')).not.toHaveProperty('flags')
  expect(stored.find(c => c.id === 'sieve-600-900')).toMatchObject({ source: 'sieve', calibrationFactor: 0.91, d50: 735 })

  await page.goto('/#/grind')
  const rows = history(page).locator('li[data-check-id]')
  await expect(rows).toHaveCount(2)
  await expect(history(page).locator('li[data-check-id="legacy-18"]')).toContainText('старая запись · способ не указан')
  await expect(history(page).locator('li[data-check-id="sieve-600-900"]')).toContainText('номинал фракции 735 мкм (не измерение)')
})

/* ================= 4. Empty states, retake, missing setting, leaving the screen ================= */

test('empty history, retake before save and missing setting never write a check', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 320, height: 740 })
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const photo = grindPhoto(41, [4.4, 6.0])
  await page.goto('/#/grind')
  await dismissPrompt(page)
  await expect(history(page)).toBeVisible()
  await expect(history(page)).toContainText('Замеров пока нет.')
  await expect(history(page).locator('li[data-check-id]')).toHaveCount(0)

  // Leaving the screen creates no record.
  await button(page, '← Назад').click()
  await expect(page).not.toHaveURL(/#\/grind/)
  // goBack can land on the browser's initial about:blank, where localStorage is not readable.
  await page.goto('/#/grind')
  await expect(history(page)).toContainText('Замеров пока нет.')

  await page.goto('/#/grind')
  const setting = page.getByRole('textbox', { name: 'Настройка кофемолки', exact: true })
  await setting.fill('20')
  await uploadGrindPhoto(page, photo)
  await measureToResult(page)
  // Retake before saving adds nothing.
  await button(page, 'Переснять').click()
  await expect(setting).toBeVisible()
  await expect(history(page)).toContainText('Замеров пока нет.')
  expect(await readChecks(page)).toHaveLength(0)

  // A photo check cannot be saved without the grinder setting.
  await setting.fill('')
  await uploadGrindPhoto(page, photo)
  await measureToResult(page)
  await expect(button(page, 'Сохранить замер')).toBeDisabled()
  expect(await readChecks(page)).toHaveLength(0)
  expect(pageErrors).toEqual([])
})

test('a sparse photo from 48 clicks is saved only as an observation', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 })
  await page.goto('/#/grind')
  await dismissPrompt(page)
  const photoKey = 'brewmate.photo-grind-profiles.v1'
  await page.evaluate(() => localStorage.setItem('brewmate.grinder.v1', JSON.stringify({
    grinder: { id: 'timemore-c3-esp' }, calibration: { medium: '48' },
  })))
  await page.reload()
  await page.getByRole('textbox', { name: 'Настройка кофемолки', exact: true }).fill('48')
  await uploadGrindPhoto(page, grindPhoto(15, [6.8, 8.3], 55))
  await measureToResult(page)
  await expect(page.getByText('По этому фото не стоит менять настройку', { exact: true })).toBeVisible()
  await expect(page.getByText(/Пробная настройка по твоим замерам|Поставь ≈/)).toHaveCount(0)
  await button(page, 'Сохранить замер').click()
  await expect(button(page, 'Замер сохранён')).toBeDisabled()
  expect(await readChecks(page)).toMatchObject([{ setting: 48, flags: expect.arrayContaining(['few_particles']) }])
  expect(await page.evaluate(key => localStorage.getItem(key), photoKey)).toBeNull()
})

/* ================= 5. Selection, clearing, delete confirm/cancel, keyboard and axe ================= */

test('comparison selection, clearing, cancel/confirm delete and accessibility', async ({ page }, info) => {
  await page.setViewportSize({ width: 320, height: 740 })
  const pageErrors: string[] = []
  page.on('pageerror', error => pageErrors.push(error.message))
  const seed = [
    { id: 'photo-20', at: 1_700_300_000_000, source: 'photo', grinderId: 'comandante-c40', setting: 20, size: 'medium', d10: 430, d50: 700, d90: 980, n: 260, calibrationFactor: 1, flags: [], taste: 'ok' },
    { id: 'photo-24', at: 1_700_400_000_000, source: 'photo', grinderId: 'comandante-c40', setting: 24, size: 'medium', d10: 520, d50: 890, d90: 1210, n: 250, calibrationFactor: 1, flags: ['few_particles'] },
  ]
  await page.addInitScript(({ key, seed }) => { localStorage.setItem(key, JSON.stringify(seed)) }, { key: GRIND_CHECKS_KEY, seed })
  await page.goto('/#/grind')
  await dismissPrompt(page)

  const rows = history(page).locator('li[data-check-id]')
  await expect(rows).toHaveCount(2)
  await expect(history(page).getByRole('heading', { name: HISTORY, exact: true })).toBeVisible()
  const pick20 = history(page).getByRole('button', { name: /^(Сравнить|Выбрано): настройка 20,/ })
  const pick24 = history(page).getByRole('button', { name: /^(Сравнить|Выбрано): настройка 24,/ })
  await pick20.click()
  await pick24.click()
  const compare = comparison(page)
  await expect(compare).toBeVisible()
  await expect(pick20).toHaveAttribute('aria-pressed', 'true')
  await expect(pick24).toHaveAttribute('aria-pressed', 'true')
  expect(await compare.innerText()).toMatch(/Мало отдельных крупинок/)

  const axe = await new AxeBuilder({ page }).include('.grind-history')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
  await info.attach('axe-grind-history', { body: JSON.stringify(axe, null, 2), contentType: 'application/json' })
  const serious = axe.violations.filter(v => v.impact === 'critical' || v.impact === 'serious')
  expect(serious.map(v => ({ id: v.id, impact: v.impact, nodes: v.nodes.map(n => n.target) }))).toEqual([])

  // Clearing the selection keeps both checks.
  await compare.getByRole('button', { name: 'Очистить сравнение', exact: true }).click()
  await expect(comparison(page)).toHaveCount(0)
  await expect(pick20).toHaveAttribute('aria-pressed', 'false')
  await expect(pick24).toHaveAttribute('aria-pressed', 'false')
  await expect(rows).toHaveCount(2)
  expect(await readChecks(page)).toHaveLength(2)
  // The pressed button disappears, so focus returns to the section heading instead of body.
  await expect(history(page).getByRole('heading', { name: HISTORY, exact: true })).toBeFocused()

  await pick20.click()
  await pick24.click()
  await expect(compare).toBeVisible()
  const row20 = history(page).locator('li[data-check-id="photo-20"]')
  const deleteRow = () => row20.getByRole('button', { name: /^Удалить замер:/ }).click()

  // Cancelled confirmation keeps the check and the selection.
  page.once('dialog', dialog => dialog.dismiss())
  await deleteRow()
  await expect(rows).toHaveCount(2)
  await expect(compare).toBeVisible()
  await expect(pick20).toHaveAttribute('aria-pressed', 'true')
  expect(await readChecks(page)).toHaveLength(2)

  // Confirmed deletion removes the check; the remaining one stays selected but has nothing to compare with.
  page.once('dialog', dialog => dialog.accept())
  await deleteRow()
  await expect(rows).toHaveCount(1)
  await expect(comparison(page)).toHaveCount(0)
  await expect(pick24).toHaveAttribute('aria-pressed', 'true')
  await expect(history(page).getByRole('heading', { name: HISTORY, exact: true })).toBeFocused()
  const left = await readChecks(page)
  expect(left).toHaveLength(1)
  expect(left[0].id).toBe('photo-24')
  expect(pageErrors).toEqual([])
})
