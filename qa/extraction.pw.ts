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
const record = { version: 1, id: 'prior', logId: cup.id, cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt }, measurement: reading }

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
  await expect(panel(page).getByText('Измерение сохранено на устройстве.', { exact: true })).toBeVisible()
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
  await expect(panel(page).getByText('Измерение сохранено на устройстве.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Заваривание/ }).click()
  await page.getByRole('button', { name: 'Настройки' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click()])
  const path = testInfo.outputPath('extraction-backup.json')
  await download.saveAs(path)
  const backup = JSON.parse(await readFile(path, 'utf8'))
  expect(Object.keys(backup).sort()).toEqual(['app', 'payload', 'version'])
  expect(backup).toMatchObject({ app: 'brewmate', version: 2 })
  expect(backup.payload.extractionRecords).toEqual(await disk(page))
  expect(backup).not.toHaveProperty('stagedExtraction')
  expect(backup.payload).not.toHaveProperty('stagedExtraction')
})


// Synthetic Web Bluetooth transport; byte sequences from the pinned R2 guide
// and C1/C2 tests. No physical device or network access.
async function installR2(page: Page, delayFirstChooser = false, firmware: 'V230' | 'V240' = 'V230') {
  await page.addInitScript(({ delayFirstChooser, firmware }) => {
    let delayChooser = delayFirstChooser
    const hex = (s: string) => Uint8Array.from(s.split(' ').map(b => Number.parseInt(b, 16)))
    const device = Object.assign(new EventTarget(), { name: 'DiFluid R2 test' })
    const characteristic = Object.assign(new EventTarget(), {
      properties: { notify: true, write: true },
      value: new DataView(new ArrayBuffer(0)),
      startNotifications: async () => undefined,
      stopNotifications: async () => undefined,
      writeValueWithResponse: async (bytes: Uint8Array) => {
        emit(bytes[3] === 1 ? 'DF DF 00 01 08 44 46 54 2D 52 31 30 32 B7' : firmware === 'V230'
          ? 'DF DF 00 02 04 56 32 33 30 AF' : 'DF DF 00 02 04 56 32 34 30 B0')
      },
    })
    function emitBytes(bytes: Uint8Array) {
      characteristic.value = new DataView(bytes.buffer as ArrayBuffer)
      characteristic.dispatchEvent(new Event('characteristicvaluechanged'))
    }
    function emit(text: string) { emitBytes(hex(text)) }
    const frame = (cmd: number, payload: number[]) => {
      const bytes = [0xdf, 0xdf, 3, cmd, payload.length, ...payload]
      return [...bytes, bytes.reduce((sum, byte) => sum + byte, 0) & 255]
    }
    const gatt = {
      connected: false,
      connect: async () => { gatt.connected = true },
      disconnect: () => { gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')) },
      getPrimaryService: async () => ({ getCharacteristic: async () => characteristic }),
    }
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
      requestDevice: async () => {
        if (delayChooser) {
          delayChooser = false
          await new Promise<void>(resolve => window.addEventListener('test-r2-release-chooser', () => resolve(), { once: true }))
        }
        return Object.assign(device, { gatt })
      },
    } })
    window.addEventListener('test-r2-result', () => emit('DF DF 03 00 03 00 0B 00 CF DF DF 03 00 03 00 00 00 C4 DF DF 03 00 06 01 00 BB 00 B3 00 36 DF DF 03 00 07 02 03 2B 00 02 0E 55 5D'))
    // Round one is the pinned guide fixture; rounds 2/3 are synthetic protocol-shaped packets.
    window.addEventListener('test-r2-average-rounds', () => {
      const round = (n: number, sampleTemp: number, riLowByte: number) => [
        ...frame(1, [0, 5, 0]),
        ...frame(1, [1, 0, 0xaf, 0, sampleTemp, 0]),
        ...frame(1, [2, 3, 0x2f, 0, 2, 0x0e, riLowByte]),
        ...frame(1, [3, 3, 0x2f, 0, 0x0c, 0x6c, 0x14]),
        ...frame(1, [4, 0, 0xaf, 0, sampleTemp, n, 3]),
      ]
      emitBytes(Uint8Array.from([
        ...hex('DF DF 03 01 03 00 04 00 C9 DF DF 03 01 03 00 05 00 CA DF DF 03 01 06 01 00 AF 00 A9 00 21 DF DF 03 01 07 02 03 2E 00 02 0E 59 65 DF DF 03 01 07 03 03 2E 00 0C 6C 14 89 DF DF 03 01 07 04 00 AF 00 A9 01 03 29'),
        ...round(2, 0xaa, 0x5a), ...round(3, 0xae, 0x5b),
      ]))
    })
    window.addEventListener('test-r2-average-finish', () => emit('DF DF 03 01 03 00 06 00 CB'))
    window.addEventListener('test-r2-invalid-ri', () => emitBytes(Uint8Array.from([
      ...hex('DF DF 03 00 03 00 0B 00 CF DF DF 03 00 03 00 00 00 C4 DF DF 03 00 06 01 00 BB 00 B3 00 36'),
      ...frame(0, [2, 3, 0x2b, 0, 0, 0, 0]),
    ])))
    window.addEventListener('test-r2-disconnect', () => gatt.disconnect())
    window.addEventListener('test-r2-error', () => emit('DF DF 03 FE 03 00 02 03 C7'))
  }, { delayFirstChooser, firmware })
}
async function armR2(page: Page) {
  await panel(page).getByRole('button', { name: 'Bluetooth R2', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Подключить R2', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Принять измерение с R2', exact: true }).click()
  await expect(panel(page).getByText('Нажмите кнопку измерения на R2.', { exact: true })).toBeVisible()
}
const r2Evidence = (page: Page) => panel(page).getByRole('group', { name: 'Показания образца R2' })
const confirmR2 = (page: Page) => panel(page).getByLabel('Показание совпадает с экраном R2')
const emitR2 = (page: Page, name = 'test-r2-result') => page.evaluate(name => window.dispatchEvent(new Event(name)), name)

