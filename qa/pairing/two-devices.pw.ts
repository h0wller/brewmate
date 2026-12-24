import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'

/* Пилот «один журнал на двух устройствах»: два независимых контекста браузера,
   одноразовый QR, слияние журналов с удалениями и безопасные повторы. */

const RECIPES_KEY = 'brewmate.recipes.v1'
const LOGS_KEY = 'brewmate.logs.v1'
const DELETED_KEY = 'brewmate.deleted.v1'
const DIAL_IN_KEY = 'brewmate.dial-in-profiles.v1'

const recipe = (id: string, title: string, updatedAt = 10) => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 93,
  steps: [{ duration: 30, pourTo: 50 }], createdAt: 1, updatedAt,
})
const cup = (id: string, title: string, updatedAt = 10) => ({
  id, title, method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [],
  startedAt: 1, durationS: 150, createdAt: 1, updatedAt,
})

async function seed(page: Page, entries: Record<string, string>) {
  await page.goto('/#/settings')
  await page.evaluate(values => {
    for (const [key, value] of Object.entries(values)) localStorage.setItem(key, value)
  }, entries)
  await page.reload()
}

const stored = <T,>(page: Page, key: string): Promise<T> =>
  page.evaluate(k => JSON.parse(localStorage.getItem(k) ?? 'null') as unknown, key) as Promise<T>

const noOverflow = async (page: Page) => expect(await page.evaluate(() =>
  document.documentElement.scrollWidth <= innerWidth)).toBe(true)

