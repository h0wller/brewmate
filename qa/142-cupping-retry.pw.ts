import { expect, test, type Page } from '@playwright/test'

const sessionsKey = 'brewmate.cupping.v1'
const deletedKey = 'brewmate.deleted.v1'
const syncHost = 'https://cupping-qa.invalid'
const code = 'BM-TEST-TEST-TEST'
const makeSession = (id: string, title: string) => ({
  id, title, form: 'sca', createdAt: 100, updatedAt: 110,
  lots: [{
    id: id + '-lot', name: 'Лот 1', assessmentVersion: 2,
    quality: { aroma: null, flavor: 7, aftertaste: null, acidity: null, body: null, balance: null, overall: null },
    cups: { sweetness: Array(5).fill(null), uniformity: Array(5).fill(null), clean: Array(5).fill(null) },
    defects: [], defectsReviewed: false, notes: '',
  }],
})
const original = makeSession('qa142-cup', 'Original QA cupping')
const unrelated = makeSession('qa142-other', 'Unrelated QA cupping')
const initial = [original, unrelated]
const remoteRecipe = { id: 'qa142-remote-recipe', title: 'Remote QA recipe', method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 200, updatedAt: 210 }

async function snapshot(page: Page) {
  return page.evaluate(({ sessionsKey, deletedKey }) => ({
    sessions: JSON.parse(localStorage.getItem(sessionsKey) ?? '[]'),
    deleted: JSON.parse(localStorage.getItem(deletedKey) ?? '{}'),
    rawSessions: localStorage.getItem(sessionsKey),
    rawDeleted: localStorage.getItem(deletedKey),
  }), { sessionsKey, deletedKey })
}

