import { expect, test } from '@playwright/test'
import type { Page, Route } from '@playwright/test'
import { existsSync, statSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/* Mixed-version QA #146 на current main: контрактные сценарии без изменения production.
   Мок сервера повторяет контракт e2e/data-freshness.pw.ts (Supabase REST /rest/v1/sync*).
   Same-origin сценарий использует существующий pwa-server main для текущей сборки;
   старая сборка отдаётся тем же origin через Playwright routing (BREWMATE_OLD_DIST). */

const logsKey = 'brewmate.logs.v1'
const deletedKey = 'brewmate.deleted.v1'
const syncKey = 'brewmate.sync.v1'
const T1 = '2026-01-01T00:00:00.000Z'

const baseLog = {
  method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [] as unknown[],
  startedAt: 100, durationS: 120, createdAt: 100, updatedAt: 100,
}

type Remote = { data: Record<string, unknown>; updated_at: string }

function mockSync(page: Page, remote: Remote, writes: Record<string, unknown>[]) {
  return page.route('**/rest/v1/sync*', async route => {
    const method = route.request().method()
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET,PATCH,OPTIONS',
      'access-control-allow-headers': route.request().headers()['access-control-request-headers'] ?? '*',
    }
    if (method === 'OPTIONS') return route.fulfill({ status: 204, headers })
    if (method === 'GET') return route.fulfill({ json: [{ data: remote.data, updated_at: remote.updated_at }], headers })
    if (method === 'PATCH') {
      const body = route.request().postDataJSON() as { data: Record<string, unknown>; updated_at: string }
      writes.push(body)
      remote.data = body.data
      remote.updated_at = body.updated_at
      return route.fulfill({ json: [{ id: 'BM-TEST-TEST-TEST' }], headers })
    }
    return route.abort()
  })
}

async function seedSync(page: Page, logs: unknown[], deleted: Record<string, number> = {}) {
  await page.addInitScript(({ logsKey, deletedKey, syncKey, logs, deleted }) => {
    if (localStorage.getItem('mv-seeded')) return
    localStorage.setItem(syncKey, JSON.stringify({ url: location.origin, anonKey: 'synthetic-key', code: 'BM-TEST-TEST-TEST' }))
    localStorage.setItem(logsKey, JSON.stringify(logs))
    localStorage.setItem(deletedKey, JSON.stringify(deleted))
    localStorage.setItem('mv-seeded', '1')
  }, { logsKey, deletedKey, syncKey, logs, deleted })
}

const stored = (page: Page, key: string) => page.evaluate(k => localStorage.getItem(k), key)
const storedJson = async (page: Page, key: string) => JSON.parse((await stored(page, key)) ?? 'null')

async function syncNow(page: Page) {
  await page.goto('/#/settings')
  await page.getByRole('button', { name: 'Обновить журнал' }).click()
}

test.use({ serviceWorkers: 'block' })

test('older-client logs and unknown fields survive a current-client sync publish; deletion markers are not resurrected', async ({ page }) => {
  const oldLog = { ...baseLog, id: 'mv-old', title: 'Old client cup' }
  const futureLog = { ...baseLog, id: 'mv-future', title: 'Future cup', futureEvidence: { schema: 'future-v1', opaque: true } }
  const remoteGone = { ...baseLog, id: 'mv-remote-gone', title: 'Deleted remotely' }
  await seedSync(page, [oldLog, futureLog])
  const remote: Remote = {
    data: { logs: [remoteGone], recipes: [], deleted: { 'mv-remote-gone': 200 }, unknownFuture: { retain: true } },
    updated_at: T1,
  }
  const writes: Record<string, unknown>[] = []
  await mockSync(page, remote, writes)

  await syncNow(page)
  await expect(page.getByText(/^✅ Готово: данные синхронизированы/)).toBeVisible()
  expect(writes).toHaveLength(1)
  const published = writes[0].data as { logs: Record<string, unknown>[]; unknownFuture?: unknown }
  // Неизвестная верхнеуровневая секция удалённого клиента не затирается публикацией.
  expect(published.unknownFuture).toEqual({ retain: true })
  // Лог, записанный старой версией, публикуется со всеми своими полями.
  const publishedOld = published.logs.find(l => l.id === 'mv-old')
  expect(publishedOld).toMatchObject({ title: 'Old client cup', doseG: 15, startedAt: 100 })
  // Неизвестное поле, записанное более новой версией, сохраняется при публикации.
  const publishedFuture = published.logs.find(l => l.id === 'mv-future')
  expect(publishedFuture?.futureEvidence).toEqual({ schema: 'future-v1', opaque: true })
  // Победившая метка удаления не воскрешает запись локально.
  const logsAfter = await storedJson(page, logsKey) as Record<string, unknown>[]
  expect(logsAfter.map(l => l.id).sort()).toEqual(['mv-future', 'mv-old'])
  expect((await storedJson(page, deletedKey))['mv-remote-gone']).toBe(200)
})

