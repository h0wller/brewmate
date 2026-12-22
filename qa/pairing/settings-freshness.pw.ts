import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'

/* F1/F4 из #131: настройки читают актуальный storage, а не React-проекцию вкладки,
   и не выдают неполную копию за полную. Синтетические данные, без реального сервера. */

const RECIPES_KEY = 'brewmate.recipes.v1'
const LOGS_KEY = 'brewmate.logs.v1'
const SYNC_KEY = 'brewmate.sync.v1'
const GRINDER_KEY = 'brewmate.grinder.v1'

const cup = (id: string, title: string) => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [],
  startedAt: 1, durationS: 120, createdAt: 1, updatedAt: 1,
})
const recipe = (id: string, title: string) => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [], createdAt: 1, updatedAt: 1,
})

async function seed(page: Page, entries: Record<string, string>) {
  await page.goto('/#/settings')
  await page.evaluate(values => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
  }, entries)
  await page.reload()
}

test('manual sync aborts before writing when another tab saved a cup during the request', async ({ context, page }) => {
  await seed(page, {
    [SYNC_KEY]: JSON.stringify({ url: 'https://sync.example', anonKey: 'public-test-key', code: 'BM-TEST-0001' }),
    [RECIPES_KEY]: JSON.stringify([recipe('local-recipe', 'Локальный')]),
    [LOGS_KEY]: JSON.stringify([cup('local-old', 'Старая чашка')]),
  })

  let releaseGet!: () => void
  const getPending = new Promise<void>(resolve => { releaseGet = resolve })
  let seenGet!: () => void
  const getSeen = new Promise<void>(resolve => { seenGet = resolve })
  const methods: string[] = []

  // Синтетический ответ Supabase/PostgREST: один снимок на сервере.
  await page.route('**/rest/v1/sync*', async route => {
    const method = route.request().method()
    methods.push(method)
    if (method === 'GET') {
      seenGet()
      await getPending
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{
          data: {
            recipes: [recipe('remote-recipe', 'С сервера')],
            sessions: [], beans: [], logs: [cup('remote-cup', 'С сервера')],
            grindChecks: [], dialInProfiles: [], photoProfiles: [], deleted: {},
          },
          updated_at: '2026-01-01T00:00:01.000Z',
        }]),
      })
      return
    }
    // PATCH ... .select('id').maybeSingle() ждёт строку, иначе sync повторит чтение.
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 'BM-TEST-0001' }]) })
  })

  await page.getByRole('button', { name: 'Обновить журнал' }).click()
  await getSeen

  // Вкладка A сохраняет чашку после отправки запроса B, но до ответа сервера.
  const tabA = await context.newPage()
  await tabA.goto('/#/settings')
  await tabA.evaluate(key => {
    const logs = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[]
    localStorage.setItem(key, JSON.stringify([...logs, {
      id: 'local-new', title: 'Из вкладки A', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
      steps: [], startedAt: 1, durationS: 120, createdAt: 2, updatedAt: 2,
    }]))
  }, LOGS_KEY)
  await tabA.close()
  releaseGet()

  await expect(page.getByText(/Сервер обмен подтвердил, но на этом устройстве ничего не перезаписано/)).toBeVisible({ timeout: 20_000 })
  const logs = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]') as Array<{ id: string }>, LOGS_KEY)
  expect(logs.map(log => log.id)).toEqual(['local-old', 'local-new'])
  const recipes = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]') as Array<{ id: string }>, RECIPES_KEY)
  expect(recipes.map(item => item.id)).toEqual(['local-recipe'])
  // Серверная запись была одна (обычный push), локально не перезаписано ничего.
  expect(methods).toEqual(['GET', 'PATCH'])
})

test('a corrupt section refuses the ordinary export instead of claiming a full copy', async ({ page }) => {
  await seed(page, {
    [RECIPES_KEY]: JSON.stringify([recipe('ok', 'Читаемый')]),
    'brewmate.beans.v1': 'not json',
  })
  const downloads: string[] = []
  page.on('download', download => downloads.push(download.suggestedFilename()))
  await page.getByRole('button', { name: /Скачать копию$/ }).click()
  await expect(page.getByText(/Обычная копия не создана: не удалось прочитать зерно/)).toBeVisible()
  await page.waitForTimeout(500)
  expect(downloads).toEqual([])
})

test('a protected journal still exports its exact bytes, and the memory copy is marked incomplete', async ({ page }) => {
  const raw = JSON.stringify([{
    ...cup('opaque', 'Неизвестная версия журнала'),
    curve: [{ t: 0, g: 0 }, { t: null, g: 240, evidence: { version: 2, kind: 'future' } }],
  }])
  await seed(page, { [LOGS_KEY]: raw, [RECIPES_KEY]: JSON.stringify([recipe('r', 'Рецепт')]) })

  const [recovery] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click()])
  expect(recovery.suggestedFilename()).toMatch(/^brewmate-journal-recovery-/)
  expect(await readFile((await recovery.path())!, 'utf8')).toBe(raw)

  const [memory] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Скачать отдельную копию из памяти' }).click(),
  ])
  expect(memory.suggestedFilename()).toMatch(/^brewmate-/)
  await expect(page.getByText(/Скачана неполная копия из памяти: не удалось прочитать журнал/)).toBeVisible()
})

test('export uses the grinder profile from storage, not the settings React state', async ({ page }) => {
  await seed(page, {
    [RECIPES_KEY]: JSON.stringify([recipe('r', 'Рецепт')]),
    [GRINDER_KEY]: JSON.stringify({ grinder: { id: 'old', name: 'Старая кофемолка' } }),
  })
  // Профиль меняют в другой вкладке, пока настройки уже открыты.
  await page.evaluate(key => {
    localStorage.setItem(key, JSON.stringify({ grinder: { id: 'new', name: 'Свежая кофемолка' } }))
  }, GRINDER_KEY)
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click()])
  const backup = JSON.parse(await readFile((await file.path())!, 'utf8')) as { grinderProfile: { grinder?: { id?: string } } }
  expect(backup.grinderProfile.grinder?.id).toBe('new')
})
