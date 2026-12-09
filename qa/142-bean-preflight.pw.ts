import { expect, test, type Page } from '@playwright/test'

const beanKey = 'brewmate.beans.v1'
const recipeKey = 'brewmate.recipes.v1'
const bean = { id: 'qa232-bean', name: 'Original bean', createdAt: 100, updatedAt: 110 }
const recipe = { id: 'qa232-recipe', title: 'Imported recipe', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 200, updatedAt: 210 }
const snapshot = (page: Page) => page.evaluate(() => Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('brewmate.')).sort().map(k => [k, localStorage.getItem(k)])))

for (const mode of ['control', 'stale', 'collision'] as const) {
  test('ordinary backup preflight: ' + mode, async ({ context, page, baseURL }, info) => {
    const origin = new URL(baseURL!).origin
    await context.addInitScript(({ origin, beanKey, bean }) => {
      if (location.origin !== origin || localStorage.getItem('__qa232_seed')) return
      localStorage.setItem('__qa232_seed', 'yes')
      localStorage.setItem(beanKey, JSON.stringify([bean]))
    }, { origin, beanKey, bean })
    await page.goto('/#/settings')
    await expect(page.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    if (mode === 'stale') {
      const sibling = await context.newPage()
      await sibling.goto('/#/beans/' + bean.id)
      await sibling.getByPlaceholder('Эфиопия Иргачефф').fill('Newer sibling edit')
      await expect.poll(async () => JSON.parse((await snapshot(sibling))[beanKey] ?? '[]')[0]?.name).toBe('Newer sibling edit')
      await sibling.close()
    }
    const before = await snapshot(page)
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: /Загрузить из файла/ }).click()])
    await chooser.setFiles({ name: 'fixture.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
      app: 'brewmate', version: 1, recipes: [recipe], beans: mode === 'collision' ? [{ ...bean, name: 'Different bean', createdAt: 200, updatedAt: 210 }] : [],
    })) })
    const outcome = page.getByText(/Импортировано: рецептов 1|❌ Импорт:/)
    await expect(outcome).toBeVisible()
    const message = await outcome.innerText()
    const after = await snapshot(page)
    await page.close()
    const reopened = await context.newPage()
    await reopened.goto('/#/settings')
    await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const persisted = await snapshot(reopened)
    const evidence = { mode, before, message, after, persisted }
    console.log('BEAN_PREFLIGHT_EVIDENCE', JSON.stringify(evidence))
    await info.attach('evidence.json', { body: JSON.stringify(evidence), contentType: 'application/json' })
    if (mode === 'control') {
      expect(message).toContain('Импортировано:')
      expect(JSON.parse(persisted[recipeKey] ?? '[]')).toContainEqual(recipe)
      expect(persisted[beanKey]).toBe(before[beanKey])
    } else {
      expect(message).toContain('Импорт:')
      expect(after).toEqual(before)
      expect(persisted[beanKey]).toBe(before[beanKey])
      expect(persisted[recipeKey]).toBe(before[recipeKey])
    }
  })
}