test('BLE requires explicit screen confirmation, then saves source and actual masses, reload preserves evidence', async ({ page }) => {
  await installR2(page)
  await open(page)
  await armR2(page)
  await expect(save(page)).toBeDisabled()
  await emitR2(page)
  await expect(confirmR2(page)).toBeVisible()
  await expect(panel(page).getByText('Получено с R2: 8,11%. До подтверждения не сохраняется.', { exact: true })).toBeVisible()
  await expect(r2Evidence(page)).toBeVisible()
  await expect(r2Evidence(page).getByText('Температура образца: 17,9 °C', { exact: true })).toBeVisible()
  await expect(r2Evidence(page).getByText('Показатель преломления (RI): 1,34741', { exact: true })).toBeVisible()
  expect(await disk(page)).toEqual([])
  await expect(save(page)).toBeDisabled()
  await panel(page).getByLabel('Фактическая доза, г').fill('18')
  await panel(page).getByLabel('Масса напитка, г').fill('36')
  await expect(save(page)).toBeDisabled()
  await confirmR2(page).check()
  await expect(save(page)).toBeEnabled()
  expect(await disk(page)).toEqual([])
  await save(page).click()
  await expect(panel(page).getByText('Измерение сохранено на устройстве.', { exact: true })).toBeVisible()
  const records = await disk(page)
  expect(records).toHaveLength(1)
  expect(records[0]).toMatchObject({ logId: cup.id, measurement: {
    readings: [{ source: 'ble', instrument: 'difluid-r2', tdsPercent: 8.11, evidence: {
      transport: 'web_bluetooth', model: 'DFT-R102', firmware: 'V230', mode: 'single',
      samples: [{ tdsPercent: 8.11, refractiveIndex: 1.34741, sampleTemperature: { value: 17.9, unit: 'C' } }],
    } }], actualDryDose: { grams: 18 }, beverageMass: { grams: 36 },
  } })
  expect(records[0].measurement.readings[0].evidence.confirmedAtMs).toBeGreaterThanOrEqual(records[0].measurement.readings[0].recordedAtMs)
  await expect(saved(page).getByText('16,22%', { exact: true })).toBeVisible()
  await page.reload()
  await expect(saved(page).getByText('16,22%', { exact: true })).toBeVisible()
  await expect(saved(page).getByText(/Bluetooth/)).toBeVisible()
  await expect(saved(page).getByText(/17,9 °C.*RI 1,34741/)).toBeVisible()
  await expect(saved(page).getByRole('listitem')).toHaveCount(1)
  await expect(r2Evidence(page)).toHaveCount(0)
  const empty = panel(page).getByLabel('TDS 1, %', { exact: true })
  await expect(empty).toHaveValue('')
  await expect(empty).toHaveAttribute('placeholder', 'Введите TDS')
  await expect(panel(page).getByText('Новое измерение вручную. Сохранённые показания находятся в истории чашки.', { exact: true })).toBeVisible()
  await expect(save(page)).toBeDisabled()
  expect(await disk(page)).toEqual(records)
})

test('disconnect and device error invalidate unconfirmed candidates; manual mode stays usable', async ({ page }) => {
  await installR2(page)
  await open(page)
  await armR2(page)
  await emitR2(page)
  await expect(r2Evidence(page)).toBeVisible()
  await confirmR2(page).check()
  await expect(save(page)).toBeEnabled()
  // Dispatch both in one turn to exercise the live guard before the UI can rerender.
  const staleButtonEnabled = await save(page).evaluate(button => {
    const saveButton = button as HTMLButtonElement
    window.dispatchEvent(new Event('test-r2-disconnect'))
    const enabled = !saveButton.disabled
    saveButton.click()
    return enabled
  })
  expect(staleButtonEnabled).toBe(true)
  await expect(confirmR2(page)).toHaveCount(0)
  await expect(r2Evidence(page)).toHaveCount(0)
  await expect(save(page)).toBeDisabled()
  expect(await disk(page)).toEqual([])
  await panel(page).getByRole('button', { name: 'Подключить R2', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Принять измерение с R2', exact: true }).click()
  await emitR2(page, 'test-r2-error')
  await expect(save(page)).toBeDisabled()
  await expect(r2Evidence(page)).toHaveCount(0)
  await panel(page).getByRole('button', { name: 'Ручной ввод', exact: true }).click()
  await fill(page, false)
  await save(page).click()
  await expect(panel(page).getByText('Измерение сохранено на устройстве.', { exact: true })).toBeVisible()
  expect((await disk(page))[0].measurement.readings[0].source).toBe('manual')
})

test('BLE save acknowledgement loss retries the exact confirmed observation without a live device', async ({ page }) => {
  await installR2(page)
  await open(page)
  await armR2(page)
  await emitR2(page)
  await confirmR2(page).check()
  await page.evaluate(key => {
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function(k, v) {
      original.call(this, k, v)
      if (k === key) { Storage.prototype.setItem = original; throw new Error('lost acknowledgement') }
    }
  }, key)
  await save(page).click()
  await expect(panel(page).getByRole('alert')).toContainText('Не удалось сохранить')
  const first = await disk(page)
  expect(first).toHaveLength(1)
  await expect(saved(page).getByText('8,11%', { exact: true })).toHaveCount(0)
  await emitR2(page, 'test-r2-disconnect')
  await panel(page).getByRole('button', { name: 'Повторить сохранение измерения' }).click()
  await expect(saved(page).getByText('8,11%', { exact: true })).toBeVisible()
  expect(await disk(page)).toEqual(first)
  await emitR2(page)
  await page.reload()
  await expect(saved(page).getByText('8,11%', { exact: true })).toBeVisible()
  await expect(saved(page).getByRole('listitem')).toHaveCount(1)
  await expect(r2Evidence(page)).toHaveCount(0)
  expect(await disk(page)).toEqual(first)
})

test('leaving cup invalidates candidate and late packets cannot be saved into another cup', async ({ page }) => {
  await installR2(page)
  await open(page)
  await armR2(page)
  await emitR2(page)
  await confirmR2(page).check()
  await page.evaluate(({ cup, logKey }) => {
    localStorage.setItem(logKey, JSON.stringify([cup, { ...cup, id: 'other-cup', title: 'Другая чашка' }]))
    location.hash = '#/journal'
  }, { cup, logKey })
  await expect(panel(page)).toHaveCount(0)
  // Reload to pick up the separately seeded second cup.
  await page.goto('/#/journal/other-cup')
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Другая чашка' })).toBeVisible()
  await emitR2(page)
  expect(await disk(page)).toEqual([])
  await expect(confirmR2(page)).toHaveCount(0)
  await expect(save(page)).toBeDisabled()
})

test('unanchored historical preview measurements remain raw and are never interpreted as the displayed cup (A-02)', async ({ page }) => {
  const { cupAnchor: _ignored, ...legacy } = record
  await open(page, [legacy])
  await expect(saved(page).getByText('1,38%', { exact: true })).toHaveCount(0)
  expect(await disk(page)).toEqual([legacy])
  await fill(page, false)
  await save(page).click()
  await expect(panel(page).getByText('Измерение сохранено на устройстве.', { exact: true })).toBeVisible()
  const records = await disk(page)
  expect(records).toHaveLength(2)
  expect(records[0]).toEqual(legacy)
  expect(records[1]).toMatchObject({ logId: cup.id, cupAnchor: { createdAt: cup.createdAt, startedAt: cup.startedAt } })
  await page.reload()
  await expect(saved(page).getByText('1,38%', { exact: true })).toHaveCount(1)
})
test('a same-ID replacement cup cannot display the original anchored observation (A-02)', async ({ page }) => {
  const original = { ...record, cupAnchor: { createdAt: 21, startedAt: 21 } }
  await open(page, [original])
  await expect(saved(page).getByText('1,38%', { exact: true })).toHaveCount(0)
  await expect(panel(page).getByLabel('TDS 1, %', { exact: true })).toBeDisabled()
  await expect(save(page)).toBeDisabled()
  expect(await disk(page)).toEqual([original])
})

const mutationLock = 'brewmate:journal-mutation:v1'
async function holdMutation(page: Page) {
  await page.evaluate(name => new Promise<void>((resolve, reject) => {
    void navigator.locks.request(name, async () => {
      resolve()
      await new Promise<void>(done => window.addEventListener('test-release-mutation', () => done(), { once: true }))
    }).catch(reject)
  }), mutationLock)
}
const releaseMutation = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('test-release-mutation')))
const pendingMutations = (page: Page) => page.evaluate(async name =>
  (await navigator.locks.query()).pending?.filter(lock => lock.name === name).length ?? 0, mutationLock)
