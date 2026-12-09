import { expect, test } from '@playwright/test'

test('fresh recipe import preserves the complete stored bytes of untouched recipes', async ({ context, page, baseURL }) => {
  const origin = new URL(baseURL!).origin
  const k = 'brewmate.recipes.v1'
  const old = {
    id: 'opaque-original', title: 'Keep old', method: 'v60', doseG: 15, waterG: 250,
    tempC: 93, steps: [], createdAt: 2, updatedAt: 2,
    grind: { size: 'medium', setting: '5', grinder: { id: 'generic', future: { calibration: 'verbatim' } }, future: { rank: 17 } },
    futureRecipe: { proof: true },
  }
  const added = { id: 'fresh-addition', title: 'Fresh only', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 5, updatedAt: 5 }
  await context.addInitScript(({ k, old, origin }) => {
    if (location.origin !== origin || localStorage.getItem('__qa232seed')) return
    localStorage.setItem('__qa232seed', 'yes')
    localStorage.setItem(k, JSON.stringify([old]))
  }, { k, old, origin })
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), k)).toBe(JSON.stringify([old]))
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: /Загрузить из файла/ }).click()])
  await chooser.setFiles({ name: 'recipes.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({app:'brewmate',version:1,recipes:[added]})) })
  await expect(page.getByText(/Импортировано: рецептов 1/)).toBeVisible()
  const persisted = await page.evaluate(key => localStorage.getItem(key), k)
  expect(JSON.parse(persisted!)).toEqual([added, old])
  expect(persisted!.endsWith(JSON.stringify(old) + ']')).toBe(true)
  await page.reload()
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  expect(await page.evaluate(key => localStorage.getItem(key), k)).toBe(persisted)
})
