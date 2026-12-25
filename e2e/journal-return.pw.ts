import { expect, test } from '@playwright/test'
import type { BrewLog } from '../src/types'

const key = 'brewmate.logs.v1'
const entry = { method: 'v60', doseG: 15, waterG: 250, tempC: 93, durationS: 180, steps: [], startedAt: 100, createdAt: 101 } satisfies Partial<BrewLog>
const logs: BrewLog[] = [
  { ...entry, id: 'A', title: 'QA Cup A', notes: 'First note' },
  { ...entry, id: 'B', title: 'QA Cup B', startedAt: 200, createdAt: 201, doseG: 16 },
  { ...entry, id: 'C', title: 'QA Cup C', startedAt: 300, createdAt: 301 },
]

test.beforeEach(async ({ request }) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
})

async function offlineJournal(page: import('@playwright/test').Page) {
  await page.goto('/#/journal')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.context().setOffline(true)
}

for (const width of [320, 390]) {
  test('journal pair return, filters and read-only bytes ' + width, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(({ key, logs }) => {
      if (!localStorage.getItem('qa-journal-return')) {
        localStorage.setItem(key, JSON.stringify(logs))
        localStorage.setItem('qa-journal-return', '1')
      }
    }, { key, logs })
    await offlineJournal(page)
    const bytes = async () => page.evaluate(() => [
      localStorage.getItem('brewmate.logs.v1'), localStorage.getItem('brewmate.deleted.v1'),
      localStorage.getItem('brewmate.extraction-records.v1'), localStorage.getItem('brewmate.recipes.v1'),
    ])
    const before = await bytes()
    await page.getByLabel('Поиск по журналу').fill('QA Cup')
    await page.getByRole('combobox', { name: 'Оценка чашки', exact: true }).selectOption('unconfirmed')
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Сравнение чашек' })
    const left = panel.getByRole('combobox', { name: 'Первая чашка', exact: true })
    const right = panel.getByRole('combobox', { name: 'Вторая чашка', exact: true })
    await left.selectOption('A'); await right.selectOption('B')
    await panel.getByRole('button', { name: 'Открыть первую чашку' }).click()
    await expect(page.getByRole('heading', { name: 'QA Cup A' })).toBeVisible()
    await page.getByRole('button', { name: '← Журнал' }).click()
    await expect(panel).toBeVisible()
    await expect(left).toHaveValue('A'); await expect(right).toHaveValue('B')
    await expect(page.getByLabel('Поиск по журналу')).toHaveValue('QA Cup')
    await expect(page.getByRole('combobox', { name: 'Оценка чашки', exact: true })).toHaveValue('unconfirmed')
    expect(await bytes()).toEqual(before)
    await panel.getByRole('button', { name: 'Открыть вторую чашку' }).click()
    await page.goBack()
    await expect(panel).toBeVisible()
    await expect(left).toHaveValue('A'); await expect(right).toHaveValue('B')
    expect(await bytes()).toEqual(before)
    await page.getByRole('button', { name: 'Закрыть сравнение' }).click()
    await expect(panel).toHaveCount(0)
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    await expect(left).toHaveValue(''); await expect(right).toHaveValue('')
    expect(await bytes()).toEqual(before)
    await context.setOffline(false)
  })

  for (const change of ['delete', 'update', 'replace'] as const) test('external ' + change + ' does not revive a saved pair ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(({ key, logs }) => {
      if (!localStorage.getItem('qa-journal-return')) {
        localStorage.setItem(key, JSON.stringify(logs))
        localStorage.setItem('qa-journal-return', '1')
      }
    }, { key, logs })
    await offlineJournal(page)
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Сравнение чашек' })
    await panel.getByRole('combobox', { name: 'Первая чашка', exact: true }).selectOption('A')
    await panel.getByRole('combobox', { name: 'Вторая чашка', exact: true }).selectOption('B')
    await panel.getByRole('button', { name: 'Открыть первую чашку' }).click()
    const changed = change === 'delete' ? logs.filter(cup => cup.id !== 'B') : logs.map(cup => cup.id !== 'B' ? cup :
      change === 'replace' ? { ...cup, createdAt: cup.createdAt + 100, startedAt: cup.startedAt + 100 } : { ...cup, notes: 'Changed elsewhere' })
    await page.evaluate(({ key, changed }) => localStorage.setItem(key, JSON.stringify(changed)), { key, changed })
    await page.getByRole('button', { name: '← Журнал' }).click()
    await expect(panel).toBeVisible()
    await expect(panel.getByRole('combobox', { name: 'Первая чашка', exact: true })).toHaveValue('A')
    await expect(panel.getByRole('combobox', { name: 'Вторая чашка', exact: true })).toHaveValue('')
    await expect(panel.getByText(/Ранее выбранная чашка удалена или недоступна/)).toBeVisible()
    await expect(panel.getByRole('button', { name: 'Повторить план Б' })).toHaveCount(0)
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(JSON.stringify(changed))
  })
  test('local note update and deletion preserve only current pair data ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(({ key, logs }) => {
      if (!localStorage.getItem('qa-journal-return')) {
        localStorage.setItem(key, JSON.stringify(logs))
        localStorage.setItem('qa-journal-return', '1')
      }
    }, { key, logs })
    await offlineJournal(page)
    await page.getByRole('button', { name: 'Сравнить чашки', exact: true }).click()
    const panel = page.getByRole('region', { name: 'Сравнение чашек' })
    const left = panel.getByRole('combobox', { name: 'Первая чашка', exact: true })
    const right = panel.getByRole('combobox', { name: 'Вторая чашка', exact: true })
    await left.selectOption('A'); await right.selectOption('B')
    await panel.getByRole('button', { name: 'Открыть первую чашку' }).click()
    await page.getByLabel('Заметка о вкусе или следующей пробе').fill('Updated note')
    await expect.poll(() => page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]').find((cup: BrewLog) => cup.id === 'A')?.notes, key)).toBe('Updated note')
    const updatedBytes = await page.evaluate(key => localStorage.getItem(key), key)
    await page.getByRole('button', { name: '← Журнал' }).click()
    await expect(panel).toBeVisible()
    await expect(left).toHaveValue('A'); await expect(right).toHaveValue('B')
    await expect(panel.getByText('Updated note', { exact: true })).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), key)).toBe(updatedBytes)
    await panel.getByRole('button', { name: 'Открыть вторую чашку' }).click()
    page.once('dialog', dialog => dialog.accept())
    await page.getByRole('button', { name: 'Удалить запись', exact: true }).click()
    await expect(panel).toBeVisible()
    await expect(left).toHaveValue('A'); await expect(right).toHaveValue('')
    await expect(panel.getByText(/Ранее выбранная чашка удалена или недоступна/)).toBeVisible()
    const remaining = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]').map((cup: BrewLog) => cup.id).sort(), key)
    expect(remaining).toEqual(['A', 'C'])
  })

}