async function secondCupPage(context: import('@playwright/test').BrowserContext, id = cup.id) {
  const other = await context.newPage()
  await other.goto('/#/journal/' + id)
  await expect(panel(other)).toBeVisible()
  return other
}

test('two actual tabs queue distinct confirmed observations and both survive reload and backup (A-01)', async ({ page, context }, testInfo) => {
  await open(page)
  const other = await secondCupPage(context)
  const barrier = await context.newPage()
  await barrier.goto('/#/journal')
  await fill(page, false)
  await fill(other, false)
  await panel(other).getByLabel('TDS 1, %', { exact: true }).fill('1,42')
  await holdMutation(barrier)
  try {
    await Promise.all([save(page).click(), save(other).click()])
    await expect.poll(() => pendingMutations(barrier)).toBe(2)
    expect(await disk(page)).toEqual([])
  } finally { await releaseMutation(barrier) }
  await expect.poll(async () => (await disk(page)).length).toBe(2)
  await expect(saved(page).getByText('1,38%', { exact: true })).toBeVisible()
  await expect(saved(other).getByText('1,42%', { exact: true })).toBeVisible()
  const records = await disk(page)
  expect(new Set(records.map((r: { id: string }) => r.id)).size).toBe(2)
  await page.reload()
  await expect(saved(page).getByText('1,38%', { exact: true })).toBeVisible()
  await expect(saved(page).getByText('1,42%', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Заваривание/ }).click()
  await page.getByRole('button', { name: 'Настройки' }).click()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click()])
  const path = testInfo.outputPath('concurrent-observations.json')
  await download.saveAs(path)
  expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ app: 'brewmate', version: 2, payload: { extractionRecords: records } })
  await other.close()
  await barrier.close()
})

for (const deleteFirst of [true, false]) {
  test('queued same-cup ' + (deleteFirst ? 'deletion then append' : 'append then deletion') + ' never acknowledges a stale parent (A-01)', async ({ page, context }) => {
    await open(page)
    const other = await secondCupPage(context)
    await fill(page, false)
    const barrier = await context.newPage()
    await barrier.goto('/#/journal')
    const remove = () => other.getByRole('button', { name: 'Удалить запись' }).click()
    await holdMutation(barrier)
    try {
      await (deleteFirst ? remove() : save(page).click())
      await expect.poll(() => pendingMutations(barrier)).toBe(1)
      await (deleteFirst ? save(page).click() : remove())
      await expect.poll(() => pendingMutations(barrier)).toBe(2)
      expect(await disk(page)).toEqual([])
      expect(await page.evaluate(logKey => JSON.parse(localStorage.getItem(logKey) ?? '[]').length, logKey)).toBe(1)
    } finally { await releaseMutation(barrier) }
    await expect(other).toHaveURL(/#\/journal$/)
    await expect.poll(() => pendingMutations(barrier)).toBe(0)
    expect(await disk(page)).toEqual([])
    if (deleteFirst) {
      await expect(panel(page).getByText('Измерение сохранено на устройстве.', { exact: true })).toHaveCount(0)
      await expect(panel(page).getByRole('alert')).toContainText('чашка')
    }
    await page.reload()
    await expect(panel(page)).toHaveCount(0)
    await other.close()
    await barrier.close()
  })
}

test('unavailable cross-context coordination refuses observation without losing its draft (A-01)', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }))
  await open(page)
  await fill(page, false)
  await save(page).click()
  await expect(panel(page).getByRole('alert')).toContainText('Не удалось')
  expect(await disk(page)).toEqual([])
  await expect(panel(page).getByLabel('TDS 1, %', { exact: true })).toHaveValue('1,38')
})