let admissionIndex = 0
function nextAdmission() {
  const index = test.info().workerIndex * 32 + ++admissionIndex
  if (index > 1024) throw new Error('QA admission pool exhausted')
  return index.toString(16).padStart(32, '0')
}
const admissionField = (host: Page) => host.getByLabel('Одноразовый код допуска (выдаётся владельцем стенда)')
async function createQr(host: Page): Promise<string> {
  const admission = nextAdmission()
  await admissionField(host).fill(admission)
  await host.getByRole('button', { name: 'Создать QR для подключения' }).click()
  const link = host.locator('.pairing-link')
  await expect(link).toBeVisible({ timeout: 30_000 })
  const href = await link.getAttribute('href')
  expect(href).toMatch(/#\/pair\/[a-f0-9]{32}\/[a-f0-9]{32}$/)
  expect(href).not.toContain(admission)
  expect(await host.evaluate(() => localStorage.getItem('brewmate.pairing.host.v1'))).not.toContain(admission)
  return href!
}

function devices(browser: Browser, viewport: { width: number; height: number } | null) {
  const make = async (): Promise<{ context: BrowserContext; page: Page }> => {
    const context = await browser.newContext({ ...(viewport ? { viewport } : {}) })
    return { context, page: await context.newPage() }
  }
  return make
}

test('two journals merge both ways, deletions included, and the old phone returns later', async ({ browser }, info) => {
  const viewport = info.project.use.viewport ?? null
  const make = devices(browser, viewport)
  const host = await make()
  const guest = await make()
  try {
    await seed(host.page, {
      [RECIPES_KEY]: JSON.stringify([recipe('host-r', 'Хост'), recipe('shared', 'Старая версия', 5)]),
      [LOGS_KEY]: JSON.stringify([cup('host-l', 'Хост'), cup('gone', 'Удалённая на хосте', 5)]),
      [DELETED_KEY]: JSON.stringify({ gone: 100 }),
    })
    await seed(guest.page, {
      [RECIPES_KEY]: JSON.stringify([recipe('guest-r', 'Гость'), recipe('shared', 'Новая версия', 20)]),
      // 'gone' уже удалён на хосте tombstone'ом: гость должен потерять её, а не воскресить.
      [LOGS_KEY]: JSON.stringify([cup('guest-l', 'Гость'), cup('gone', 'Старая на госте', 5)]),
    })

    // Вкладка A сохраняет рецепт, пока настройки B уже открыты: публикация QR обязана
    // взять снимок из storage, а не React-состояние настроек.
    const hostTab = await host.context.newPage()
    await hostTab.goto('/#/settings')
    await hostTab.evaluate(() => {
      const key = 'brewmate.recipes.v1'
      const list = JSON.parse(localStorage.getItem(key) ?? '[]') as unknown[]
      localStorage.setItem(key, JSON.stringify([...list, {
        id: 'late-r', title: 'Из вкладки A', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
        steps: [], createdAt: 1, updatedAt: 30,
      }]))
    })
    await hostTab.close()

    const href = await createQr(host.page)
    await guest.page.goto(href)
    await expect(guest.page.getByRole('heading', { name: 'Подтвердить объединение журналов?' })).toBeVisible()
    // До подтверждения показывается только состав, не содержимое записей.
    await expect(guest.page.locator('.pairing-counts').getByText('Рецепты')).toBeVisible()
    await expect(guest.page.getByText('Удалённая на хосте')).toHaveCount(0)
    await noOverflow(guest.page)

    const guestDone = guest.page.waitForResponse(response =>
      response.url().includes('/done') && response.status() === 200)
    await guest.page.getByRole('button', { name: 'Подтвердить и получить журнал' }).click()
    await expect(guest.page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toBeVisible({ timeout: 30_000 })
    await guestDone

    const guestRecipes = await stored<Array<{ id: string; title: string }>>(guest.page, RECIPES_KEY)
    expect(guestRecipes.map(r => r.id).sort()).toEqual(['guest-r', 'host-r', 'late-r', 'shared'])
    expect(guestRecipes.find(r => r.id === 'shared')?.title).toBe('Новая версия')
    const guestLogs = await stored<Array<{ id: string }>>(guest.page, LOGS_KEY)
    expect(guestLogs.map(l => l.id).sort()).toEqual(['guest-l', 'host-l'])

    // Возврат старого телефона: он получает записи нового.
    await host.page.getByRole('button', { name: 'Завершить подключение' }).click()
    await expect(host.page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toBeVisible({ timeout: 30_000 })
    const hostRecipes = await stored<Array<{ id: string; title: string }>>(host.page, RECIPES_KEY)
    expect(hostRecipes.map(r => r.id).sort()).toEqual(['guest-r', 'host-r', 'late-r', 'shared'])
    expect(hostRecipes.find(r => r.id === 'shared')?.title).toBe('Новая версия')
    const hostLogs = await stored<Array<{ id: string }>>(host.page, LOGS_KEY)
    expect(hostLogs.map(l => l.id).sort()).toEqual(['guest-l', 'host-l'])
    await noOverflow(host.page)
  } finally {
    await host.context.close()
    await guest.context.close()
  }
})

test('a lost claim response is retried with the same device key without duplicates', async ({ browser }, info) => {
  const make = devices(browser, info.project.use.viewport ?? null)
  const host = await make()
  const guest = await make()
  try {
    await seed(host.page, { [RECIPES_KEY]: JSON.stringify([recipe('h1', 'Хост')]) })
    await seed(guest.page, { [RECIPES_KEY]: JSON.stringify([recipe('g1', 'Гость')]) })
    const href = await createQr(host.page)

    let dropped = false
    await guest.page.route('**/api/pairing/sessions/*/claim', async route => {
      if (!dropped) { dropped = true; await route.abort('failed'); return }
      await route.continue()
    })
    await guest.page.goto(href)
    await guest.page.getByRole('button', { name: 'Подтвердить и получить журнал' }).click()
    await expect(guest.page.getByRole('alert')).toContainText('Нет связи с сервером')
    // Ключ устройства сохранён до сетевого запроса: повтор безопасен.
    const savedKey = await guest.page.evaluate(() =>
      Object.keys(localStorage).some(key => key.startsWith('brewmate.pairing.guest.v1.')))
    expect(savedKey).toBe(true)

    await guest.page.getByRole('button', { name: 'Повторить' }).click()
    await expect(guest.page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toBeVisible({ timeout: 30_000 })
    const ids = (await stored<Array<{ id: string }>>(guest.page, RECIPES_KEY)).map(r => r.id).sort()
    expect(ids).toEqual(['g1', 'h1'])
    expect(new Set(ids).size).toBe(2)
  } finally {
    await host.context.close()
    await guest.context.close()
  }
})

test('equal updatedAt with different content is a visible conflict, not a silent divergence', async ({ browser }, info) => {
  const make = devices(browser, info.project.use.viewport ?? null)
  const host = await make()
  const guest = await make()
  try {
    await seed(host.page, { [RECIPES_KEY]: JSON.stringify([recipe('same', 'Версия хоста', 100)]) })
    await seed(guest.page, { [RECIPES_KEY]: JSON.stringify([recipe('same', 'Версия гостя', 100)]) })
    const href = await createQr(host.page)

    await guest.page.goto(href)
    await guest.page.getByRole('button', { name: 'Подтвердить и получить журнал' }).click()
    await expect(guest.page.getByRole('alert')).toContainText('Конфликт обмена')
    await expect(guest.page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toHaveCount(0)
    const local = await stored<Array<{ title: string }>>(guest.page, RECIPES_KEY)
    expect(local).toHaveLength(1)
    expect(local[0].title).toBe('Версия гостя')
  } finally {
    await host.context.close()
    await guest.context.close()
  }
})

test('expired QR is refused and a fresh one works; revoked guest is reported to the host', async ({ browser, request }, info) => {
  const make = devices(browser, info.project.use.viewport ?? null)
  const host = await make()
  const guest = await make()
  try {
    await seed(host.page, { [RECIPES_KEY]: JSON.stringify([recipe('h', 'Хост')]) })
    await seed(guest.page, { [RECIPES_KEY]: JSON.stringify([recipe('g', 'Гость')]) })
    const first = await createQr(host.page)
    // QA-часы двигают только сервер стенда; QR живёт 10 минут.
    expect((await request.post('/__qa/pairing/clock', { data: { advanceMs: 11 * 60_000 } })).ok()).toBe(true)
    await guest.page.goto(first)
    await expect(guest.page.locator('.pairing-error')).toContainText('Срок действия QR истёк')

    // QA-часы сервера впереди локальных: отменяем QR явно и выпускаем новый.
    await host.page.getByRole('button', { name: 'Отменить QR' }).click()
    await expect(host.page.getByRole('status').filter({ hasText: 'QR отменён' })).toBeVisible()
    const publishedHost = await stored(host.page, 'brewmate.pairing.host.v1')
    let createPosts = 0
    await host.page.route('**/api/pairing/sessions', async route => {
      if (route.request().method() === 'POST') createPosts++
      await route.continue()
    })
    // Failed renewal does not reclassify a known published session as initial creation.
    const renewalFailure = async (route: import('@playwright/test').Route) => {
      if (route.request().method() === 'GET') await route.abort()
      else await route.continue()
    }
    const sessionRoute = /\/api\/pairing\/sessions\/[a-f0-9]{32}$/
    await host.page.route(sessionRoute, renewalFailure)
    await host.page.getByRole('button', { name: 'Создать новый QR' }).click()
    await expect(host.page.getByRole('alert')).toContainText('Нет связи с сервером')
    expect(await stored(host.page, 'brewmate.pairing.host.v1')).toEqual(publishedHost)
    await expect(admissionField(host.page)).toHaveCount(0)
    await host.page.unroute(sessionRoute, renewalFailure)
    await host.page.getByRole('button', { name: 'Создать новый QR' }).click()
    const second = host.page.locator('.pairing-link')
    await expect(second).toBeVisible({ timeout: 30_000 })
    expect(createPosts).toBe(0)
    const href = await second.getAttribute('href')
    await guest.page.goto(href!)
    await guest.page.getByRole('button', { name: 'Подтвердить и получить журнал' }).click()
    await expect(guest.page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toBeVisible({ timeout: 30_000 })

    // Хост отзывает доступ гостя и видит это после завершения подключения.
    await host.page.getByRole('button', { name: 'Отозвать доступ' }).first().click()
    await host.page.getByRole('button', { name: 'Да, отозвать' }).click()
    await expect(host.page.getByRole('status').filter({ hasText: 'Доступ отозван' })).toBeVisible({ timeout: 30_000 })
    // Отзыв действует на госте: его сохранённый ключ больше не открывает сессию.
    await guest.page.reload()
    await expect(guest.page.locator('.pairing-error')).toContainText(/QR не подходит к этой сессии|Доступ устройства отклонён или отозван/, { timeout: 20_000 })
    await expect(guest.page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toHaveCount(0)
  } finally {
    await host.context.close()
    await guest.context.close()
  }
})

test('a partial local write is reported as failure and a retry converges', async ({ browser }, info) => {
  const make = devices(browser, info.project.use.viewport ?? null)
  const host = await make()
  const guest = await make()
  try {
    await seed(host.page, {
      [RECIPES_KEY]: JSON.stringify([recipe('hr', 'Хост')]),
      [LOGS_KEY]: JSON.stringify([cup('hl', 'Хост')]),
    })
    await seed(guest.page, { [RECIPES_KEY]: JSON.stringify([recipe('gr', 'Гость')]) })
    const href = await createQr(host.page)

    await guest.page.addInitScript((key: string) => {
      const original = Storage.prototype.setItem
      let failed = false
      Storage.prototype.setItem = function (name: string, value: string) {
        if (!failed && name === key) {
          failed = true
          throw new DOMException('Quota exceeded', 'QuotaExceededError')
        }
        return original.call(this, name, value)
      }
    }, DIAL_IN_KEY)
    await guest.page.goto(href)
    // addInitScript применяется только при загрузке документа, не при смене hash.
    await guest.page.reload()
    await guest.page.getByRole('button', { name: 'Подтвердить и получить журнал' }).click()
    await expect(guest.page.locator('.pairing-error')).toContainText('Не удалось сохранить локально')
    await expect(guest.page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toHaveCount(0)

    await guest.page.getByRole('button', { name: 'Повторить' }).click()
    await expect(guest.page.getByRole('status').filter({ hasText: 'Журналы объединены' })).toBeVisible({ timeout: 30_000 })
    const ids = (await stored<Array<{ id: string }>>(guest.page, RECIPES_KEY)).map(r => r.id).sort()
    expect(ids).toEqual(['gr', 'hr'])
    expect(new Set(ids).size).toBe(2)
    const logs = await stored<Array<{ id: string }>>(guest.page, LOGS_KEY)
    expect(logs.map(l => l.id)).toEqual(['hl'])
  } finally {
    await host.context.close()
    await guest.context.close()
  }
})

test('host retries a rejected admission and recovers a lost create response without storing the code', async ({ browser }, info) => {
  const make = devices(browser, info.project.use.viewport ?? null)
  const host = await make()
  const key = 'brewmate.pairing.host.v1'
  const readPending = () => stored<{ id: string; hostKey: string }>(host.page, key)
  try {
    await seed(host.page, { [RECIPES_KEY]: JSON.stringify([recipe('h', 'Хост')]) })
    const unknown = 'f'.repeat(32)
    await admissionField(host.page).fill(unknown)
    await host.page.getByRole('button', { name: 'Создать QR для подключения' }).click()
    await expect(host.page.getByRole('alert')).toContainText('Сервер не принял одноразовый допуск')
    await expect(host.page.locator('.pairing-link')).toHaveCount(0)
    const pending = await readPending()
    expect(pending).toBeTruthy()
    expect(JSON.stringify(pending)).not.toContain(unknown)
    await expect(admissionField(host.page)).toHaveValue('')

    const code = nextAdmission()
    let posts = 0
    await host.page.route('**/api/pairing/sessions', async route => {
      if (route.request().method() === 'POST' && posts++ === 0) {
        const response = await route.fetch()
        expect(response.status()).toBe(201)
        await route.abort()
      } else await route.continue()
    })
    // An ordinary retry without fresh admission cannot recreate a missing session.
    await host.page.getByRole('button', { name: 'Повторить публикацию' }).click()
    await expect(host.page.getByRole('alert')).toContainText('Введите новый одноразовый код допуска')
    expect(posts).toBe(0)
    expect(await readPending()).toMatchObject({ id: pending.id, hostKey: pending.hostKey })

    await admissionField(host.page).fill(code)
    // Two synchronous dispatches of the same rendered action grant only one POST.
    await host.page.getByRole('button', { name: 'Повторить публикацию' }).evaluate(button => {
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    await expect(host.page.getByRole('alert')).toContainText('Нет связи с сервером')
    expect(posts).toBe(1)
    expect(await readPending()).toMatchObject({ id: pending.id, hostKey: pending.hostKey })
    expect(JSON.stringify(await readPending())).not.toContain(code)
    await host.page.reload()
    await expect(admissionField(host.page)).toHaveValue('')
    await host.page.getByRole('button', { name: 'Повторить публикацию' }).click()
    const link = host.page.locator('.pairing-link')
    await expect(link).toBeVisible()
    expect(posts).toBe(1)
    expect(await readPending()).toMatchObject({ id: pending.id, hostKey: pending.hostKey })
    expect((await link.getAttribute('href'))).not.toContain(code)
    expect(await stored(host.page, RECIPES_KEY)).toMatchObject([{ id: 'h' }])

    // Revocation and new session require new code (not the consumed prior one).
    await host.page.getByRole('button', { name: 'Отозвать доступ' }).first().click()
    await host.page.getByRole('button', { name: 'Да, отозвать' }).click()
    await expect(admissionField(host.page)).toBeVisible()
    const freshCode = nextAdmission()
    await admissionField(host.page).fill(freshCode)
    await host.page.getByRole('button', { name: 'Создать новый QR' }).click()
    await expect(link).toBeVisible()
    expect((await readPending()).id).not.toBe(pending.id)
    expect(JSON.stringify(await readPending())).not.toContain(freshCode)
    await noOverflow(host.page)
  } finally { await host.context.close() }
})
