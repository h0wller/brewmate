import { readFile } from 'node:fs/promises'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
const KEY = 'brewmate.grinder.v1'
const A = { grinder: { id: 'qa-a', label: 'Synthetic A' }, calibration: { fine: '10' } }
const B = { grinder: { id: 'qa-b', label: 'Synthetic B' }, calibration: { fine: '99' } }
const EMPTY = { calibration: {} }
const raw = (page: Page) => page.evaluate(key => localStorage.getItem(key), KEY)
const profile = async (page: Page) => JSON.parse((await raw(page)) ?? 'null')
const field = (page: Page, label: string) => page.locator('.attrRow').filter({ has: page.getByText(label, { exact: true }) }).getByRole('textbox')
const save = (page: Page) => page.getByRole('button', { name: 'Сохранить профиль кофемолки', exact: true })
const open = async (page: Page, route = 'grinder') => {
  await page.goto('/#/' + route)
  await expect(page.getByRole('heading', { name: route === 'grinder' ? /Моя кофемолка/ : /Настройки/ })).toBeVisible()
}
async function seed(context: BrowserContext, baseURL: string, initialRaw: string) {
  const origin = new URL(baseURL).origin
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.origin === origin && !url.pathname.startsWith('/api/') ? route.continue() : route.abort()
  })
  await context.addInitScript(({ origin, key, initialRaw }) => {
    if (location.origin !== origin || localStorage.getItem('__qa131ProfileSeed')) return
    localStorage.setItem('__qa131ProfileSeed', '1')
    localStorage.setItem(key, initialRaw)
  }, { origin, key: KEY, initialRaw })
}
async function commitIfExplicit(page: Page) {
  if (await save(page).count()) await save(page).click()
}
async function importProfile(page: Page, incoming: object) {
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await chooser.setFiles({ name: 'synthetic-profile.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, grinderProfile: incoming })) })
}
test('D4 baseline: independent changes in two tabs survive reopen', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(A))
  await open(page)
  const sibling = await context.newPage()
  await open(sibling)
  await expect(field(sibling, 'мелкий')).toHaveValue('10')
  await sibling.evaluate(key => {
    const received = new Promise<void>(resolve => {
      const listener = (event: StorageEvent) => {
        if (event.key !== key || JSON.parse(event.newValue ?? '{}')?.calibration?.fine !== '12') return
        window.removeEventListener('storage', listener)
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      }
      window.addEventListener('storage', listener)
    })
    Object.assign(window, { __qaProfileChanged: received })
  }, KEY)
  await field(page, 'мелкий').fill('12')
  await commitIfExplicit(page)
  await expect.poll(async () => (await profile(page)).calibration.fine).toBe('12')
  await sibling.evaluate(() => (window as unknown as { __qaProfileChanged: Promise<void> }).__qaProfileChanged)
  await field(sibling, 'крупный').fill('30')
  await commitIfExplicit(sibling)
  await expect.poll(async () => (await profile(page)).calibration.coarse).toBe('30')
  console.log('D4 independent persisted', await raw(page))
  expect((await profile(page)).calibration.fine).toBe('12')
  await sibling.reload()
  await expect(field(sibling, 'мелкий')).toHaveValue('12')
  await expect(field(sibling, 'крупный')).toHaveValue('30')
})
test('D4 baseline: mount is read-only for a valid formatted legacy profile', async ({ context, page, baseURL }) => {
  const original = JSON.stringify(A, null, 2)
  await seed(context, baseURL!, original)
  await open(page)
  await expect(field(page, 'мелкий')).toHaveValue('10')
  await page.reload()
  await expect(field(page, 'мелкий')).toHaveValue('10')
  console.log('D4 mount persisted', await raw(page))
  expect(await raw(page)).toBe(original)
})
test('D4 baseline main: delayed file read cannot replace a newly configured profile', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(EMPTY))
  await open(page, 'settings')
  const sibling = await context.newPage()
  await open(sibling)
  // A real file chooser and actual File.text() with a deterministic scheduling barrier.
  await page.evaluate(() => {
    const original = File.prototype.text
    const qa = { waiting: false, release: () => {} }
    Object.assign(window, { __qaReadBarrier: qa })
    File.prototype.text = async function() {
      if (this.name === 'synthetic-profile.json') {
        await new Promise<void>(resolve => { qa.release = resolve; qa.waiting = true })
      }
      return original.call(this)
    }
  })
  let released = false
  const release = () => page.evaluate(() => (window as unknown as { __qaReadBarrier: { release: () => void } }).__qaReadBarrier.release())
  try {
    await importProfile(page, B)
    await expect.poll(() => page.evaluate(() => (window as unknown as { __qaReadBarrier: { waiting: boolean } }).__qaReadBarrier.waiting)).toBe(true)
    await sibling.getByPlaceholder('Название, например Kingrinder K6').fill('Synthetic configured')
    await sibling.getByRole('button', { name: 'Добавить', exact: true }).click()
    await commitIfExplicit(sibling)
    await expect.poll(async () => await profile(sibling)).toEqual({ grinder: { id: 'custom', label: 'Synthetic configured' }, calibration: {} })
    const committed = await raw(sibling)
    await release(); released = true
    await expect(page.getByText(/Импортировано:|Импорт:|Импорт не применён/)).toBeVisible()
    console.log('D4 current-main delayed file restore persisted', await raw(sibling))
    expect(await raw(sibling)).toBe(committed)
  } finally { if (!released) await release() }
})
test('D4 positive control: normal restore on an unconfigured device still works', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(EMPTY))
  await open(page, 'settings')
  await importProfile(page, B)
  await expect(page.getByText(/Импортировано:/)).toBeVisible()
  expect(await profile(page)).toEqual(B)
  await open(page)
  await expect(field(page, 'мелкий')).toHaveValue('99')
  await page.reload()
  await expect(field(page, 'мелкий')).toHaveValue('99')
})