test('append and prune of a different cup serialize without losing the new observation (A-01)', async ({ page, context }) => {
  const otherCup = { ...cup, id: 'other-pruned-cup', title: 'Удаляемая чашка' }
  const old = { ...record, logId: otherCup.id, id: 'old-other-observation' }
  await open(page, [old])
  await page.evaluate(({ cup, otherCup, logKey }) => localStorage.setItem(logKey, JSON.stringify([cup, otherCup])), { cup, otherCup, logKey })
  const other = await secondCupPage(context, otherCup.id)
  const barrier = await context.newPage()
  await barrier.goto('/#/journal')
  await fill(page, false)
  await holdMutation(barrier)
  try {
    await save(page).click()
    await expect.poll(() => pendingMutations(barrier)).toBe(1)
    await other.getByRole('button', { name: 'Удалить запись' }).click()
    await expect.poll(() => pendingMutations(barrier)).toBe(2)
    expect(await disk(page)).toEqual([old])
  } finally { await releaseMutation(barrier) }
  await expect(other).toHaveURL(/#\/journal$/)
  await expect.poll(async () => (await disk(page)).map((item: { logId: string }) => item.logId)).toEqual([cup.id])
  await page.reload()
  await expect(saved(page).getByText('1,38%', { exact: true })).toBeVisible()
  await barrier.close()
  await other.close()
})

test('an observation appended while cloud PATCH is pending survives local apply and next sync (A-01)', async ({ page, context }) => {
  await open(page)
  const other = await secondCupPage(context)
  await page.evaluate(() => localStorage.setItem('brewmate.sync.v1', JSON.stringify({
    url: 'https://extraction-concurrency.invalid', anonKey: 'synthetic-key', code: 'BM-TEST-TEST-TEST',
  })))
  const remoteCup = { ...cup, id: 'remote-deleted-cup', title: 'Удалённая чашка' }
  const remoteObservation = { ...record, id: 'remote-pruned-observation', logId: remoteCup.id }
  let remote: unknown = { logs: [cup, remoteCup], extractionRecords: [remoteObservation], deleted: { [remoteCup.id]: 20 } }
  const writes: unknown[] = []
  let resumePatch: () => void = () => undefined
  const pause = new Promise<void>(resolve => { resumePatch = resolve })
  await context.route('https://extraction-concurrency.invalid/**', async route => {
    const method = route.request().method()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,PATCH,OPTIONS',
      'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (method === 'GET') return route.fulfill({ json: [{ data: remote, updated_at: '2026-01-01T00:00:00.000Z' }], headers })
    if (method === 'PATCH') {
      remote = route.request().postDataJSON().data
      writes.push(remote)
      if (writes.length === 1) await pause
      return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
    }
    return route.abort()
  })
  await page.getByRole('button', { name: /Заваривание/ }).click()
  await page.getByRole('button', { name: 'Настройки' }).click()
  await fill(other, false)
  try {
    await page.getByRole('button', { name: /Синхронизировать/ }).click()
    await expect.poll(() => writes.length).toBe(1)
    expect(writes[0]).toMatchObject({ extractionRecords: [], deleted: { [remoteCup.id]: 20 } })
    // The local stage has committed before PATCH and the lock is free.
    expect(await disk(other)).toMatchObject({ staged: [{ record: remoteObservation }] })
    await save(other).click()
    await expect(saved(other).getByText('1,38%', { exact: true })).toBeVisible()
  } finally { resumePatch() }
  await expect(page.getByText(/Готово: данные синхронизированы/)).toBeVisible()
  const after = await disk(other)
  expect(after.records).toHaveLength(1)
  expect(after.records[0]).toMatchObject({ logId: cup.id })
  expect(after.staged).toEqual([{ record: remoteObservation, anchor: remoteObservation.cupAnchor }])
  await other.reload()
  await expect(saved(other).getByText('1,38%', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: /Синхронизировать/ }).click()
  await expect.poll(() => writes.length).toBe(2)
  await expect(page.getByText(/Готово: данные синхронизированы/)).toBeVisible()
  expect(writes[1]).toMatchObject({ extractionRecords: after.records })
  expect(await disk(other)).toEqual(after)
  await other.close()
})

test('queued journal note edits retain newest text and an independent rating (A-01)', async ({ page, context }) => {
  await open(page)
  const barrier = await context.newPage()
  await barrier.goto('/#/journal')
  const note = page.getByPlaceholder('Кисло — помол мельче; горчит — вода холоднее…')
  const rating = page.getByRole('button', { name: 'Оценка: 4 из 5' })
  const journal = () => page.evaluate(logKey => JSON.parse(localStorage.getItem(logKey) ?? '[]')[0], logKey)
  await holdMutation(barrier)
  try {
    await note.fill('first')
    await note.fill('latest')
    await rating.click()
    await expect.poll(() => pendingMutations(barrier)).toBe(3)
    await expect(note).toHaveValue('latest')
    expect((await journal()).notes).toBeUndefined()
    expect((await journal()).rating).toBeUndefined()
  } finally { await releaseMutation(barrier) }
  await expect.poll(journal).toMatchObject({ notes: 'latest', rating: 4 })
  await expect(page.getByText('Сохранение заметки…', { exact: true })).toHaveCount(0)
  await expect(page.getByText(/Заметка не сохранена/)).toHaveCount(0)
  await page.reload()
  await expect(note).toHaveValue('latest')
  await expect(rating).toHaveAttribute('aria-pressed', 'true')
  await barrier.close()
})

test('StrictMode: remount in the same document invalidates a delayed chooser and unconfirmed capture (C-02)', async ({ page }) => {
  await installR2(page, true)
  await open(page)
  const otherCup = { ...cup, id: 'strict-mode-other', title: 'Вторая чашка' }
  await page.evaluate(({ cup, otherCup, logKey }) => localStorage.setItem(logKey, JSON.stringify([cup, otherCup])), { cup, otherCup, logKey })
  await page.reload()
  await expect(panel(page)).toBeVisible()
  await panel(page).getByRole('button', { name: 'Bluetooth R2', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Подключить R2', exact: true }).click()
  await expect(panel(page).getByText('Подключение к R2…', { exact: true })).toBeVisible()
  // Change the keyed panel in the same document, without resetting the JS realm.
  await page.evaluate(id => { location.hash = '#/journal/' + id }, otherCup.id)
  await expect(page.getByRole('heading', { name: otherCup.title })).toBeVisible()
  await page.evaluate(async () => {
    window.dispatchEvent(new Event('test-r2-release-chooser'))
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
  })
  await expect(confirmR2(page)).toHaveCount(0)
  await armR2(page)
  await emitR2(page)
  await expect(confirmR2(page)).toBeVisible()
  await panel(page).getByRole('button', { name: 'Ручной ввод', exact: true }).click()
  await emitR2(page)
  await panel(page).getByRole('button', { name: 'Bluetooth R2', exact: true }).click()
  await expect(confirmR2(page)).toHaveCount(0)
  await expect(panel(page).getByRole('button', { name: 'Подключить R2', exact: true })).toBeVisible()
  await expect(save(page)).toBeDisabled()
  expect(await disk(page)).toEqual([])
  await page.evaluate(id => { location.hash = '#/journal/' + id }, cup.id)
  await expect(page.getByRole('heading', { name: cup.title })).toBeVisible()
  await armR2(page)
  await emitR2(page)
  await confirmR2(page).check()
  await save(page).click()
  await expect(saved(page).getByText('8,11%', { exact: true })).toBeVisible()
  expect(await disk(page)).toMatchObject([{ logId: cup.id, measurement: { readings: [{ source: 'ble' }] } }])
})

test('three-round device average is available only after finish and persists exact evidence (J-01)', async ({ page }) => {
  await installR2(page)
  await open(page)
  await armR2(page)
  await emitR2(page, 'test-r2-average-rounds')
  await expect(panel(page).getByText(/Измерение… 3\/3/)).toBeVisible()
  await expect(r2Evidence(page)).toHaveCount(0)
  await expect(confirmR2(page)).toHaveCount(0)
  await expect(save(page)).toBeDisabled()
  expect(await disk(page)).toEqual([])
  await emitR2(page, 'test-r2-average-finish')
  await expect(confirmR2(page)).toBeVisible()
  await expect(panel(page).getByText('Получено с R2: 8,15%. До подтверждения не сохраняется.', { exact: true })).toBeVisible()
  await expect(r2Evidence(page).getByRole('listitem')).toHaveCount(3)
  await expect(r2Evidence(page).getByText('Раунд 1: 8,14% · 16,9 °C · RI 1,34745', { exact: true })).toBeVisible()
  await expect(r2Evidence(page).getByText('Раунд 2: 8,15% · 17,0 °C · RI 1,34746', { exact: true })).toBeVisible()
  await expect(r2Evidence(page).getByText('Раунд 3: 8,15% · 17,4 °C · RI 1,34747', { exact: true })).toBeVisible()
  await expect(r2Evidence(page).getByText(/Средняя температура|Средний RI|Температура образца:|Показатель преломления \(RI\):/)).toHaveCount(0)
  expect(await disk(page)).toEqual([])
  await expect(save(page)).toBeDisabled()
  await panel(page).getByLabel('Фактическая доза, г').fill('18')
  await panel(page).getByLabel('Масса напитка, г').fill('36')
  await expect(save(page)).toBeDisabled()
  await confirmR2(page).check()
  await expect(save(page)).toBeEnabled()
  expect(await disk(page)).toEqual([])
  await save(page).click()
  await expect(saved(page).getByText('16,30%', { exact: true })).toBeVisible()
  const records = await disk(page)
  expect(records).toHaveLength(1)
  const reading = records[0].measurement.readings[0]
  expect(reading).toMatchObject({ tdsPercent: 8.15, source: 'ble', evidence: {
    mode: 'average', samples: [
      { tdsPercent: 8.14, refractiveIndex: 1.34745, sampleTemperature: { value: 16.9, unit: 'C' } },
      { tdsPercent: 8.15, refractiveIndex: 1.34746, sampleTemperature: { value: 17, unit: 'C' } },
      { tdsPercent: 8.15, refractiveIndex: 1.34747, sampleTemperature: { value: 17.4, unit: 'C' } },
    ],
  } })
  expect(reading).not.toHaveProperty('sampleTemperature')
  expect(reading).not.toHaveProperty('refractiveIndex')
  await page.reload()
  await expect(saved(page).getByText('16,30%', { exact: true })).toBeVisible()
  await expect(saved(page).getByRole('listitem')).toHaveCount(1)
  await expect(r2Evidence(page)).toHaveCount(0)
  expect(await disk(page)).toEqual(records)
})

test('checksum-valid positive TDS with invalid RI never becomes a saveable measurement (C-01)', async ({ page }) => {
  await installR2(page)
  await open(page)
  await armR2(page)
  await emitR2(page, 'test-r2-invalid-ri')
  await expect(panel(page).getByText(/Измерение не завершено \(protocol\)/)).toBeVisible()
  await expect(confirmR2(page)).toHaveCount(0)
  await expect(save(page)).toBeDisabled()
  expect(await disk(page)).toEqual([])
  await panel(page).getByRole('button', { name: 'Ручной ввод', exact: true }).click()
  await fill(page, false)
  await save(page).click()
  await expect(saved(page).getByText('1,38%', { exact: true })).toBeVisible()
  expect((await disk(page))[0].measurement.readings[0].source).toBe('manual')
})

test('R2 explicit Bluefy alternative uses a separate gesture and retains strict device checks (#193)', async ({ page }) => {
  await page.addInitScript(() => {
    const requests: unknown[] = []
    Object.defineProperty(window, 'r2TestDiscoveryRequests', { value: requests })
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
      requestDevice: async (options: unknown) => {
        requests.push(options)
        throw { name: 'NotFoundError' }
      },
    } })
  })
  await open(page)
  await panel(page).getByRole('button', { name: 'Bluetooth R2', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Подключить R2', exact: true }).click()
  await expect(panel(page).getByText(/R2-CHOOSER\/NotFoundError/)).toBeVisible()
  const calls = () => page.evaluate(() => (window as unknown as { r2TestDiscoveryRequests: unknown[] }).r2TestDiscoveryRequests)
  expect(await calls()).toEqual([{ filters: [{ namePrefix: 'DiFluid R2' }], optionalServices: [0x00ff] }])
  await panel(page).getByRole('button', { name: 'Подключить R2 через Bluefy', exact: true }).click()
  await expect(panel(page).getByText(/R2-CHOOSER\/NotFoundError/)).toBeVisible()
  expect(await calls()).toEqual([
    { filters: [{ namePrefix: 'DiFluid R2' }], optionalServices: [0x00ff] },
    { filters: [{ namePrefix: 'DiFluid R2', services: [0x00ff] }] },
  ])
  expect(await disk(page)).toEqual([])
})

test('R2 bridge rejection reports safe stage and preserves offline manual capture (#193)', async ({ page, context }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: {
      requestDevice: async () => { throw { name: 'NetworkError', message: 'private-device-identifier' } },
    } })
  })
  await open(page)
  await context.setOffline(true)
  await panel(page).getByRole('button', { name: 'Bluetooth R2', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Подключить R2', exact: true }).click()
  await expect(panel(page).getByText(/R2-CHOOSER\/NetworkError/)).toBeVisible()
  await expect(panel(page).getByText(/private-device-identifier/)).toHaveCount(0)
  expect(await disk(page)).toEqual([])
  await panel(page).getByRole('button', { name: 'Ручной ввод', exact: true }).click()
  await fill(page, false)
  await save(page).click()
  await expect(saved(page).getByText('1,38%', { exact: true })).toBeVisible()
  expect((await disk(page))[0].measurement.readings[0].source).toBe('manual')
})