test('opaque future provenance conflict refuses the sync and leaves original local bytes intact', async ({ page }) => {
  const localDup = { ...baseLog, id: 'mv-dup', title: 'Local legacy copy', notes: 'local legacy edit' }
  await seedSync(page, [localDup])
  await page.goto('/#/settings')
  const before = await stored(page, logsKey)
  const remote: Remote = {
    data: {
      logs: [{ ...baseLog, id: 'mv-dup', title: 'Remote future copy', updatedAt: 200,
        provenance: { version: 2, verification: { signature: 'opaque' } } }],
      recipes: [], deleted: {},
    },
    updated_at: T1,
  }
  const writes: Record<string, unknown>[] = []
  await mockSync(page, remote, writes)

  await syncNow(page)
  // Отказ виден пользователю; ничего не опубликовано; исходные байты не изменились.
  await expect(page.getByText(/❌ Слияние остановлено/)).toBeVisible()
  expect(writes).toHaveLength(0)
  expect(await stored(page, logsKey)).toBe(before)
})

test('old client imports a new-client backup: explicit final outcome, old journal bytes and deletion markers checked', async ({ browser, page }, testInfo) => {
  test.skip(!process.env.BREWMATE_OLD_CHECKOUT, 'requires BREWMATE_OLD_CHECKOUT=<checkout>')
  const oldBase = new URL(testInfo.project.use.baseURL as string)
  oldBase.port = '4174'
  const futureLog = { ...baseLog, id: 'mv-future-backup', title: 'Future cup', futureEvidence: { schema: 'future-v1', opaque: true } }
  const oldOwnLog = { ...baseLog, id: 'mv-old-own', title: 'Old own cup' }
  await page.addInitScript(({ logsKey, futureLog }) => {
    if (localStorage.getItem('mv-seeded')) return
    localStorage.setItem(logsKey, JSON.stringify([futureLog]))
    localStorage.setItem('mv-seeded', '1')
  }, { logsKey, futureLog })
  await page.goto('/#/settings')
  const consent = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await consent.isVisible()) await consent.click()
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /Скачать копию/ }).click(),
  ])
  const path = testInfo.outputPath('mixed-version-backup.json')
  await file.saveAs(path)
  const bytes = await readFile(path)

  const legacy = await browser.newContext({ baseURL: oldBase.origin })
  try {
    const older = await legacy.newPage()
    // Старый клиент имеет собственный журнал и метку удаления до импорта.
    await older.addInitScript(({ logsKey, deletedKey, oldOwnLog }) => {
      if (localStorage.getItem('mv-old-seeded')) return
      localStorage.setItem(logsKey, JSON.stringify([oldOwnLog]))
      localStorage.setItem(deletedKey, JSON.stringify({ 'mv-old-gone': 300 }))
      localStorage.setItem('mv-old-seeded', '1')
    }, { logsKey, deletedKey, oldOwnLog })
    await older.goto('/#/settings')
    const oldConsent = older.getByRole('button', { name: 'Понятно', exact: true })
    if (await oldConsent.isVisible()) await oldConsent.click()
    const logsBefore = await older.evaluate(k => localStorage.getItem(k), logsKey)
    const deletedBefore = await older.evaluate(k => localStorage.getItem(k), deletedKey)
    const [chooser] = await Promise.all([
      older.waitForEvent('filechooser'),
      older.getByRole('button', { name: /Загрузить из файла/ }).click(),
    ])
    await chooser.setFiles({ name: 'backup.json', mimeType: 'application/json', buffer: bytes })
    // Ждём явного финального исхода импорта, а не промежуточного состояния.
    const finalMessage = older.getByText(/✅ Импортировано|❌ Импорт|❌ в файле/).first()
    await finalMessage.waitFor({ timeout: 15_000 })
    const refused = (await finalMessage.textContent())?.includes('❌') ?? false
    const logsAfter = await older.evaluate(k => localStorage.getItem(k), logsKey)
    const deletedAfter = await older.evaluate(k => localStorage.getItem(k), deletedKey)
    console.log('old-client import outcome:', refused ? 'refused' : 'imported', await finalMessage.textContent())
    // Метка удаления старого клиента не теряется при импорте ни в одном из исходов.
    expect(deletedAfter).toBe(deletedBefore)
    expect(JSON.parse(deletedAfter ?? '{}')['mv-old-gone']).toBe(300)
    if (refused) {
      // Явный отказ старого клиента: байты его журнала не тронуты.
      expect(logsAfter).toBe(logsBefore)
    } else {
      // Импорт слился: чужой журнал сохранён, неизвестное поле не потеряно молча.
      const logs = JSON.parse(logsAfter ?? '[]') as Record<string, unknown>[]
      expect(logs.map(l => l.id)).toContain('mv-old-own')
      const imported = logs.find(l => l.id === 'mv-future-backup')
      expect(imported).toBeTruthy()
      expect(imported?.futureEvidence).toEqual({ schema: 'future-v1', opaque: true })
    }
  } finally {
    await legacy.close()
  }
})

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
}

