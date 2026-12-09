import { expect, test, type Page } from '@playwright/test'

const beansKey = 'brewmate.beans.v1'
const recipesKey = 'brewmate.recipes.v1'
const deletedKey = 'brewmate.deleted.v1'
const localBean = { id: 'qa-142-original-bean', name: 'Original bean', createdAt: 100, updatedAt: 110 }
const importedBean = { id: 'qa-142-new-bean', name: 'Imported bean', createdAt: 200, updatedAt: 210 }
const recipe = { id: 'qa-142-new-recipe', title: 'Imported recipe', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 200, updatedAt: 210 }
async function snapshot(page: Page) {
  return page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('brewmate.')).sort().map(k => [k, localStorage.getItem(k)])))
}

test('mixed backup #142: sibling Bean edit during actual recipe write survives import and reopen', async ({ context, page, baseURL }, info) => {
  const origin = new URL(baseURL!).origin
  await context.addInitScript(({ origin, beansKey, localBean }) => {
    if (location.origin !== origin || localStorage.getItem('__qa142_seed')) return
    localStorage.setItem('__qa142_seed', 'yes')
    localStorage.setItem(beansKey, JSON.stringify([localBean]))
  }, { origin, beansKey, localBean })
  await page.goto('/#/settings')
  await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const sibling = await context.newPage()
  await sibling.goto('/#/beans/' + localBean.id)
  const field = sibling.getByPlaceholder('Эфиопия Иргачефф')
  await expect(field).toHaveValue(localBean.name)
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await page.evaluate(({ beansKey, recipesKey }) => {
    const read = Storage.prototype.getItem
    const write = Storage.prototype.setItem
    const writes: string[] = []
    Object.defineProperty(window, '__qa142Writes', { value: writes })
    let fired = false
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage) {
        writes.push(key)
        if (!fired && key === recipesKey) {
          fired = true
          alert(JSON.stringify({ boundary: key, originalBeans: read.call(this, beansKey) }))
        }
      }
      return write.call(this, key, value)
    }
  }, { beansKey, recipesKey })
  let committed: Record<string, string | null> | undefined
  const newName = 'Sibling edit committed during mixed import'
  const dialogRun = page.waitForEvent('dialog', { timeout: 8000 }).then(async dialog => {
    try {
      const held = JSON.parse(dialog.message())
      expect(held.boundary).toBe(recipesKey)
      expect(JSON.parse(held.originalBeans)).toEqual([localBean])
      await field.fill(newName, { timeout: 3500 })
      await expect.poll(async () => JSON.parse((await snapshot(sibling))[beansKey] ?? '[]')[0]?.name, { timeout: 3500 }).toBe(newName)
      committed = await snapshot(sibling)
      expect(JSON.parse(committed[beansKey]!)[0].updatedAt).toBeGreaterThan(localBean.updatedAt)
      console.log('MIXED_142_SIBLING_COMMIT', JSON.stringify(committed))
    } finally { await dialog.dismiss() }
  })
  await Promise.all([dialogRun, chooser.setFiles({
    name: 'mixed-backup.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, recipes: [recipe], beans: [importedBean], deleted: {} })),
  })])
  const outcome = page.getByText(/Импортировано: рецептов 1|❌ Импорт:/)
  await expect(outcome).toBeVisible()
  const message = await outcome.innerText()
  const writes = await page.evaluate(() => (window as unknown as { __qa142Writes: string[] }).__qa142Writes)
  const after = await snapshot(page)
  await page.close()
  await sibling.close()
  const reopened = await context.newPage()
  await reopened.goto('/#/settings')
  await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
  const persisted = await snapshot(reopened)
  const evidence = { message, writes, committed, after, persisted }
  console.log('MIXED_142_EVIDENCE', JSON.stringify(evidence))
  await info.attach('evidence.json', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' })
  // This harness observes an actual committed sibling edit before importer resumes,
  // not a synthetic storage change. New protocols that serialize the sibling edit
  // must use a lock-aware acceptance harness rather than this deliberately forced order.
  const expectedBean = JSON.parse(committed![beansKey]!)[0]
  expect(persisted[beansKey]).toBe(after[beansKey])
  expect(JSON.parse(persisted[beansKey]!).find((b: { id: string }) => b.id === localBean.id)).toEqual(expectedBean)
  if (message.includes('Импортировано:')) {
    expect(JSON.parse(persisted[beansKey]!)).toContainEqual(importedBean)
    expect(JSON.parse(persisted[recipesKey]!)).toContainEqual(recipe)
  } else {
    expect(persisted[recipesKey]).toBe(committed![recipesKey])
    expect(JSON.parse(persisted[beansKey]!)).toEqual([expectedBean])
  }
  expect(persisted[deletedKey]).toBe(committed![deletedKey])
})
