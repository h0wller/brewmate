import { expect, test } from '@playwright/test'
import type { BrewLog } from '../src/types'

const journal = 'brewmate.logs.v1'
const deleted = 'brewmate.deleted.v1'
const measurements = 'brewmate.extraction-records.v1'
const common = { method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 180, pourTo: 250 }], durationS: 180 } as const
const a: BrewLog = { ...common, steps: [...common.steps], id: 'a', title: 'QA чашка Rwanda', startedAt: 1, createdAt: 2 }
const b: BrewLog = { ...common, steps: [...common.steps], id: 'b', title: 'QA другая чашка', startedAt: 3, createdAt: 4 }
const rows = [a, b]
const sidecar = [{ version: 1, id: 'm-a', logId: 'a', cupAnchor: { createdAt: 2, startedAt: 1 }, measurement: {
  version: 1, selectedReadingIndex: 0, readings: [{ source: 'manual', instrument: 'other-refractometer', tdsPercent: 1.2, recordedAtMs: 123 }],
} }]
for (const width of [320, 390]) {
  test('empty journal opens recipes at ' + width, async ({ page, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.goto('/#/journal')
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    await page.getByRole('link', { name: 'Открыть рецепты →' }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), journal)).toBeNull()
  })
  test('delete cup confirmation cancel changes no bytes; accepted once at ' + width, async ({ page, context, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(({ journal, deleted, measurements, rows, sidecar }) => {
      if (localStorage.getItem('qa-safe-journal')) return
      localStorage.setItem(journal, JSON.stringify(rows))
      localStorage.setItem(deleted, JSON.stringify({ other: 99 }))
      localStorage.setItem(measurements, JSON.stringify(sidecar))
      localStorage.setItem('brewmate.recipes.v1', '[]')
      localStorage.setItem('qa-safe-journal', '1')
    }, { journal, deleted, measurements, rows, sidecar })
    await page.goto('/#/journal/a')
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    await expect(page.getByRole('heading', { name: a.title })).toBeVisible()
    const before = await page.evaluate(() => {
      const writes: string[] = []
      Object.assign(window, { __qaJournalWrites: writes })
      for (const method of ['setItem', 'removeItem', 'clear'] as const) {
        const original = Storage.prototype[method]
        Object.defineProperty(Storage.prototype, method, { configurable: true, value(this: Storage, ...args: string[]) {
          if (this === localStorage) writes.push(method + ':' + (args[0] ?? ''))
          return Reflect.apply(original, this, args)
        } })
      }
      return Object.fromEntries(Object.entries(localStorage))
    })
    const messages: string[] = []
    page.once('dialog', async dialog => { messages.push(dialog.type() + ':' + dialog.message()); await dialog.dismiss() })
    const button = page.getByRole('button', { name: 'Удалить запись', exact: true })
    await button.click()
    expect(messages).toEqual([expect.stringContaining('confirm:' )])
    expect(messages[0]).toContain(a.title)
    await expect(page).toHaveURL(/#\/journal\/a$/)
    const state = () => page.evaluate(() => ({
      bytes: Object.fromEntries(Object.entries(localStorage)),
      writes: (window as Window & { __qaJournalWrites: string[] }).__qaJournalWrites,
    }))
    expect(await state()).toEqual({ bytes: before, writes: [] })
    page.on('dialog', async dialog => { messages.push(dialog.type() + ':' + dialog.message()); await dialog.accept() })
    // Two synchronous taps are delivered before an async journal mutation settles.
    // They must not open two confirmations or write two deletion markers.
    await button.evaluate((el: HTMLButtonElement) => { el.click(); el.click() })
    await expect(page).toHaveURL(/#\/journal$/)
    const after = await state()
    expect(messages).toHaveLength(2)
    expect(messages[1]).toContain(a.title)
    expect(after.writes).toEqual(['setItem:' + deleted, 'setItem:' + journal])
    expect(JSON.parse(after.bytes[journal])).toEqual([b])
    const markers = JSON.parse(after.bytes[deleted])
    expect(markers).toEqual({ other: 99, a: expect.any(Number) })
    expect(markers.a).toBeGreaterThan(a.createdAt)
    expect(after.bytes[measurements]).toBe(before[measurements])
    const untouched = (bytes: Record<string,string>) => Object.fromEntries(Object.entries(bytes).filter(([k]) => k !== journal && k !== deleted))
    expect(untouched(after.bytes)).toEqual(untouched(before))
    await context.setOffline(false)
  })
}