test('D4 proposal: stale draft cannot overwrite newly chosen model', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(A))
  await open(page)
  const sibling = await context.newPage()
  await open(sibling)
  await field(page, 'мелкий').fill('12')
  expect(await profile(page)).toEqual(A)
  await sibling.getByPlaceholder('Название, например Kingrinder K6').fill('Synthetic new model')
  sibling.once('dialog', dialog => dialog.accept())
  await sibling.getByRole('button', { name: 'Добавить', exact: true }).click()
  await save(sibling).click()
  await expect.poll(async () => await profile(sibling)).toEqual({ grinder: { id: 'custom', label: 'Synthetic new model' }, calibration: {} })
  const committed = await raw(sibling)
  await save(page).click()
  await expect(page.getByText('Профиль кофемолки изменён в другой вкладке. Ваши правки не сохранены.', { exact: true })).toBeVisible()
  expect(await raw(page)).toBe(committed)
  await expect(field(page, 'мелкий')).toHaveValue('12')
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать черновик кофемолки' }).click()])
  const draft = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(draft).toMatchObject({ kind: 'brewmate-grinder-draft', draft: { calibration: { fine: '12' } } })
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: 'Отбросить черновик кофемолки' }).click()
  await expect(field(page, 'мелкий')).toHaveValue('')
  expect(await raw(page)).toBe(committed)
})

test('D5 proposal: failed profile write retains draft, retry commits once', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(A))
  await open(page)
  await page.evaluate(key => {
    const original = Storage.prototype.setItem
    const qa = { fail: true, attempts: 0 }
    Object.assign(window, { __qaProfileWrite: qa })
    Storage.prototype.setItem = function(k, value) {
      if (k === key) { qa.attempts++; if (qa.fail) throw new Error('Synthetic quota refusal') }
      return original.call(this, k, value)
    }
  }, KEY)
  await field(page, 'мелкий').fill('12')
  await field(page, 'крупный').fill('30')
  const attempts = () => page.evaluate(() => (window as unknown as { __qaProfileWrite: { attempts: number } }).__qaProfileWrite.attempts)
  expect(await attempts()).toBe(0)
  await save(page).click()
  await expect(page.getByText('Не удалось сохранить профиль кофемолки.', { exact: true })).toBeVisible()
  expect(await attempts()).toBe(1)
  expect(await profile(page)).toEqual(A)
  await expect(field(page, 'мелкий')).toHaveValue('12')
  await expect(field(page, 'крупный')).toHaveValue('30')
  await page.evaluate(() => { (window as unknown as { __qaProfileWrite: { fail: boolean } }).__qaProfileWrite.fail = false })
  await save(page).click()
  await expect.poll(async () => await profile(page)).toEqual({ ...A, calibration: { fine: '12', coarse: '30' } })
  await expect(save(page)).toHaveCount(0)
  expect(await attempts()).toBe(2)
  await page.reload()
  await expect(field(page, 'мелкий')).toHaveValue('12')
  await expect(field(page, 'крупный')).toHaveValue('30')
})