for (const operation of ['edit', 'delete'] as const) {
  test('late sync ACK recovery and explicit retry: ' + operation, async ({ context, page, baseURL }, info) => {
    test.setTimeout(60_000)
    const origin = new URL(baseURL!).origin
    await context.addInitScript(({ origin, initial, sessionsKey, deletedKey, syncHost, code }) => {
      if (location.origin !== origin || localStorage.getItem('__qa142_cupping_seed')) return
      localStorage.setItem('__qa142_cupping_seed', 'yes')
      localStorage.setItem(sessionsKey, JSON.stringify(initial))
      localStorage.setItem(deletedKey, '{}')
      localStorage.setItem('brewmate.sync.v1', JSON.stringify({ url: syncHost, anonKey: 'synthetic-qa-only-key', code }))
    }, { origin, initial, sessionsKey, deletedKey, syncHost, code })

    const requests: string[] = []
    const blocked: string[] = []
    const writes: unknown[] = []
    let releaseAck: (() => void) | undefined
    await context.route('**/*', async route => {
      const url = new URL(route.request().url())
      if (url.origin === origin) return route.continue()
      if (url.origin !== syncHost || url.pathname !== '/rest/v1/sync') {
        blocked.push(url.origin + url.pathname)
        return route.abort()
      }
      const method = route.request().method()
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET,PATCH,OPTIONS',
        'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
      }
      if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
      requests.push(method)
      if (method === 'GET') return route.fulfill({
        json: [{ data: { sessions: initial, deleted: {}, recipes: [remoteRecipe] }, updated_at: '2026-01-01T00:00:00.000Z' }], headers,
      })
      if (method === 'PATCH') {
        const gate = new Promise<void>(resolve => { releaseAck = resolve })
        writes.push(route.request().postDataJSON().data)
        if (writes.length === 1) await gate
        return route.fulfill({ json: [{ id: code }], headers })
      }
      return route.abort()
    })

    await page.goto('/#/settings')
    const sync = page.getByRole('button', { name: /Синхронизировать/ })
    await expect(sync).toBeEnabled()
    const sibling = await context.newPage()
    await sibling.goto('/')
    await sibling.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: /Каппинг/ }).click()
    await expect(sibling.getByText(original.title, { exact: true })).toBeVisible()
    const before = await snapshot(sibling)
    expect(before.sessions).toEqual(initial)
    expect(before.deleted).toEqual({})
    let committed = before
    try {
      await sync.click()
      await expect.poll(() => writes.length).toBe(1)
      expect(requests).toEqual(['GET', 'PATCH'])
      expect(writes[0]).toMatchObject({ sessions: initial, deleted: {} })

      if (operation === 'edit') {
        await sibling.getByText(original.title, { exact: true }).click()
        await sibling.getByRole('button', { name: 'Вкус: больше', exact: true }).click()
        await expect.poll(async () => (await snapshot(sibling)).sessions.find((s: { id: string }) => s.id === original.id)?.lots[0].quality.flavor).toBe(7.25)
        committed = await snapshot(sibling)
        expect(committed.sessions.find((s: { id: string }) => s.id === original.id).updatedAt).toBeGreaterThan(original.updatedAt)
      } else if (operation === 'delete') {
        await sibling.getByRole('button', { name: 'Удалить: ' + original.title, exact: true }).click()
        await expect.poll(async () => (await snapshot(sibling)).sessions.map((s: { id: string }) => s.id)).toEqual([unrelated.id])
        await expect.poll(async () => (await snapshot(sibling)).deleted[original.id] ?? 0).toBeGreaterThan(original.updatedAt)
        committed = await snapshot(sibling)
      }
      expect(committed.sessions.find((s: { id: string }) => s.id === unrelated.id)).toEqual(unrelated)
    } finally { releaseAck?.() }

    const outcome = page.getByText(/Готово: данные синхронизированы|Серверная синхронизация завершена, но/)
    await expect(outcome).toBeVisible()
    await expect(sync).toBeEnabled()
    const message = await outcome.innerText()
    const after = await snapshot(page)
    expect(message).toMatch(/Серверная синхронизация завершена, но локальное применение остановлено/)
    expect(after.rawSessions).toBe(committed.rawSessions)
    expect(after.rawDeleted).toBe(committed.rawDeleted)
    const readRecipes = (p: Page) => p.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    expect(await readRecipes(page)).toEqual([])
    await sync.click()
    await expect(page.getByText(/^❌ Каппинги изменились или не читаются/)).toBeVisible()
    await expect(sync).toBeEnabled()
    expect(requests).toEqual(['GET', 'PATCH'])
    expect(await snapshot(page)).toEqual(after)
    expect(await readRecipes(page)).toEqual([])
    await page.close()
    await sibling.close()
    const reopened = await context.newPage()
    await reopened.goto('/#/settings')
    await expect(reopened.getByRole('heading', { name: 'Настройки' })).toBeVisible()
    const persisted = await snapshot(reopened)
    expect(persisted).toEqual(committed)
    await reopened.getByRole('button', { name: /Синхронизировать/ }).click()
    await expect(reopened.getByText(/Готово: данные синхронизированы/)).toBeVisible()
    const retried = await snapshot(reopened)
    const recipes = await readRecipes(reopened)
    const evidence = { operation, requests, blocked, writes, before, committed, message, after, persisted, retried, recipes }
    console.log('CUPPING_142_RETRY_EVIDENCE', JSON.stringify(evidence))
    await info.attach('evidence.json', { body: JSON.stringify(evidence, null, 2), contentType: 'application/json' })
    expect(requests).toEqual(['GET', 'PATCH', 'GET', 'PATCH'])
    expect(blocked).toEqual([])
    expect(writes[1]).toMatchObject({ sessions: committed.sessions, deleted: committed.deleted, recipes: [remoteRecipe] })
    expect(retried.sessions).toEqual(committed.sessions)
    expect(retried.deleted).toEqual(committed.deleted)
    expect(recipes).toEqual([remoteRecipe])
    expect(persisted.sessions.find((s: { id: string }) => s.id === unrelated.id)).toEqual(unrelated)
    expect(persisted.deleted).toEqual(committed.deleted)
    expect(persisted.sessions).toEqual(after.sessions)
    expect(persisted.sessions).toEqual(committed.sessions)
  })
}