test('unverified R2 firmware is refused without blocking offline manual measurement (J-07)', async ({ page, context }) => {
  await installR2(page, false, 'V240')
  await open(page)
  await context.setOffline(true)
  await panel(page).getByRole('button', { name: 'Bluetooth R2', exact: true }).click()
  await panel(page).getByRole('button', { name: 'Подключить R2', exact: true }).click()
  await expect(panel(page).getByText(/Прошивка R2 пока не проверена: V240/)).toBeVisible()
  await expect(confirmR2(page)).toHaveCount(0)
  await expect(save(page)).toBeDisabled()
  expect(await disk(page)).toEqual([])
  await panel(page).getByRole('button', { name: 'Ручной ввод', exact: true }).click()
  await fill(page, false)
  await save(page).click()
  await expect(saved(page).getByText('1,38%', { exact: true })).toBeVisible()
  expect((await disk(page))[0].measurement.readings[0].source).toBe('manual')
})

for (const action of ['repeat', 'delete'] as const) {
  test('R2-01: leaving the cup cancels queued ' + action + ' before the lock is granted', async ({ page, context }) => {
    await open(page, [record])
    const barrier = await context.newPage()
    await barrier.goto('/#/journal')
    const keys = [logKey, key, 'brewmate.recipes.v1', 'brewmate.deleted.v1']
    const snapshot = () => page.evaluate(keys => keys.map(k => localStorage.getItem(k)), keys)
    const before = await snapshot()
    await holdMutation(barrier)
    try {
      await page.getByRole('button', { name: action === 'repeat' ? 'Создать рецепт по плану записи' : 'Удалить запись' }).click()
      await expect.poll(() => pendingMutations(barrier)).toBe(1)
      await page.getByRole('button', { name: /Заваривание/ }).click()
      await expect(page).toHaveURL(/#\/$/)
      await expect.poll(() => pendingMutations(barrier)).toBe(0)
      expect(await snapshot()).toEqual(before)
    } finally { await releaseMutation(barrier) }
    // A subsequent exclusive request is a barrier: earlier queued operations
    // have either completed or been cancelled, not merely delayed.
    await barrier.evaluate(name => navigator.locks.request(name, () => undefined), mutationLock)
    await expect.soft(page).toHaveURL(/#\/$/)
    expect(await snapshot()).toEqual(before)
    await page.reload()
    expect(await snapshot()).toEqual(before)
    await barrier.close()
  })
}

test('R2-01: duplicate and opposing intents cannot queue while repeat is waiting', async ({ page, context }) => {
  await open(page, [record])
  const barrier = await context.newPage()
  await barrier.goto('/#/journal')
  const repeat = page.getByRole('button', { name: 'Создать рецепт по плану записи' })
  const remove = page.getByRole('button', { name: 'Удалить запись' })
  await holdMutation(barrier)
  try {
    await repeat.click()
    await expect.poll(() => pendingMutations(barrier)).toBe(1)
    await expect(repeat).toBeDisabled()
    await expect(remove).toBeDisabled()
    await repeat.evaluate((button: HTMLButtonElement) => button.click())
    await remove.evaluate((button: HTMLButtonElement) => button.click())
    expect(await pendingMutations(barrier)).toBe(1)
  } finally { await releaseMutation(barrier) }
  await expect(page.getByRole('button', { name: 'Старт' })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toHaveLength(1)
  expect(await disk(page)).toEqual([record])
  expect(await page.evaluate(k => JSON.parse(localStorage.getItem(k)!), logKey)).toEqual([cup])
})

test('R2-01: lock timeout leaves route and data unchanged; retry succeeds', async ({ page, context }) => {
  test.setTimeout(30000)
  await open(page, [record])
  const barrier = await context.newPage()
  await barrier.goto('/#/journal')
  const repeat = page.getByRole('button', { name: 'Создать рецепт по плану записи' })
  await holdMutation(barrier)
  try {
    await repeat.click()
    await expect(page.getByRole('status').filter({ hasText: /Журнал занят другой вкладкой/ })).toBeVisible({ timeout: 15000 })
    await expect(page).toHaveURL(new RegExp(cup.id + '$'))
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toEqual([])
    expect(await disk(page)).toEqual([record])
    await expect.poll(() => pendingMutations(barrier)).toBe(0)
  } finally { await releaseMutation(barrier) }
  await repeat.click()
  await expect(page.getByRole('button', { name: 'Старт' })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))).toHaveLength(1)
})

test('browser compatibility: secure context without Web Bluetooth retains offline manual capture and journal edits', async ({ page, context }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: undefined }))
  await open(page)
  expect(await page.evaluate(() => ({ secure: isSecureContext, locks: typeof navigator.locks?.request, bluetooth: navigator.bluetooth })))
    .toMatchObject({ secure: true, locks: 'function', bluetooth: undefined })
  await expect(panel(page).getByRole('button', { name: 'Bluetooth R2', exact: true })).toBeDisabled()
  await expect(panel(page).getByText(/Bluetooth недоступен в этом браузере/)).toBeVisible()
  await expect(r2Evidence(page)).toHaveCount(0)
  await context.setOffline(true)
  await fill(page, false)
  await save(page).click()
  await expect(saved(page).getByText('1,38%', { exact: true })).toBeVisible()
  await page.getByPlaceholder('Кисло — помол мельче; горчит — вода холоднее…').fill('offline manual')
  await expect.poll(() => page.evaluate(k => JSON.parse(localStorage.getItem(k)!)[0].notes, logKey)).toBe('offline manual')
  const records = await disk(page)
  expect(records).toHaveLength(1)
  expect(records[0].measurement.readings[0].source).toBe('manual')
  expect(records[0].measurement.readings[0]).not.toHaveProperty('evidence')
  await context.setOffline(false)
  await page.reload()
  await expect(saved(page).getByText('1,38%', { exact: true })).toBeVisible()
  await expect(page.getByPlaceholder('Кисло — помол мельче; горчит — вода холоднее…')).toHaveValue('offline manual')
  expect(await disk(page)).toEqual(records)
})