test('same-origin v1→v2→v1: old build opens data written by the current build, writes do not drop it', async ({ page, context }, testInfo) => {
  const oldDist = process.env.BREWMATE_OLD_DIST
  test.skip(!oldDist || !existsSync(join(oldDist, 'index.html')), 'requires BREWMATE_OLD_DIST=<old dist>')
  const ORIGIN = new URL(testInfo.project.use.baseURL as string).origin
  // Неизвестное поле — на той же чашке, заметки которой редактируют обе версии.
  const sharedLog = { ...baseLog, id: 'mv-shared', title: 'Shared cup', futureEvidence: { schema: 'future-v1', opaque: true } }
  await page.addInitScript(({ logsKey, deletedKey, sharedLog }) => {
    if (localStorage.getItem('mv-seeded')) return
    localStorage.setItem(logsKey, JSON.stringify([sharedLog]))
    localStorage.setItem(deletedKey, JSON.stringify({ 'mv-gone': 200 }))
    localStorage.setItem('mv-seeded', '1')
  }, { logsKey, deletedKey, sharedLog })

  // Старая сборка отдаётся тем же origin через routing; текущая — существующим pwa-server.
  const serveOld = async (route: Route) => {
    const url = new URL(route.request().url())
    if (url.origin !== ORIGIN) return route.continue()
    const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '')
    const file = join(oldDist!, rel)
    if (!existsSync(file) || !statSync(file).isFile()) return route.continue()
    if (rel === 'index.html') {
      const html = await readFile(file, 'utf8')
      return route.fulfill({ contentType: CONTENT_TYPES['.html'], body: html.replace('</head>', '<script>globalThis.__MV_BUILD__="old"</script></head>') })
    }
    const ext = rel.slice(rel.lastIndexOf('.'))
    return route.fulfill({ path: file, contentType: CONTENT_TYPES[ext] ?? 'application/octet-stream' })
  }
  // Фактически загруженная сборка: 'old' — маркер, внедрённый в старый index.html;
  // 'current' — маркер отсутствует, что дополнительно подтверждается #log-notes.
  const loadedBuild = () => page.evaluate(() => (globalThis as { __MV_BUILD__?: string }).__MV_BUILD__ ?? 'current')
  const sharedOf = async () => (await storedJson(page, logsKey)).find((l: Record<string, unknown>) => l.id === 'mv-shared') as Record<string, unknown>
  const notesOf = async () => (await sharedOf()).notes

  // v1: старая сборка, тот же origin. В старом UI нет #log-notes (только textarea).
  await context.route('**/*', serveOld)
  await page.goto('/#/journal/mv-shared')
  await expect.poll(loadedBuild).toBe('old')
  await expect(page.locator('#log-notes')).toHaveCount(0)
  const oldNotes = page.locator('textarea').first()
  await expect(oldNotes).toBeVisible()
  await oldNotes.fill('note by old build v1')
  await expect.poll(notesOf).toBe('note by old build v1')

  // v2: текущая сборка от pwa-server; данные, записанные старой версией, доступны.
  await context.unroute('**/*', serveOld)
  await page.reload()
  await expect.poll(loadedBuild).toBe('current')
  const currentNotes = page.locator('#log-notes')
  await expect(currentNotes).toBeVisible()
  await expect(currentNotes).toHaveValue('note by old build v1')
  // Текущая версия записывает свои данные через свой UI, неизвестное поле не теряется.
  await currentNotes.fill('note by current build v2')
  await expect.poll(notesOf).toBe('note by current build v2')
  expect((await sharedOf()).futureEvidence).toEqual({ schema: 'future-v1', opaque: true })

  // v1 снова: старая сборка открывает данные, записанные текущей версией.
  await context.route('**/*', serveOld)
  await page.reload()
  await expect.poll(loadedBuild).toBe('old')
  await expect(page.locator('#log-notes')).toHaveCount(0)
  const oldNotesAgain = page.locator('textarea').first()
  await expect(oldNotesAgain).toHaveValue('note by current build v2')
  // Старая версия записывает своё: неизвестное поле той же чашки и метки удаления не теряются.
  await oldNotesAgain.fill('note by old build v1-again')
  await expect.poll(notesOf).toBe('note by old build v1-again')
  const sharedAfter = await sharedOf()
  expect(sharedAfter.notes).toBe('note by old build v1-again')
  expect(sharedAfter.futureEvidence).toEqual({ schema: 'future-v1', opaque: true })
  expect((await storedJson(page, deletedKey))['mv-gone']).toBe(200)
})
