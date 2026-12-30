import { readFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { saveRoomReport } from '../src/cupping/roomReportArchive'
import type { LobbyView } from '../src/cupping/roomViewTypes'

test.use({ viewport: { width: 320, height: 568 }, serviceWorkers: 'allow', acceptDownloads: true })

// This test starts from synthetic, authorized revealed results; the existing
// room journey tests cover joining, ballot submission and server reveal.
// Use the real archive writer to produce canonical local report/name witnesses.
test('completed group reports reopen on a new offline PWA document, preserving names only locally', async ({ context, page, baseURL }, info) => {
  const roster = [{ number: 1, name: 'Ведущий тест', submitted: true }, { number: 2, name: 'Гость тест', submitted: true }]
  const common = { phase: 'running', target: 2, joined: 2, clock: null, revealed: true, revealedRoster: roster } as const
  const views: LobbyView[] = [
    { ...common, method: 'sca-103-2024', lots: ['Кения'], descriptiveResults: [
      { name: 'Кения', count: 2, intensity: [{ section: 'Сладость', mean: 7, count: 2 }], tags: [] },
    ] },
    { ...common, method: 'sca-104-2024', lots: ['Руанда'], results: [
      { name: 'Руанда', mean: 80.75, count: 2, spread: 15.75 },
    ] },
  ]
  const rows = new Map<string, string>()
  const storage = { getItem: (key:string) => rows.get(key) ?? null, setItem: (key:string, value:string) => { rows.set(key, value) } }
  const expected = views.map((view, index) => {
    const report = saveRoomReport(String(index + 1).repeat(32), view, storage, 1798675200000 + index)
    expect(report).not.toBeNull()
    expect(report!.report).not.toMatch(/Ведущий тест|Гость тест/)
    return report!
  })
  const raw = Object.fromEntries(rows)
  expect(Object.keys(raw)).toHaveLength(4)
  await page.goto('/')
  await expect(page.getByRole('navigation', { name: 'Основная навигация' })).toBeVisible()
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { timeout: 15_000 }).toBe(true)
  await page.evaluate((entries) => {
    for (const [key, value] of Object.entries(entries)) {
      if (localStorage.getItem(key) !== null) throw new Error('test report already present')
      localStorage.setItem(key, value)
    }
  }, raw)
  const readArchive = () => Object.fromEntries(Object.keys(localStorage)
    .filter(key => key.startsWith('brewmate.room-report.v1.') || key.startsWith('brewmate.room-names.local.v1.'))
    .map(key => [key, localStorage.getItem(key)]))
  expect(await page.evaluate(readArchive)).toEqual(raw)
  // The warm document never visits the cupping route. Close it before going
  // offline, then launch at the manifest start URL in the same profile.
  await page.close()
  expect(context.pages()).toHaveLength(0)
  await context.setOffline(true)
  const roomRequests: {method:string;path:string|null}[] = []
  const roomResponses: number[] = []
  const isRoom = (url:string) => new URL(url).pathname === '/api/cupping-room'
  context.on('request', request => {
    if (isRoom(request.url())) roomRequests.push({method:request.method(),path:new URL(request.url()).searchParams.get('path')})
  })
  context.on('response', response => {
    if (isRoom(response.url())) roomResponses.push(response.status())
  })
  const reopened = await context.newPage()
  const response = await reopened.goto(baseURL!)
  expect(response?.ok()).toBe(true)
  expect(await reopened.evaluate(() => navigator.onLine)).toBe(false)
  expect(await reopened.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
  // Chromium exposes response.fromServiceWorker(), while the offline context
  // and a controller are the cross-engine evidence for the fresh document.
  if (info.project.name === 'chromium') expect(response?.fromServiceWorker()).toBe(true)
  await reopened.getByRole('navigation', { name: 'Основная навигация' }).getByRole('button', { name: 'Лаборатория' }).click()
  await reopened.getByRole('button', { name: 'Каппинг', exact: true }).click()
  const history = reopened.getByRole('region', { name: 'История групповых каппингов' })
  await expect(history).toBeVisible()
  for (const report of expected) {
    const title = report.method === 'sca-103-2024' ? 'CVA-103 · Кения' : 'CVA-104 · Руанда'
    const details = history.locator('details').filter({ hasText: title })
    await expect(details).toHaveCount(1)
    await details.locator('summary').click()
    await expect(details.getByText('В итогах 2 из 2 карточек.', { exact: false })).toBeVisible()
    const names = details.getByRole('list', { name: 'Имена участников' })
    for (const name of roster) await expect(names.getByText(name.name, { exact: true })).toBeVisible()
    await expect(details.getByText('Имена участников (только на этом устройстве, без экспорта).')).toBeVisible()
    await reopened.screenshot({ path: info.outputPath(report.method + '-offline-history.png'), fullPage:true })
    const [download] = await Promise.all([reopened.waitForEvent('download'), details.getByRole('button', { name: 'Скачать итоги' }).click()])
    const bytes = await readFile(await download.path())
    expect(bytes.equals(Buffer.from(report.report, 'utf8'))).toBe(true)
    expect(bytes.toString('utf8')).not.toMatch(/Ведущий тест|Гость тест/)
    await details.locator('summary').click()
  }
  expect(await reopened.evaluate(readArchive)).toEqual(raw)
  // The shared-room creation surface may try a harmless GET /status probe.
  // Local archived reports must not fetch room/ballot data or need a response.
  expect(roomRequests.every(request => request.method === 'GET' && request.path === '/status')).toBe(true)
  expect(roomResponses).toEqual([])
  console.log(JSON.stringify({ kind: 'cold-offline-room-history', engine: info.project.name,
    startedOffline: true, warmPageClosed: true, controller: true, fromServiceWorker: response?.fromServiceWorker(),
    preservedArchiveKeys: Object.keys(raw).length, reports: expected.map(report => report.method), roomStatusAttempts: roomRequests.length, roomResponses }))
})