test('D4 proposal: ordinary backup excludes unsaved grinder draft', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(A))
  await open(page)
  await field(page, 'мелкий').fill('12')
  await expect(save(page)).toBeEnabled()
  await page.evaluate(() => { location.hash = '#/settings' })
  await expect(page.getByRole('heading', { name: /Настройки/ })).toBeVisible()
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Скачать копию$/ }).click()])
  const backup = JSON.parse(await readFile((await download.path())!, 'utf8'))
  expect(backup).toMatchObject({ app: 'brewmate', version: 1, grinderProfile: A })
  expect(await profile(page)).toEqual(A)
  await page.evaluate(() => { location.hash = '#/grinder' })
  await expect(field(page, 'мелкий')).toHaveValue('12')
  await expect(save(page)).toBeEnabled()
})

test('D4 proposal: malformed profile mount preserves exact bytes and raw recovery', async ({ context, page, baseURL }) => {
  const original = ' { "calibration": {"fine":"10"}, "futureEvidence": [1,2] } '
  await seed(context, baseURL!, original)
  await open(page)
  await expect(field(page, 'мелкий')).toBeDisabled()
  expect(await raw(page)).toBe(original)
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Скачать исходный профиль кофемолки' }).click()])
  expect(await readFile((await download.path())!, 'utf8')).toBe(original)
  expect(await raw(page)).toBe(original)
})

test('D4 port: added lock wait refuses before writing changed non-profile collection', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(EMPTY))
  await open(page, 'settings')
  const holder = await context.newPage()
  await open(holder, 'settings')
  const lock = 'brewmate:journal-mutation:v1'
  const beanKey = 'brewmate.beans.v1'
  await holder.evaluate(lock => new Promise<void>(ready => {
    void navigator.locks.request(lock, async () => {
      await new Promise<void>(resolve => {
        Object.assign(window, { __qaReleaseImport: resolve })
        ready()
      })
    })
  }), lock)
  const release = () => holder.evaluate(() => (window as unknown as { __qaReleaseImport: () => void }).__qaReleaseImport())
  let released = false
  try {
    await importProfile(page, B)
    await expect.poll(() => holder.evaluate(lock => navigator.locks.query().then(s => s.pending?.filter(p => p.name === lock).length ?? 0), lock)).toBe(1)
    const committed = JSON.stringify([{ id: 'qa-sibling-bean', name: 'Sibling bean', createdAt: 100, updatedAt: 101 }])
    await holder.evaluate(({ key, value }) => localStorage.setItem(key, value), { key: beanKey, value: committed })
    await release(); released = true
    await expect(page.getByText(/Локальные данные изменились во время ожидания импорта/)).toBeVisible()
    expect(await holder.evaluate(key => localStorage.getItem(key), beanKey)).toBe(committed)
    expect(await profile(holder)).toEqual(EMPTY)
  } finally { if (!released) await release() }
})

test('D4 compatibility: configured device can import beans from ordinary profile-bearing backup without Web Locks', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(A))
  await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }))
  await open(page, 'settings')
  const before = await raw(page)
  const bean = { id: 'qa-compatibility-bean', name: 'Synthetic restored bean', createdAt: 100, updatedAt: 101 }
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: /Загрузить из файла/ }).click(),
  ])
  await chooser.setFiles({ name: 'mixed-backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'brewmate', version: 1, beans: [bean], grinderProfile: B })) })
  await expect(page.getByText(/Импортировано:|Импорт:/)).toBeVisible()
  console.log('D4 compatibility imported beans', await page.evaluate(() => localStorage.getItem('brewmate.beans.v1')))
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem('brewmate.beans.v1'))) ?? '[]')).toContainEqual(bean)
  expect(await raw(page)).toBe(before)
})
test('D4 compatibility control: actual profile restoration without Web Locks refuses without changing stored bytes', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(EMPTY))
  await context.addInitScript(() => Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined }))
  await open(page, 'settings')
  const before = await raw(page)
  await importProfile(page, B)
  await expect(page.getByText(/Браузер не поддерживает безопасную совместную запись/)).toBeVisible()
  expect(await raw(page)).toBe(before)
})