test('photo grind requires explicit scale confirmation and refuses a dense sample (#199)', async ({ page }) => {
  await open(page)
  const grindData = () => page.evaluate(() => ['brewmate.grindchecks.v1','brewmate.photo-grind-profiles.v1'].map(k => localStorage.getItem(k)))
  const beforeGrind = await grindData()
  await page.getByRole('button', { name: /Проверить помол по фото/ }).click()
  const png = await page.evaluate(() => {
    const cv=document.createElement('canvas'); cv.width=800; cv.height=800
    const c=cv.getContext('2d')!
    c.fillStyle='#f0f0f0'; c.fillRect(0,0,800,800)
    const disc=(x:number,y:number,r:number,color:string)=>{c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()}
    disc(400,200,120,'#929292')
    disc(400,490,150,'#50351f')
    for(let y=690;y<=750;y+=15)for(let x=65;x<=735;x+=15)disc(x,y,4,'#50351f')
    return cv.toDataURL('image/png').split(',')[1]
  })
  await page.locator('input[type=file]').setInputFiles({name:'synthetic-grind.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
  const measure=page.getByRole('button',{name:'Измерить помол',exact:true})
  await expect(measure).toBeDisabled()
  const confirm=page.getByRole('checkbox',{name:/Кольцо совпадает с краями монеты/})
  await expect(confirm).toBeDisabled()
  await page.getByRole('button',{name:'5 ₽',exact:true}).click()
  await confirm.check()
  await expect(measure).toBeEnabled()
  await page.getByRole('button',{name:'2 ₽',exact:true}).click()
  await expect(confirm).not.toBeChecked()
  await expect(measure).toBeDisabled()
  // Move the automatic suggestion to the known synthetic coin center.
  const canvas = page.locator('canvas')
  const box = await canvas.boundingBox()
  if (!box) throw new Error('missing photo canvas')
  await canvas.click({position:{x:box.width/2,y:box.height/4}})
  await page.getByRole('button',{name:'5 ₽',exact:true}).click()
  await confirm.check()
  await measure.click()
  await expect(page.getByText(/Снимок непригоден для рекомендации по помолу/)).toBeVisible()
  await expect(page.getByText('Предварительное наблюдение по отдельным частицам', {exact:true})).toBeVisible()
  await expect(page.getByText(/Не описывает весь помол и не используется для калибровки/)).toBeVisible()
  await expect(page.getByText(/ниже порога разрешения:/)).toBeVisible()
  await expect(page.getByText('Следующая чашка без фото',{exact:true})).toBeVisible()
  await expect(page.getByRole('button',{name:'Сохранить замер',exact:true})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Сохранить как ситовой референс'})).toHaveCount(0)
  await expect(page.getByRole('button',{name:'Спросить ИИ'})).toHaveCount(0)
  expect(await grindData()).toEqual(beforeGrind)
})

test('photo grind accepts separated resolved grains and retains normal advice (#201)', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Проверить помол по фото/ }).click()
  const png = await page.evaluate(() => {
    const cv=document.createElement('canvas'); cv.width=800; cv.height=800
    const c=cv.getContext('2d')!
    c.fillStyle='#f0f0f0'; c.fillRect(0,0,800,800)
    const disc=(x:number,y:number,r:number,color:string)=>{c.fillStyle=color;c.beginPath();c.arc(x,y,r,0,Math.PI*2);c.fill()}
    disc(400,200,120,'#929292')
    for(let y=380;y<=740;y+=24)for(let x=65;x<=735;x+=24)disc(x,y,6,'#50351f')
    // Moderate neutral texture must not count as coffee.
    for(let x=70;x<=730;x+=35)disc(x,350,4,'#888888')
    return cv.toDataURL('image/png').split(',')[1]
  })
  await page.locator('input[type=file]').setInputFiles({name:'synthetic-clean-grind.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
  await page.getByRole('button',{name:'5 ₽',exact:true}).click()
  await page.getByRole('slider').fill('120')
  await page.getByRole('checkbox',{name:/Кольцо совпадает с краями монеты/}).check()
  await page.getByRole('button',{name:'Измерить помол',exact:true}).click()
  await expect(page.getByText(/Оценка помола ≈/)).toBeVisible()
  await expect(page.getByRole('button',{name:'Сохранить замер',exact:true})).toBeVisible()
  await expect(page.getByText(/Снимок непригоден для рекомендации по помолу/)).toHaveCount(0)
  await expect(page.getByText('Предварительное наблюдение по отдельным частицам',{exact:true})).toHaveCount(0)
})

test('grind help offers a taste-only experiment without changing stored calibration (#203)', async ({ page }) => {
  await open(page)
  await page.getByRole('button', { name: /Проверить помол по фото/ }).click()
  const snapshot = () => page.evaluate(() => ['brewmate.grindchecks.v1','brewmate.photo-grind-profiles.v1'].map(k => localStorage.getItem(k)))
  const before = await snapshot()
  await expect(page.getByText('Следующая чашка без фото',{exact:true})).toBeVisible()
  await page.getByRole('button',{name:'Кисло',exact:true}).click()
  await expect(page.getByText(/Если кислотность неприятная/)).toBeVisible()
  await page.getByRole('button',{name:'Горько',exact:true}).click()
  await expect(page.getByText(/Если чашка чрезмерно горькая/)).toBeVisible()
  await expect(page.getByText(/Это не измерение помола и не калибровка/)).toBeVisible()
  expect(await snapshot()).toEqual(before)
})

test('retaking a photo while analysis is pending cannot publish a stale result (#203)', async ({ page }) => {
  await page.clock.install()
  await open(page)
  const snapshot = () => page.evaluate(() => ['brewmate.grindchecks.v1','brewmate.photo-grind-profiles.v1'].map(k => localStorage.getItem(k)))
  const before = await snapshot()
  await page.getByRole('button', { name: /Проверить помол по фото/ }).click()
  // Same separated synthetic grains as the existing accepted-frame test.
  const png = await page.evaluate(() => {
    const cv = document.createElement('canvas'); cv.width = 800; cv.height = 800
    const c = cv.getContext('2d')!
    c.fillStyle = '#f0f0f0'; c.fillRect(0, 0, 800, 800)
    const disc = (x: number, y: number, r: number, color: string) => {
      c.fillStyle = color; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill()
    }
    disc(400, 200, 120, '#929292')
    for (let y = 380; y <= 740; y += 24) for (let x = 65; x <= 735; x += 24) disc(x, y, 6, '#50351f')
    for (let x = 70; x <= 730; x += 35) disc(x, 350, 4, '#888888')
    return cv.toDataURL('image/png').split(',')[1]
  })
  await page.locator('input[type=file]').setInputFiles({ name: 'synthetic-retake.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await page.getByRole('button', { name: '5 ₽', exact: true }).click()
  await page.getByRole('slider').fill('120')
  await page.getByRole('checkbox', { name: /Кольцо совпадает с краями монеты/ }).check()
  const measure = page.getByRole('button', { name: 'Измерить помол', exact: true })
  await expect(measure).toBeEnabled()
  await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000))
  // Dispatch the visible, enabled controls without wall-clock races while
  // the mocked clock is paused. The actual analysis callback is not mocked.
  await measure.dispatchEvent('click')
  await expect(page.getByRole('button', { name: 'Считаю…', exact: true })).toBeDisabled()
  const retake = page.getByRole('button', { name: 'Переснять', exact: true })
  await expect(retake).toBeVisible()
  await expect(retake).toBeEnabled()
  await retake.dispatchEvent('click')
  const setup = page.getByRole('button', { name: /Сфоткать помол/ })
  await expect(setup).toBeVisible()
  await page.clock.runFor(100)
  await expect(setup).toBeVisible()
  await expect(page.getByText(/Оценка помола ≈/)).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Сохранить замер', exact: true })).toHaveCount(0)
  expect(await snapshot()).toEqual(before)
})

for (const edit of ['coin denomination', 'radius slider', 'ring center', 'ring edge'] as const) {
  test(`changing ${edit} while analysis is pending invalidates the old scale (#203)`, async ({ page }) => {
    await page.clock.install()
    await open(page)
    const snapshot = () => page.evaluate(() => ['brewmate.grindchecks.v1','brewmate.photo-grind-profiles.v1'].map(k => localStorage.getItem(k)))
    const before = await snapshot()
    await page.getByRole('button', { name: /Проверить помол по фото/ }).click()
    // Same separated synthetic grains as the existing accepted-frame test.
    const png = await page.evaluate(() => {
      const cv = document.createElement('canvas'); cv.width = 800; cv.height = 800
      const c = cv.getContext('2d')!
      c.fillStyle = '#f0f0f0'; c.fillRect(0, 0, 800, 800)
      const disc = (x: number, y: number, r: number, color: string) => {
        c.fillStyle = color; c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill()
      }
      disc(400, 200, 120, '#929292')
      for (let y = 380; y <= 740; y += 24) for (let x = 65; x <= 735; x += 24) disc(x, y, 6, '#50351f')
      for (let x = 70; x <= 730; x += 35) disc(x, 350, 4, '#888888')
      return cv.toDataURL('image/png').split(',')[1]
    })
    await page.locator('input[type=file]').setInputFiles({ name: 'synthetic-retake.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
    await page.getByRole('button', { name: '5 ₽', exact: true }).click()
    const canvas = page.locator('canvas')
    const slider = page.getByRole('slider')
    const canvasPoint = async (x: number, y: number) => {
      await canvas.scrollIntoViewIfNeeded()
      const box = await canvas.boundingBox()
      if (!box) throw new Error('missing photo canvas')
      return { x: box.x + box.width * x / 800, y: box.y + box.height * y / 800 }
    }
    const drag = async (x: number, y: number, toX: number, toY: number) => {
      const start = await canvasPoint(x, y)
      const end = await canvasPoint(toX, toY)
      await page.mouse.move(start.x, start.y)
      await page.mouse.down()
      await page.mouse.move(end.x, end.y, { steps: 3 })
      await page.mouse.up()
    }
    const center = async (x: number, y: number) => {
      const point = await canvasPoint(x, y)
      await page.mouse.click(point.x, point.y)
    }
    await center(400, 200)
    await slider.fill('120')
    await page.getByRole('checkbox', { name: /Кольцо совпадает с краями монеты/ }).check()
    const measure = page.getByRole('button', { name: 'Измерить помол', exact: true })
    await expect(measure).toBeEnabled()
    await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1000))
    // Dispatch the visible, enabled controls without wall-clock races while
    // the mocked clock is paused. The actual analysis callback is not mocked.
    await measure.dispatchEvent('click')
    await expect(page.getByRole('button', { name: 'Считаю…', exact: true })).toBeDisabled()
    if (edit === 'coin denomination') {
      const secondCoin = page.getByRole('button', { name: '2 ₽', exact: true })
      await expect(secondCoin).toBeEnabled()
      await secondCoin.dispatchEvent('click')
    } else if (edit === 'radius slider') {
      await slider.fill('148')
      await expect(slider).toHaveValue('148')
    } else if (edit === 'ring center') {
      await drag(400, 200, 436, 218)
      await expect(slider).toHaveValue('120')
      // At the new center the overlay paints an orange cross, not the gray coin.
      expect(await canvas.evaluate((el: HTMLCanvasElement) => {
        const px = el.getContext('2d')!.getImageData(434, 216, 5, 5).data
        return px.some((v, i) => i % 4 === 0 && v > 230 && px[i + 1] > 110 && px[i + 1] < 185 && px[i + 2] < 65)
      })).toBe(true)
    } else {
      await drag(520, 200, 560, 200)
      expect(Number(await slider.inputValue())).toBeGreaterThan(145)
    }
    const confirmation = page.getByRole('checkbox', { name: /Кольцо совпадает/ })
    await expect(confirmation).not.toBeChecked()
    await page.clock.runFor(100)
    await expect(confirmation).toBeVisible()
    await expect(confirmation).toBeEnabled()
    await expect(confirmation).not.toBeChecked()
    await expect(page.getByRole('button', { name: 'Измерить помол', exact: true })).toBeDisabled()
    await expect(page.getByText(/Оценка помола ≈/)).toHaveCount(0)
    expect(await snapshot()).toEqual(before)
    await expect(page.getByRole('button', { name: 'Сохранить замер', exact: true })).toHaveCount(0)
    // Reconfirm the original scale and verify a fresh measurement is possible.
    if (edit === 'ring center') await center(400, 200)
    await slider.fill('120')
    await page.getByRole('button', { name: '5 ₽', exact: true }).dispatchEvent('click')
    await confirmation.dispatchEvent('click')
    await expect(confirmation).toBeChecked()
    await expect(measure).toBeEnabled()
    await measure.dispatchEvent('click')
    await page.clock.runFor(100)
    await expect(page.getByText(/Оценка помола ≈/)).toBeVisible()
    expect(await snapshot()).toEqual(before)
  })
}
