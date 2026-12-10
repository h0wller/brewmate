import { expect, test, type BrowserContext, type Page } from '@playwright/test'
const KEY = 'brewmate.grinder.v1'
const LOCK = 'brewmate:journal-mutation:v1'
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
test('D4 baseline slice12: delayed import cannot replace a profile configured while waiting', async ({ context, page, baseURL }) => {
  await seed(context, baseURL!, JSON.stringify(EMPTY))
  await open(page, 'settings')
  const holder = await context.newPage()
  await open(holder, 'settings')
  await holder.evaluate(({ lock, key }) => new Promise<void>(ready => {
    void navigator.locks.request(lock, async () => {
      await new Promise<void>(resolve => {
        Object.assign(window, { __qaFinishProfile: (value: string | null) => {
          try { if (value !== null) localStorage.setItem(key, value) }
          finally { resolve() }
        } })
        ready()
      })
    })
  }), { lock: LOCK, key: KEY })
  const finish = (value: string | null) => holder.evaluate(v => (window as unknown as { __qaFinishProfile: (value: string | null) => void }).__qaFinishProfile(v), value)
  let released = false
  try {
    await importProfile(page, B)
    await expect.poll(() => holder.evaluate(lock => navigator.locks.query().then(s => s.pending?.filter(p => p.name === lock).length ?? 0), LOCK)).toBe(1)
    await finish(JSON.stringify(A)); released = true
    await expect(page.getByText(/Импортировано:|Импорт:|Импорт не применён/)).toBeVisible()
    console.log('D4 delayed restore persisted', await raw(holder))
    expect(await profile(holder)).toEqual(A)
  } finally { if (!released) await finish(null) }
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
