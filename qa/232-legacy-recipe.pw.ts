import { expect, test, type Page } from '@playwright/test'
import { createHash } from 'node:crypto'
const key = 'brewmate.recipes.v1'
const original = { id: 'qa-old-recipe', title: 'Original recipe', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 100, updatedAt: 110, favorite: false, grind: { size: 'medium', setting: '5', grinder: { id: 'generic', future: { calibration: 'original' } }, future: { evidence: 17 } } }
const added = { id: 'qa-new-recipe', title: 'Independent imported recipe', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 200, updatedAt: 210 }
const read = (p: Page) => p.evaluate(k => localStorage.getItem(k), key)

test('fresh recipe-only import preserves released UI favorite committed during actual recipe write', async ({ page, context, baseURL }, info) => {
  const origin = new URL(baseURL!).origin
  const manifests = await (await page.request.get(origin + '/__e2e/health')).json() as Record<'legacy'|'candidate', {entry:string;sha256:string}>
  expect(manifests.legacy.sha256).not.toBe(manifests.candidate.sha256)
  const unexpected: string[] = []
  await context.route('**/*', async route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin || url.pathname.startsWith('/api/')) {
      unexpected.push(url.origin + url.pathname)
      return route.abort()
    }
    return route.continue()
  })
  await context.addInitScript(({ key, original, origin }) => {
    if (location.origin !== origin || localStorage.getItem('__qa232recipe_seed')) return
    localStorage.setItem('__qa232recipe_seed', 'yes')
    localStorage.setItem(key, JSON.stringify([original]))
  }, { key, original, origin })
  const openBuild = async (p: Page, build: 'legacy'|'candidate', route: string) => {
    const expected = manifests[build]
    const response = p.waitForResponse(r => new URL(r.url()).pathname === expected.entry && r.request().resourceType() === 'script')
    await p.goto('/?build=' + build + '#' + route)
    const actual = createHash('sha256').update(await (await response).body()).digest('hex')
    expect(actual).toBe(expected.sha256)
    console.log('QA232_LOADED', JSON.stringify({ build, actual, origin: new URL(p.url()).origin }))
  }
  const legacy = await context.newPage()
  await openBuild(legacy, 'legacy', '/')
  const card = legacy.locator('.card').filter({ hasText: original.title })
  const favorite = card.getByRole('button', { name: 'В избранное', exact: true })
  await expect(favorite).toBeVisible()
  await openBuild(page, 'candidate', '/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  expect(await read(page)).toBe(JSON.stringify([original]))
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: /Загрузить из файла/ }).click()
  const file = await chooser
  await page.evaluate(key => {
    const get = Storage.prototype.getItem
    const set = Storage.prototype.setItem
    const writes: string[] = []
    Object.defineProperty(window, '__qa232RecipeWrites', { value: writes })
    let fired = false
    Storage.prototype.setItem = function (k, v) {
      if (this === localStorage) {
        writes.push(k)
        if (!fired && k === key) {
          fired = true
          alert(JSON.stringify({ before: get.call(this, k), proposed: v }))
        }
      }
      return set.call(this, k, v)
    }
  }, key)
  let committed: string | null = null
  let proposed: string | undefined
  const during = page.waitForEvent('dialog', { timeout: 8000 }).then(async dialog => {
    try {
      const captured = JSON.parse(dialog.message())
      expect(JSON.parse(captured.before)).toEqual([original])
      expect(JSON.parse(captured.proposed)).toEqual([added, original])
      proposed = captured.proposed
      await favorite.click({timeout: 3500})
      await expect.poll(async () => JSON.parse(await read(legacy) ?? '[]')[0]?.favorite, {timeout: 3500}).toBe(true)
      committed = await read(legacy)
      const saved = JSON.parse(committed!)[0]
      expect(saved.updatedAt).toBeGreaterThan(original.updatedAt)
      expect(saved.grind).toEqual(original.grind)
      console.log('QA232_LEGACY_COMMIT', committed)
    } finally { await dialog.dismiss() }
  })
  await Promise.all([during, file.setFiles({ name: 'fresh-recipe.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, recipes: [added] })) })])
  const outcome = page.getByText(/Импортировано: рецептов 1|❌ Импорт:/)
  await expect(outcome).toBeVisible()
  const message = await outcome.innerText()
  const after = await read(page)
  const writes = await page.evaluate(() => (window as unknown as { __qa232RecipeWrites: string[] }).__qa232RecipeWrites)
  await page.close()
  await legacy.close()
  const reopened = await context.newPage()
  await openBuild(reopened, 'candidate', '/settings')
  await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const persisted = await read(reopened)
  const evidence = { manifests, committed, proposed, after, persisted, message, writes, unexpected }
  console.log('QA232_LEGACY_RECIPE_EVIDENCE', JSON.stringify(evidence))
  await info.attach('evidence.json', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' })
  expect(unexpected).toEqual([])
  expect(persisted).toBe(after)
  const rows = JSON.parse(persisted!)
  expect(rows.find((r: {id:string}) => r.id === original.id)).toEqual(JSON.parse(committed!)[0])
  if (message.includes('Импортировано:')) expect(rows).toContainEqual(added)
  else expect(persisted).toBe(committed)
})
