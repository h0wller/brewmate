
import { chromium } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'

test('cold browser process restart offline preserves actual restored data (#40)', async ({ browser }) => {
  test.setTimeout(90000)
  const profile = await mkdtemp(join(tmpdir(), 'brewmate-cold-profile-'))
  const server = spawn(process.execPath, [resolve('node_modules/vite/bin/vite.js'), 'preview', '--host', '127.0.0.1', '--port', '4173', '--strictPort'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  server.stdout.on('data', b => process.stdout.write(b))
  server.stderr.on('data', b => process.stderr.write(b))
  const serverExit = once(server, 'exit')
  const serverReachable = async () => {
    try { return (await fetch(origin + '/?qa130-host-probe=' + Date.now(), { cache: 'no-store', signal: AbortSignal.timeout(1000) })).ok }
    catch { return false }
  }
  async function stopServer() {
    if (server.exitCode === null && server.signalCode === null) {
      server.kill('SIGTERM')
      await serverExit
    }
  }
  const processes = () => execFileSync('ps', ['-eo', 'pid,args', '-ww'], { encoding: 'utf8' })
    .split('\n').filter(line => line.includes('--user-data-dir=' + profile + ' '))
    .map(line => Number(line.trim().split(/\s+/)[0])).filter(Number.isFinite)
  let source: Awaited<ReturnType<typeof contextFor>> | undefined
  let first: BrowserContext | undefined
  let second: BrowserContext | undefined
  try {
    await expect.poll(serverReachable, { timeout: 15000 }).toBe(true)
    const html = await readFile(resolve('dist/index.html'), 'utf8')
    const module = html.match(/<script[^>]*type="module"[^>]*src="([^"]+\/index-[^"]+\.js)"/)?.[1]
    expect(module, 'actual composed production asset from dist/index.html').toBeTruthy()
    console.log('EXPECTED_BUILT_MODULE', module)
    source = await contextFor(browser, seed)
    await settings(source.page)
    const original = await raw(source.page)
    compareCollections(decoded(original), fixture)
    const file = await download(source.page, /Скачать копию$/)
    await source.context.close()
    source = undefined

    // Nothing writes fixture data into this profile except the actual import UI.
    first = await chromium.launchPersistentContext(profile, {
      headless: true, serviceWorkers: 'allow', viewport: { width: 390, height: 844 },
    })
    const online = first.pages()[0] ?? await first.newPage()
    await settings(online)
    expect(JSON.stringify(await raw(online))).not.toContain('qa130-')
    expect(await online.evaluate(marker => localStorage.getItem(marker), marker)).toBeNull()
    await upload(online, file)
    await expect(online.getByText(/Импортировано: рецептов 1/)).toBeVisible()
    const before = await raw(online)
    compareCollections(decoded(before), fixture)
    expect(Object.values(before).every(value => value !== null)).toBe(true)
    expect(JSON.parse(before[mapping.deleted]!)).toEqual(fixture.deleted)
    await online.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 15000 })
    const onlineAsset = await online.evaluate(() => Array.from(document.querySelectorAll('script[type="module"][src]'), x => x.getAttribute('src')))
    expect(onlineAsset).toContain(module)
    expect(await online.evaluate(async path => Boolean(await caches.match(new URL(path!, location.origin).href)), module)).toBe(true)
    const oldPids = processes()
    expect(oldPids.length).toBeGreaterThan(0)
    console.log('ONLINE_PROFILE_PIDS', JSON.stringify(oldPids), 'ORIGIN', new URL(online.url()).origin)
    await first.close()
    first = undefined
    await expect.poll(processes, { timeout: 10000 }).toEqual([])
    console.log('OLD_CHROMIUM_PROCESS_GONE')
    await stopServer()
    await expect.poll(serverReachable, { timeout: 5000 }).toBe(false)
    console.log('ORIGIN_SERVER_STOPPED_AND_UNREACHABLE')

    // New Chromium process, same on-disk profile and same origin. No seed,
    // no storageState import, no server and no network fallback.
    second = await chromium.launchPersistentContext(profile, {
      headless: true, serviceWorkers: 'allow', viewport: { width: 390, height: 844 }, offline: true,
    })
    const offline = second.pages()[0] ?? await second.newPage()
    await second.setOffline(true)
    const newPids = processes()
    expect(newPids.length).toBeGreaterThan(0)
    expect(newPids.every(pid => !oldPids.includes(pid))).toBe(true)
    console.log('OFFLINE_PROFILE_PIDS', JSON.stringify(newPids))
    await settings(offline)
    expect(await offline.evaluate(() => navigator.onLine)).toBe(false)
    expect(new URL(offline.url()).origin).toBe(origin)
    expect(await offline.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    const offlineAsset = await offline.evaluate(() => Array.from(document.querySelectorAll('script[type="module"][src]'), x => x.getAttribute('src')))
    expect(offlineAsset).toEqual(onlineAsset)
    expect(await offline.evaluate(marker => localStorage.getItem(marker), marker)).toBeNull()
    expect(await raw(offline)).toEqual(before)
    expect(await offline.evaluate(async () => {
      try { await fetch('/__qa130-never-cached-' + crypto.randomUUID(), { cache: 'no-store' }); return false }
      catch { return true }
    })).toBe(true)
    await offline.goto(origin + '/#/journal/' + cup.id)
    await expect(offline.getByRole('heading', { name: cup.title })).toBeVisible()
    await expect(offline.getByRole('region', { name: 'Экстракция' }).getByText('1,38%', { exact: true })).toBeVisible()
    await expect(offline.getByText('Неподдерживаемый формат измерения')).toBeVisible()
    await settings(offline)
    const exported = await download(offline, /Скачать копию$/)
    compareCollections(JSON.parse(exported.bytes.toString('utf8')), fixture)
    expect(await raw(offline)).toEqual(before)
    expect(await serverReachable()).toBe(false)
    console.log('PASS offline cold browser restart: same cached module, new process, server unavailable, ten exact raw slots including nonempty tombstone and two linked observations; actual offline export')
  } finally {
    await source?.context.close()
    await first?.close()
    await second?.close()
    await stopServer()
    await rm(profile, { recursive: true, force: true })
  }
})
