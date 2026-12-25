import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { mkdir, writeFile, rename } from 'node:fs/promises'
import os from 'node:os'

const here = dirname(fileURLToPath(import.meta.url))
const origin = 'http://127.0.0.1:43150'
const playwright = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href
  : 'playwright')
const engines = [
  ['chromium', playwright.chromium, process.env.CHROMIUM_EXECUTABLE
    ? { executablePath: process.env.CHROMIUM_EXECUTABLE, args: ['--no-sandbox'] } : {}],
  ['webkit', playwright.webkit, process.env.WEBKIT_EXECUTABLE
    ? { executablePath: process.env.WEBKIT_EXECUTABLE } : {}],
]
const evidenceDir = resolve(process.env.BAG_PILOT_EVIDENCE
  ?? join(os.tmpdir(), 'bm454-pilot-evidence'))
await mkdir(evidenceDir, { recursive: true })

const BLOCK_STORAGE = () => {
  for (const key of ['getItem', 'setItem', 'removeItem', 'clear', 'key']) {
    Storage.prototype[key] = () => { throw new Error('localStorage/sessionStorage is forbidden in the synthetic pilot') }
  }
}

const api = (page, fn, ...args) => page.evaluate(async ({ fn, args }) => {
  const lab = window.lab
  return lab.withLabDb(db => lab[fn](db, ...args))
}, { fn, args })

const snapshot = page => page.evaluate(async () => window.lab.snapshot())
const derived = page => page.evaluate(async () => {
  const snap = await window.lab.snapshot()
  return window.lab.deriveView(snap)
})
const events = view => view?.ledger?.events ?? []
const eventsOfKind = (view, kind) => events(view).filter(event => event.kind === kind)
const domTotal = page => page.evaluate(() => ({
  text: document.getElementById('total-remaining').textContent,
  mg: document.getElementById('total-remaining').dataset.mg,
}))

async function waitTotal(page, mg) {
  await page.waitForFunction(expected => {
    const node = document.getElementById('total-remaining')
    return node && node.dataset.mg === expected
  }, mg === null ? 'unknown' : String(mg))
}

async function waitResult(page, id, contains) {
  await page.waitForFunction(({ id, contains }) => {
    const node = document.getElementById(id)
    return node && node.textContent.includes(contains)
  }, { id, contains })
}

async function newContext(browser, viewport = { width: 390, height: 844 }) {
  const ctx = await browser.newContext({ viewport })
  await ctx.addInitScript(BLOCK_STORAGE)
  const pages = []
  const problems = []
  const requests = []
  const attach = page => {
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => problems.push(`pageerror: ${String(error)}`))
    page.on('console', message => {
      if (message.type() === 'error') problems.push(`console: ${message.text()}`)
    })
    page.on('request', request => {
      const url = request.url()
      requests.push(url)
      if (!url.startsWith(origin) && !url.startsWith('data:') && !url.startsWith('blob:')) {
        problems.push(`external request: ${url}`)
      }
    })
    pages.push(page)
    return page
  }
  const open = async (bagId = 'bag-1') => {
    const page = attach(await ctx.newPage())
    await page.goto(origin)
    await page.waitForFunction(() => document.documentElement.dataset.labReady === 'true')
    if (bagId) await chooseBagUI(page, bagId)
    return page
  }
  const close = async () => {
    assert.deepEqual(problems, [], `browser problems: ${problems.join(' | ')}`)
    await ctx.close()
  }
  return { ctx, open, close, pages, problems, requests, viewport }
}

const noHorizontalScroll = async (page, label) => {
  const metrics = await page.evaluate(() => ({
    inner: window.innerWidth,
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }))
  assert.ok(metrics.doc <= metrics.inner, `${label}: document scrollWidth ${metrics.doc} > innerWidth ${metrics.inner}`)
  assert.ok(metrics.body <= metrics.inner, `${label}: body scrollWidth ${metrics.body} > innerWidth ${metrics.inner}`)
}

async function chooseBagUI(page, bagId) {
  await page.selectOption('#bag-choice', bagId)
  await page.waitForFunction(id => location.hash === '#'+id && !document.getElementById('bag-choice').disabled, bagId)
}
async function seedAndFreezeUI(page) {
  await page.click('#seed-btn')
  await waitResult(page, 'setup-result', 'Создана')
  await page.waitForFunction(() => document.getElementById('setup-section').hidden)
  await waitTotal(page, 100000)
  await page.click('#freeze-btn')
  await waitResult(page, 'freeze-result', 'Заморожено')
  await waitTotal(page, 100000)
}

async function submitCupUI(page, { portion = 'p1', dose, unknown = false, fault = '' } = {}) {
  await page.selectOption('#cup-portion', portion)
  await page.evaluate(() => window.lab.refresh())
  assert.equal(await page.inputValue('#cup-portion'), portion, 'refresh must preserve chosen portion')
  if (unknown) {
    await page.check('#cup-unknown')
  } else {
    await page.uncheck('#cup-unknown')
    await page.fill('#cup-dose', String(dose))
  }
  if (fault) {
    const isOpen = await page.evaluate(() => Boolean(document.querySelector('#cup-form details')?.open))
    if (!isOpen) await page.locator('#cup-form details > summary').click()
    await page.selectOption('#cup-fault', fault)
  }
  await page.click('#cup-submit')
}

const anchor = (cupId, createdAt = 1700000000000) => ({ cupId, createdAt, startedAt: createdAt })

const tests = []
const test = (name, fn) => tests.push([name, fn])

test('UI core 100 г → 4×20 → 12 г из p1 → 88 г (8 г в p1), 320×568', async browser => {
  const c = await newContext(browser, { width: 320, height: 568 })
  try {
    const page = await c.open()
    await noHorizontalScroll(page, 'empty 320')
    await page.focus('#seed-btn')
    await page.keyboard.press('Enter')
    await waitResult(page, 'setup-result', 'Создана')
    await page.waitForFunction(() => document.getElementById('setup-section').hidden)
    await waitTotal(page, 100000)
    await page.click('#freeze-btn')
    await waitResult(page, 'freeze-result', 'Заморожено')
    await page.waitForFunction(() => document.querySelectorAll('#portions-list .portion-card').length === 4)
    await waitTotal(page, 100000)

    await submitCupUI(page, { portion: 'p1', dose: 12 })
    await waitResult(page, 'cup-result', 'Чашка сохранена')
    await waitTotal(page, 88000)
    assert.deepEqual(await domTotal(page), { text: '88 г', mg: '88000' })
    assert.equal(await page.textContent('#free-remaining'), '20 г')
    assert.equal(await page.textContent('#portions-remaining'), '68 г')
    assert.equal(await page.getAttribute('#free-remaining', 'data-mg'), '20000')
    assert.equal(await page.getAttribute('#portions-remaining', 'data-mg'), '68000')
    const p1Text = await page.evaluate(() =>
      [...document.querySelectorAll('#portions-list .portion-card')]
        .find(card => card.querySelector('strong')?.textContent === 'p1')?.textContent ?? '')
    assert.ok(p1Text.includes('8 г'), `p1 card: ${p1Text}`)
    assert.equal(await page.textContent('#alerts'), '')
    assert.equal(await page.locator('#history-list .history-item').count(), 5)
    assert.equal(await page.locator('#cups-list .item-card').count(), 1)
    await noHorizontalScroll(page, 'core 320')
    if (browser.browserType().name() === 'chromium') await page.screenshot({ path: join(evidenceDir, 'core-320.png'), fullPage: true, caret: 'initial' })

    // Keyboard accessibility: the edit form fields are reachable and labelled.
    const labels = await page.evaluate(() => [...document.querySelectorAll('label')].map(label => label.textContent?.trim() ?? ''))
    assert.ok(labels.some(label => label.includes('Новая доза')))
    await page.locator('form[data-action="edit"] [data-role="dose"]').fill('15')
    await page.locator('form[data-action="edit"] [data-role="reason"]').fill('уточнил вес')
    await page.locator('form[data-action="edit"] button[type="submit"]').click()
    await waitTotal(page, 85000)
    await waitResult(page, 'cups-result', 'Доза исправлена')
    const p1AfterEdit = await page.evaluate(() =>
      [...document.querySelectorAll('#portions-list .portion-card')]
        .find(card => card.querySelector('strong')?.textContent === 'p1')?.textContent ?? '')
    assert.ok(p1AfterEdit.includes('5 г'), `p1 editable: ${p1AfterEdit}`)

    const snap = await snapshot(page)
    const cupKey = snap.cups[0].key
    const stale = await api(page, 'editCupDose', {
      cupKey, doseMg: 16000, reason: 'устаревшая правка', expectedDoseMg: 12000,
    })
    assert.equal(stale.status, 'conflict')
    assert.equal(stale.reason, 'stale-correction')
    await waitTotal(page, 85000)

    await page.locator('form[data-action="void"] [data-role="reason"]').fill('чашка не заваривалась')
    await page.locator('form[data-action="void"] button[type="submit"]').click()
    await waitTotal(page, 100000)
    await waitResult(page, 'cups-result', 'аннулирована')
    assert.ok((await page.textContent('#cups-list')).includes('аннулирована'))
    assert.equal(await page.locator('#history-list .history-item').count(), 7)
    const voidAgain = await api(page, 'voidCup', { cupKey, reason: 'повтор' })
    assert.equal(voidAgain.status, 'conflict')
    assert.equal(voidAgain.reason, 'cup-voided')

    await submitCupUI(page, { portion: 'p1', dose: 12 })
    await waitResult(page, 'cup-result', 'Чашка сохранена')
    await waitTotal(page, 88000)
    await page.locator('button[data-action="delete-history"]').click()
    await waitResult(page, 'cups-result', 'удалена из истории')
    await waitTotal(page, 88000)
    assert.equal(await page.locator('#history-list .history-item').count(), 8)
    assert.ok((await page.textContent('#cups-list')).includes('удалена из истории'))
    const afterDelete = await derived(page)
    assert.equal(afterDelete.inventory.remainingMg, 88000)
    assert.equal(afterDelete.inventory.portions.find(row => row.id === 'p1').remainingMg, 8000)
    const deletedCup = afterDelete.cups.find(row => row.deleted)
    const deletedEdit = await api(page, 'editCupDose', {
      cupKey: deletedCup.cup.key, doseMg: 9000, reason: 'нельзя',
    })
    assert.equal(deletedEdit.status, 'conflict')
    assert.equal(deletedEdit.reason, 'cup-deleted')
    const swHeader = await page.evaluate(async () => (await fetch('/sw.mjs')).headers.get('service-worker-allowed'))
    assert.equal(swHeader, '/')
    await noHorizontalScroll(page, 'final 320')
    if (browser.browserType().name() === 'chromium') await page.screenshot({ path: join(evidenceDir, 'core-320-final.png'), fullPage: true, caret: 'initial' })
    await c.close()
  } catch (error) {
    await c.ctx.close().catch(() => {})
    throw error
  }
})

test('UI core 390×844 + длинная причина не ломает вёрстку', async browser => {
  const c = await newContext(browser, { width: 390, height: 844 })
  try {
    const page = await c.open()
    await seedAndFreezeUI(page)
    await submitCupUI(page, { portion: 'p1', dose: 12 })
    await waitResult(page, 'cup-result', 'Чашка сохранена')
    await waitTotal(page, 88000)
    assert.equal(await page.textContent('#free-remaining'), '20 г')
    assert.equal(await page.textContent('#portions-remaining'), '68 г')
    assert.equal(await page.locator('#history-list .history-item').count(), 5)
    await noHorizontalScroll(page, 'core 390')
    if (browser.browserType().name() === 'chromium') await page.screenshot({ path: join(evidenceDir, 'core-390.png'), fullPage: true, caret: 'initial' })

    const longReason = 'длинная причина корректировки: ' + 'просыпал-при-пересыпании-'.repeat(8) + 'конец'
    await page.selectOption('#adjust-location', '')
    await page.fill('#adjust-delta', '-1')
    await page.fill('#adjust-reason', longReason)
    await page.click('#adjust-submit')
    await waitTotal(page, 87000)
    await waitResult(page, 'adjust-result', 'Корректировка записана')
    assert.ok((await page.textContent('#history-list')).includes('конец'))
    await noHorizontalScroll(page, 'long reason 390')
    if (browser.browserType().name() === 'chromium') await page.screenshot({ path: join(evidenceDir, 'core-390-long.png'), fullPage: true, caret: 'initial' })
    await c.close()
  } catch (error) {
    await c.ctx.close().catch(() => {})
    throw error
  }
})

test('UI unknown≠0, подтверждение дозы, сверка, ручная корректировка, расхождение', async browser => {
  const c = await newContext(browser, { width: 390, height: 844 })
  try {
    const page = await c.open()
    await seedAndFreezeUI(page)
    await submitCupUI(page, { portion: '', unknown: true })
    await waitResult(page, 'cup-result', 'Доза неизвестна')
    await waitTotal(page, null)
    const unknownTotal = await domTotal(page)
    assert.equal(unknownTotal.mg, 'unknown')
    assert.ok(unknownTotal.text.includes('неизвестно'))
    assert.ok(!unknownTotal.text.startsWith('0'))
    assert.equal(await page.getAttribute('#free-remaining', 'data-mg'), 'unknown')
    assert.ok((await page.textContent('#alerts')).includes('неизвестной дозой'))
    assert.equal(await page.textContent('#portions-remaining'), '80 г')
    const unknownView = await derived(page)
    assert.equal(unknownView.inventory.remainingMg, null)
    assert.equal(unknownView.inventory.unknownCupCount, 1)

    await page.locator('form[data-action="confirm"] [data-role="dose"]').fill('5')
    await page.locator('form[data-action="confirm"] button[type="submit"]').click()
    await waitTotal(page, 95000)
    await waitResult(page, 'cups-result', 'подтверждена')
    assert.equal(await page.textContent('#free-remaining'), '15 г')
    const confirmed = await derived(page)
    assert.equal(confirmed.inventory.unknownCupCount, 0)
    assert.equal(confirmed.inventory.knownCupConsumptionMg, 5000)
    const corrections = eventsOfKind(confirmed, 'correct-cup')
    assert.equal(corrections.length, 1)
    assert.equal(corrections[0].expectedDoseMg, null)
    assert.equal(corrections[0].doseMg, 5000)

    await page.selectOption('#reconcile-location', '')
    await page.fill('#reconcile-mass', '14')
    await page.fill('#reconcile-reason', 'взвесил на весах')
    await page.click('#reconcile-submit')
    await waitTotal(page, 94000)
    await waitResult(page, 'reconcile-result', 'Сверка записана')
    const reconciled = await derived(page)
    const recEvents = eventsOfKind(reconciled, 'reconcile')
    assert.equal(recEvents.length, 1)
    assert.equal(recEvents[0].expectedRemainingMg, 15000)
    assert.equal(recEvents[0].measuredMg, 14000)
    assert.equal(recEvents[0].portionId, null)
    assert.equal(reconciled.inventory.reconciliationCount, 1)

    await page.selectOption('#adjust-location', '')
    await page.fill('#adjust-delta', '-1')
    await page.fill('#adjust-reason', 'просыпал')
    await page.click('#adjust-submit')
    await waitTotal(page, 93000)
    await waitResult(page, 'adjust-result', 'Корректировка записана')
    assert.ok((await page.textContent('#summary-note')).includes('ручная корректировка'))

    const staleExpected = await api(page, 'reconcileStock', { bagId: 'bag-1',
      portionId: null, measuredMg: 12000, reason: 'устаревшая сверка', expectedRemainingMg: 14000,
    })
    assert.equal(staleExpected.status, 'conflict')
    assert.equal(staleExpected.reason, 'stale-reconcile')
    await waitTotal(page, 93000)
    const staleRevision = await api(page, 'reconcileStock', { bagId: 'bag-1',
      portionId: null, measuredMg: 13000, reason: 'старая ревизия', expectedRemainingMg: 13000, expectedRevision: 1,
    })
    assert.equal(staleRevision.status, 'conflict')
    assert.equal(staleRevision.reason, 'stale-reconcile')
    await waitTotal(page, 93000)

    await page.selectOption('#adjust-location', '')
    await page.fill('#adjust-delta', '0')
    await page.fill('#adjust-reason', 'ноль')
    await page.click('#adjust-submit')
    await waitResult(page, 'adjust-result', 'ненулевой')
    assert.equal((await derived(page)).inventory.remainingMg, 93000)

    await page.selectOption('#adjust-location', '')
    await page.fill('#adjust-delta', '-20')
    await page.fill('#adjust-reason', 'пересыпал')
    await page.click('#adjust-submit')
    await waitTotal(page, 73000)
    await page.waitForFunction(() => document.getElementById('alerts').textContent.includes('Расхождение'))
    assert.equal(await page.getAttribute('#free-remaining', 'data-mg'), '-7000')
    assert.ok((await page.textContent('#free-remaining')).includes('−7 г'))
    assert.equal((await derived(page)).inventory.discrepancy, true)
    await noHorizontalScroll(page, 'discrepancy 390')

    await page.selectOption('#reconcile-location', '')
    await page.fill('#reconcile-mass', '0')
    await page.fill('#reconcile-reason', 'всё высыпалось')
    await page.click('#reconcile-submit')
    await waitTotal(page, 80000)
    await page.waitForFunction(() => !document.getElementById('alerts').textContent.includes('Расхождение'))
    const finalView = await derived(page)
    assert.equal(finalView.inventory.discrepancy, false)
    assert.equal(finalView.inventory.freeMg, 0)
    assert.equal(finalView.inventory.reconciliationCount, 2)
    const lastReconcile = eventsOfKind(finalView, 'reconcile').at(-1)
    assert.equal(lastReconcile.expectedRemainingMg, -7000)
    assert.equal(lastReconcile.measuredMg, 0)
    await c.close()
  } catch (error) {
    await c.ctx.close().catch(() => {})
    throw error
  }
})

test('response-lost на всех 6 границах: срез durable-состояния, reload, retry без двойного списания', async browser => {
  const expectedCut = {
    'before-ledger': { savedOps: 0, cups: 0, events: 4, total: 100000, status: null, p1: 20000 },
    'after-ledger': { savedOps: 1, cups: 0, events: 4, total: 100000, status: 'pending', p1: 20000 },
    'before-cup': { savedOps: 1, cups: 0, events: 4, total: 100000, status: 'pending', p1: 20000 },
    'after-cup': { savedOps: 1, cups: 1, events: 4, total: 100000, status: 'pending', p1: 20000 },
    'before-recover': { savedOps: 1, cups: 1, events: 4, total: 100000, status: 'pending', p1: 20000 },
    'after-recover': { savedOps: 1, cups: 1, events: 5, total: 88000, status: 'committed', p1: 8000 },
  }
  for (const boundary of Object.keys(expectedCut)) {
    const c = await newContext(browser, { width: 390, height: 844 })
    try {
      const p = await c.open()
      const q = await c.open()
      await api(p, 'seedBag', 'bag-1', 100000)
      const frozen = await api(p, 'freezePortions', { bagId: 'bag-1', count: 4, massMg: 20000 })
      assert.equal(frozen.status, 'committed')
      const request = { bagId: 'bag-1',
        anchor: anchor(`fault-${boundary}`), portionId: 'p1', doseMg: 12000, doseSource: 'actual-dry-dose',
      }
      const lost = await api(p, 'saveCup', { bagId: 'bag-1', ...request, fault: boundary })
      assert.equal(lost.status, 'response-lost')
      assert.equal(lost.boundary, boundary)
      assert.ok(!('remainingMg' in lost), 'response-lost must not report remaining mass')
      assert.ok(!('deducted' in lost), 'response-lost must not report a debit result')
      assert.equal(lost.operationId, `cup:bag-1:${JSON.stringify([`fault-${boundary}`, 1700000000000, 1700000000000])}`)

      const cutView = await derived(q)
      const expect = expectedCut[boundary]
      const cutSavedOps = cutView.operations.filter(operation => operation.kind === 'saved-cup')
      assert.equal(cutView.operations.length, 1 + expect.savedOps, `${boundary} cut all ops (freeze + saved-cup)`)
      assert.equal(cutSavedOps.length, expect.savedOps, `${boundary} cut saved-cup ops`)
      assert.equal(cutView.cups.length, expect.cups, `${boundary} cut cups`)
      assert.equal(cutView.ledger.events.length, expect.events, `${boundary} cut events`)
      assert.equal(cutView.inventory.remainingMg, expect.total, `${boundary} cut total`)
      assert.equal(cutView.inventory.portions.find(row => row.id === 'p1').remainingMg, expect.p1, `${boundary} cut p1`)
      if (expect.status) assert.equal(cutSavedOps[0].status, expect.status, `${boundary} cut op status`)

      await p.reload()
      await p.waitForFunction(() => document.documentElement.dataset.labReady === 'true')
      const retried = boundary === 'before-ledger'
        ? await api(p, 'saveCup', request)
        : await api(p, 'retryCupOperation', lost.operationId)
      assert.equal(retried.status, 'committed', `${boundary} retry status`)
      assert.equal(retried.remainingMg, 88000, `${boundary} retry remaining`)
      assert.equal(retried.deducted, boundary !== 'after-recover', `${boundary} retry deducted`)
      const recovered = await derived(q)
      assert.equal(eventsOfKind(recovered, 'saved-cup').length, 1, `${boundary} one saved-cup event`)
      assert.equal(recovered.ledger.events.length, 5)
      assert.equal(recovered.inventory.remainingMg, 88000)
      assert.equal(recovered.inventory.portions.find(row => row.id === 'p1').remainingMg, 8000)
      assert.equal(recovered.inventory.knownCupConsumptionMg, 12000)
      assert.equal(recovered.inventory.unknownCupCount, 0)
      assert.equal(recovered.cups.length, 1)
      assert.equal(recovered.operations.length, 2)
      const recoveredSavedOps = recovered.operations.filter(operation => operation.kind === 'saved-cup')
      assert.equal(recoveredSavedOps.length, 1)
      assert.equal(recoveredSavedOps[0].status, 'committed')
      assert.equal(recovered.pendingInFlight.length, 0)
      assert.equal(eventsOfKind(recovered, 'saved-cup')[0].id, `cup-anchor:${JSON.stringify([`fault-${boundary}`, 1700000000000, 1700000000000])}`)

      const stable = await snapshot(q)
      const again = await api(q, 'saveCup', request)
      assert.equal(again.status, 'committed', `${boundary} repeat status`)
      assert.equal(again.deducted, false, `${boundary} repeat no debit`)
      assert.deepEqual(await snapshot(q), stable, `${boundary} repeat state identical`)
      const retryAgain = await api(p, 'retryCupOperation', lost.operationId)
      assert.equal(retryAgain.status, 'committed', `${boundary} retryAgain status`)
      assert.equal(retryAgain.deducted, false, `${boundary} retryAgain no debit`)
      assert.deepEqual(await snapshot(q), stable, `${boundary} retryAgain state identical`)
      await c.close()
    } catch (error) {
      await c.ctx.close().catch(() => {})
      throw error
    }
  }
})

test('UI потерянный ответ: pending после reload, продолжить/отменить, запрет отмены после чашки', async browser => {
  const c = await newContext(browser, { width: 390, height: 844 })
  try {
    const page = await c.open()
    await seedAndFreezeUI(page)
    await submitCupUI(page, { portion: 'p1', dose: 12, fault: 'after-cup' })
    await waitResult(page, 'cup-result', 'Ответ потерян')
    assert.ok((await page.textContent('#cup-result')).includes('неизвестен'))
    await waitTotal(page, 100000)
    await page.waitForFunction(() => !document.getElementById('pending-section').hidden)
    assert.equal(await page.locator('#pending-list .pending-card').count(), 1)
    const cutAfterCup = await derived(page)
    assert.equal(cutAfterCup.ledger.events.length, 4)
    assert.equal(cutAfterCup.inventory.remainingMg, 100000)
    assert.equal(cutAfterCup.cups.length, 1)
    assert.equal(cutAfterCup.operations[0].status, 'pending')

    await page.reload()
    await page.waitForFunction(() => document.documentElement.dataset.labReady === 'true')
    await waitTotal(page, 100000)
    await page.waitForFunction(() => !document.getElementById('pending-section').hidden)
    assert.equal(await page.locator('#pending-list .pending-card').count(), 1)
    assert.ok((await page.textContent('#pending-section')).includes('статус неизвестен'))

    await page.locator('#pending-list button[data-action="retry"]').click()
    await waitResult(page, 'pending-result', 'проведено')
    await waitTotal(page, 88000)
    await page.waitForFunction(() => document.getElementById('pending-section').hidden)
    let view = await derived(page)
    assert.equal(view.ledger.events.filter(event => event.kind === 'saved-cup').length, 1)
    assert.equal(view.operations[0].status, 'committed')
    assert.equal(view.inventory.remainingMg, 88000)
    assert.equal(view.inventory.portions.find(row => row.id === 'p1').remainingMg, 8000)

    // Cancel before cup: pending intent is cancelled, no movement.
    await submitCupUI(page, { portion: '', dose: 5, fault: 'after-ledger' })
    await waitResult(page, 'cup-result', 'Ответ потерян')
    await page.waitForFunction(() => !document.getElementById('pending-section').hidden)
    await page.locator('#pending-list button[data-action="cancel"]').click()
    await waitResult(page, 'pending-result', 'отменена')
    await page.waitForFunction(() => document.getElementById('pending-section').hidden)
    await waitTotal(page, 88000)
    view = await derived(page)
    assert.equal(view.ledger.events.length, 5)
    assert.equal(view.cups.length, 1)
    const cancelled = view.operations.find(operation => operation.status === 'cancelled')
    assert.ok(cancelled, 'cancelled operation must be recorded')
    await page.locator('#refresh-btn').click()
    await waitTotal(page, 88000)

    // Cancel after cup is forbidden: the saved cup remains and must be completed.
    await submitCupUI(page, { portion: 'p1', dose: 2, fault: 'after-cup' })
    await waitResult(page, 'cup-result', 'Ответ потерян')
    await page.waitForFunction(() => !document.getElementById('pending-section').hidden)
    await page.locator('#pending-list button[data-action="cancel"]').click()
    await waitResult(page, 'pending-result', 'Отмена невозможна')
    assert.ok((await page.textContent('#pending-result')).includes('cup-already-saved'))
    await page.waitForFunction(() => !document.getElementById('pending-section').hidden)
    await waitTotal(page, 88000)
    assert.equal((await derived(page)).ledger.events.length, 5)
    await page.locator('#pending-list button[data-action="retry"]').click()
    await waitResult(page, 'pending-result', 'проведено')
    await waitTotal(page, 86000)
    view = await derived(page)
    assert.equal(view.ledger.events.filter(event => event.kind === 'saved-cup').length, 2)
    assert.equal(view.inventory.portions.find(row => row.id === 'p1').remainingMg, 6000)
    assert.equal(view.inventory.remainingMg, 86000)
    await noHorizontalScroll(page, 'pending 390')
    if (browser.browserType().name() === 'chromium') await page.screenshot({ path: join(evidenceDir, 'pending-390.png'), fullPage: true, caret: 'initial' })
    await c.close()
  } catch (error) {
    await c.ctx.close().catch(() => {})
    throw error
  }
})

test('API отмена до записи чашки: без движения, повтор и восстановление не списывают', async browser => {
  const c = await newContext(browser, { width: 390, height: 844 })
  try {
    const page = await c.open()
    await api(page, 'seedBag', 'bag-1', 100000)
    assert.equal((await api(page, 'freezePortions', { bagId: 'bag-1', count: 4, massMg: 20000 })).status, 'committed')
    const request = { bagId: 'bag-1',
      anchor: anchor('cancel-api'), portionId: 'p1', doseMg: 12000, doseSource: 'actual-dry-dose',
    }
    const lost = await api(page, 'saveCup', { bagId: 'bag-1', ...request, fault: 'after-ledger' })
    assert.equal(lost.status, 'response-lost')
    const cancelled = await api(page, 'cancelCupOperation', lost.operationId)
    assert.equal(cancelled.status, 'cancelled')
    assert.equal(cancelled.deducted, false)
    let view = await derived(page)
    assert.equal(view.ledger.events.length, 4)
    assert.equal(view.cups.length, 0)
    assert.equal(view.inventory.remainingMg, 100000)
    assert.equal(view.operations.find(operation => operation.kind === 'saved-cup').status, 'cancelled')

    const retried = await api(page, 'saveCup', request)
    assert.equal(retried.status, 'cancelled')
    assert.equal(retried.deducted, false)
    const recovered = await api(page, 'retryCupOperation', lost.operationId)
    assert.equal(recovered.status, 'cancelled')
    assert.equal(recovered.deducted, false)
    view = await derived(page)
    assert.equal(view.ledger.events.length, 4)
    assert.equal(view.cups.length, 0)
    assert.equal(view.inventory.remainingMg, 100000)
    await c.close()
  } catch (error) {
    await c.ctx.close().catch(() => {})
    throw error
  }
})

test('две вкладки: синхронизация UI, одна операция, конфликт, поздний pending и устаревшая сверка', async browser => {
  const c = await newContext(browser, { width: 390, height: 844 })
  try {
    const p = await c.open()
    const q = await c.open()
    await p.click('#seed-btn')
    await waitResult(p, 'setup-result', 'Создана')
    await q.waitForFunction(() => document.getElementById('setup-section').hidden)
    await waitTotal(q, 100000)
    await p.click('#freeze-btn')
    await waitResult(p, 'freeze-result', 'Заморожено')
    await q.waitForFunction(() => document.querySelectorAll('#portions-list .portion-card').length === 4)
    await submitCupUI(p, { portion: 'p1', dose: 12 })
    await waitResult(p, 'cup-result', 'Чашка сохранена')
    await waitTotal(p, 88000)
    await waitTotal(q, 88000)
    await q.waitForFunction(() => document.querySelectorAll('#cups-list .item-card').length === 1)
    const qView = await derived(q)
    assert.equal(qView.inventory.remainingMg, 88000)
    assert.equal(qView.inventory.portions.find(row => row.id === 'p1').remainingMg, 8000)
    assert.equal(qView.cups.length, 1)

    // Same operation from two tabs at the same time: exactly one debit.
    const shared = anchor('shared-anchor')
    const sharedRequest = { bagId: 'bag-1',
      anchor: shared, portionId: 'p1', doseMg: 5000, doseSource: 'actual-dry-dose',
    }
    const [fromP, fromQ] = await Promise.all([
      api(p, 'saveCup', sharedRequest),
      api(q, 'saveCup', sharedRequest),
    ])
    assert.equal(fromP.status, 'committed')
    assert.equal(fromQ.status, 'committed')
    assert.equal([fromP, fromQ].filter(result => result.deducted === true).length, 1)
    let view = await derived(p)
    assert.equal(view.ledger.events.filter(event => event.kind === 'saved-cup').length, 2)
    assert.equal(view.ledger.events.length, 6)
    assert.equal(view.inventory.remainingMg, 83000)
    assert.equal(view.inventory.portions.find(row => row.id === 'p1').remainingMg, 3000)
    assert.equal(view.cups.length, 2)
    assert.equal(view.operations.filter(operation => operation.kind === 'saved-cup' && operation.status === 'committed').length, 2)
    const stableShared = await snapshot(q)
    const repeat = await api(p, 'saveCup', sharedRequest)
    assert.equal(repeat.status, 'committed')
    assert.equal(repeat.deducted, false)
    assert.deepEqual(await snapshot(q), stableShared)

    // Same operation ID with another payload is a conflict and writes nothing.
    const payloadConflict = await api(p, 'saveCup', { bagId: 'bag-1', ...sharedRequest, doseMg: 13000 })
    assert.equal(payloadConflict.status, 'conflict')
    assert.equal(payloadConflict.reason, 'payload-mismatch')
    assert.deepEqual(await snapshot(q), stableShared)

    // Same cup ID but a different anchor is a conflict and writes nothing.
    const idConflictRequest = { bagId: 'bag-1',
      ...sharedRequest,
      anchor: { cupId: shared.cupId, createdAt: shared.createdAt + 1, startedAt: shared.startedAt + 1 },
      doseMg: 7000,
    }
    const idConflict = await api(p, 'saveCup', idConflictRequest)
    assert.equal(idConflict.status, 'conflict')
    assert.equal(idConflict.reason, 'cup-identity-collision')
    assert.deepEqual(await snapshot(q), stableShared)

    // Late pending intent after a physical reconciliation must not deduct.
    const lateRequest = { bagId: 'bag-1',
      anchor: anchor('late-cup'), portionId: 'p1', doseMg: 2000, doseSource: 'actual-dry-dose',
    }
    const lateLost = await api(p, 'saveCup', { bagId: 'bag-1', ...lateRequest, fault: 'after-ledger' })
    assert.equal(lateLost.status, 'response-lost')
    const recon = await api(p, 'reconcileStock', { bagId: 'bag-1',
      portionId: 'p1', measuredMg: 2500, reason: 'взвесил p1', expectedRemainingMg: 3000,
    })
    assert.equal(recon.status, 'committed')
    assert.equal(recon.remainingMg, 82500)
    const lateRetry = await api(p, 'retryCupOperation', lateLost.operationId)
    assert.equal(lateRetry.status, 'conflict')
    assert.equal(lateRetry.reason, 'reconcile-order-unknown')
    view = await derived(q)
    assert.equal(view.ledger.events.length, 7)
    assert.equal(view.ledger.events.filter(event => event.kind === 'reconcile').length, 1)
    assert.equal(view.inventory.remainingMg, 82500)
    assert.equal(view.inventory.portions.find(row => row.id === 'p1').remainingMg, 2500)
    assert.equal(view.cups.length, 2)
    const lateOp = view.operations.find(operation => operation.operationId === lateLost.operationId)
    assert.equal(lateOp.status, 'conflict')

    // Stale measured stock from the other tab is rejected and writes nothing.
    const stableAfterRecon = await snapshot(q)
    const stale = await api(q, 'reconcileStock', { bagId: 'bag-1',
      portionId: 'p1', measuredMg: 2400, reason: 'устаревшая сверка', expectedRemainingMg: 3000,
    })
    assert.equal(stale.status, 'conflict')
    assert.equal(stale.reason, 'stale-reconcile')
    assert.deepEqual(await snapshot(p), stableAfterRecon)
    const viewAfterStale = await derived(p)
    assert.equal(viewAfterStale.inventory.remainingMg, 82500)
    assert.equal(viewAfterStale.ledger.events.length, 7)
    await c.close()
  } catch (error) {
    await c.ctx.close().catch(() => {})
    throw error
  }
})

test('экспорт/импорт: noop без дублей, отказы без записи, pending не экспортируется', async browser => {
  const c = await newContext(browser, { width: 390, height: 844 })
  try {
    const a = await c.open()
    await api(a, 'seedBag', 'bag-1', 100000)
    await api(a, 'freezePortions', { bagId: 'bag-1', count: 4, massMg: 20000 })
    const cupRequest = { bagId: 'bag-1',
      anchor: anchor('copy-cup'), portionId: 'p1', doseMg: 12000, doseSource: 'actual-dry-dose',
    }
    assert.equal((await api(a, 'saveCup', cupRequest)).status, 'committed')
    const exported = await api(a, 'exportCopy', undefined, 'bag-1')
    assert.equal(exported.status, 'ok')
    const copy = exported.copy
    assert.equal(copy.format, 'bm454-synthetic-bag-copy')
    assert.equal(copy.version, 1)
    assert.equal(copy.bag.bagId, 'bag-1')
    assert.equal(copy.bag.initialMg, 100000)
    assert.equal(copy.bag.events.length, 5)
    assert.equal(copy.cups.length, 1)
    assert.deepEqual(JSON.parse(exported.json), copy)

    const bCtx = await newContext(browser, { width: 390, height: 844 })
    try {
      const b = await bCtx.open()
      const imported = await api(b, 'importCopy', exported.json, 'bag-1')
      assert.equal(imported.status, 'imported')
      assert.equal(imported.addedEvents, 5)
      assert.equal(imported.addedCups, 1)
      assert.equal(imported.remainingMg, 88000)
      const aView = await derived(a)
      const bView = await derived(b)
      assert.deepEqual(bView.ledger.events, aView.ledger.events)
      assert.deepEqual(bView.cups.map(row => row.cup), aView.cups.map(row => row.cup))
      assert.equal(bView.inventory.remainingMg, 88000)
      assert.equal(bView.inventory.portions.find(row => row.id === 'p1').remainingMg, 8000)
      const stable = await snapshot(b)
      const again = await api(b, 'importCopy', exported.json, 'bag-1')
      assert.equal(again.status, 'noop')
      assert.equal(again.addedEvents, 0)
      assert.deepEqual(await snapshot(b), stable)

      const malformed = await api(b, 'importCopy', '{not json', 'bag-1')
      assert.equal(malformed.status, 'refused')
      assert.equal(malformed.reason, 'malformed')
      assert.equal(malformed.preserveSource, true)
      assert.deepEqual(await snapshot(b), stable)

      const wrongVersion = { ...copy, version: 2 }
      const versionResult = await api(b, 'importCopy', wrongVersion, 'bag-1')
      assert.equal(versionResult.status, 'refused')
      assert.equal(versionResult.reason, 'unsupported-version')
      const wrongFormat = { ...copy, format: 'other-format' }
      const formatResult = await api(b, 'importCopy', wrongFormat, 'bag-1')
      assert.equal(formatResult.status, 'refused')
      assert.equal(formatResult.reason, 'unsupported-version')
      assert.deepEqual(await snapshot(b), stable)

      const tampered = structuredClone(copy)
      tampered.bag.events.push({ ...tampered.bag.events[0], massMg: 1000 })
      const tamperedResult = await api(b, 'importCopy', tampered, 'bag-1')
      assert.equal(tamperedResult.status, 'refused')
      assert.equal(tamperedResult.reason, 'invalid-replay')
      assert.deepEqual(await snapshot(b), stable)

      const otherBag = structuredClone(copy)
      otherBag.bag.bagId = 'bag-2'
      otherBag.cups[0].bagId = 'bag-2'
      const otherBagResult = await api(b, 'importCopy', otherBag, 'bag-1')
      assert.equal(otherBagResult.status, 'refused')
      assert.equal(otherBagResult.reason, 'wrong-bag')
      assert.deepEqual(await snapshot(b), stable)

      const otherOpening = structuredClone(copy)
      otherOpening.bag.initialMg = 120000
      const openingResult = await api(b, 'importCopy', otherOpening, 'bag-1')
      assert.equal(openingResult.status, 'refused')
      assert.equal(openingResult.reason, 'opening-mismatch')
      assert.deepEqual(await snapshot(b), stable)

      // Duplicate conflicting event IDs are invalid replay.
      const conflictingIds = structuredClone(copy)
      conflictingIds.bag.events.push({
        id: conflictingIds.bag.events[3].id, kind: 'adjust', portionId: null, deltaMg: 1000, reason: 'дубль ID',
      })
      const conflictIdsResult = await api(b, 'importCopy', conflictingIds, 'bag-1')
      assert.equal(conflictIdsResult.status, 'refused')
      assert.equal(conflictIdsResult.reason, 'invalid-replay')
      assert.deepEqual(await snapshot(b), stable)
    } finally {
      await bCtx.close()
    }

    // Diverged histories are refused both ways without writing.
    const cCtx = await newContext(browser, { width: 390, height: 844 })
    const dCtx = await newContext(browser, { width: 390, height: 844 })
    try {
      const clean = await cCtx.open()
      const other = await dCtx.open()
      await api(clean, 'seedBag', 'bag-1', 100000)
      await api(clean, 'freezePortions', { bagId: 'bag-1', count: 4, massMg: 20000 })
      const base = await api(clean, 'exportCopy', undefined, 'bag-1')
      assert.equal(base.status, 'ok')
      assert.equal(base.copy.bag.events.length, 4)
      assert.equal(base.copy.cups.length, 0)

      const dImport = await api(other, 'importCopy', base.json, 'bag-1')
      assert.equal(dImport.status, 'imported')
      assert.equal(dImport.addedEvents, 4)
      const dCup = await api(other, 'saveCup', { bagId: 'bag-1',
        anchor: anchor('diverged-cup'), portionId: 'p1', doseMg: 12000, doseSource: 'actual-dry-dose',
      })
      assert.equal(dCup.status, 'committed')
      const dState = await snapshot(other)

      const cAdjust = await api(clean, 'adjustStock', { bagId: 'bag-1', portionId: null, deltaMg: 1000, reason: 'расхождение' })
      assert.equal(cAdjust.status, 'committed')
      const cCopy = await api(clean, 'exportCopy', undefined, 'bag-1')
      assert.equal(cCopy.status, 'ok')
      assert.equal(cCopy.copy.bag.events.length, 5)
      const refused = await api(other, 'importCopy', cCopy.json, 'bag-1')
      assert.equal(refused.status, 'refused')
      assert.equal(refused.reason, 'diverged-copy')
      assert.deepEqual(await snapshot(other), dState)
      const dView = await derived(other)
      assert.equal(dView.inventory.remainingMg, 88000)
      assert.equal(dView.ledger.events.at(-1).kind, 'saved-cup')

      const dCopy = await api(other, 'exportCopy', undefined, 'bag-1')
      assert.equal(dCopy.status, 'ok')
      const cState = await snapshot(clean)
      const reverseRefused = await api(clean, 'importCopy', dCopy.json, 'bag-1')
      assert.equal(reverseRefused.status, 'refused')
      assert.equal(reverseRefused.reason, 'diverged-copy')
      assert.deepEqual(await snapshot(clean), cState)
    } finally {
      await cCtx.close()
      await dCtx.close()
    }

    // Pending local work blocks export and import without changing state.
    const eCtx = await newContext(browser, { width: 390, height: 844 })
    try {
      const e = await eCtx.open()
      await api(e, 'seedBag', 'bag-1', 100000)
      await api(e, 'freezePortions', { bagId: 'bag-1', count: 4, massMg: 20000 })
      const pending = await api(e, 'saveCup', { bagId: 'bag-1',
        anchor: anchor('blocked-export'), portionId: 'p1', doseMg: 12000, doseSource: 'actual-dry-dose',
        fault: 'after-ledger',
      })
      assert.equal(pending.status, 'response-lost')
      const blockedExport = await api(e, 'exportCopy', undefined, 'bag-1')
      assert.equal(blockedExport.status, 'blocked')
      assert.equal(blockedExport.reason, 'pending-in-flight')
      const eState = await snapshot(e)
      const blockedImport = await api(e, 'importCopy', exported.json, 'bag-1')
      assert.equal(blockedImport.status, 'refused')
      assert.equal(blockedImport.reason, 'pending-local-operations')
      assert.equal(blockedImport.preserveSource, true)
      assert.deepEqual(await snapshot(e), eState)
    } finally {
      await eCtx.close()
    }
    await c.close()
  } catch (error) {
    await c.ctx.close().catch(() => {})
    throw error
  }
})

test('offline: SW готов → сеть выключена → reload → сохранить чашку → reload', async browser => {
  const c = await newContext(browser, { width: 390, height: 844 })
  try {
    const page = await c.open()
    await seedAndFreezeUI(page)
    await submitCupUI(page, { portion: 'p1', dose: 12 })
    await waitResult(page, 'cup-result', 'Чашка сохранена')
    await waitTotal(page, 88000)
    const registered = await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready
      return { active: Boolean(registration.active), scope: registration.scope }
    })
    assert.equal(registered.active, true)
    assert.equal(registered.scope, origin + '/')
    try {
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 4000 })
    } catch {
      await page.reload()
      await page.waitForFunction(() => document.documentElement.dataset.labReady === 'true')
      await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller), null, { timeout: 8000 })
    }
    await page.waitForFunction(() => document.getElementById('sw-pill').textContent.includes('активна'))
    const cached = await page.evaluate(async () => {
      const names = await caches.keys()
      const cache = await caches.open(names[0])
      const keys = await cache.keys()
      return { names, paths: keys.map(request => new URL(request.url).pathname) }
    })
    assert.ok(cached.names.includes('bm454-pilot-lab-shell-v2'))
    for (const path of ['/', '/experiments/bag-pilot/app.mjs', '/experiments/bag-pilot/labModel',
      '/src/beans/bagInventory', '/experiments/bag-recovery/bagRecovery']) {
      assert.ok(cached.paths.includes(path), `cache missing ${path}: ${cached.paths.join(',')}`)
    }
    const beforeOfflineRequests = c.requests.length

    await c.ctx.setOffline(true)
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => document.documentElement.dataset.labReady === 'true')
    await waitTotal(page, 88000)
    assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), true)
    assert.equal(await page.textContent('#free-remaining'), '20 г')
    assert.equal(await page.textContent('#portions-remaining'), '68 г')
    assert.equal(await page.locator('#history-list .history-item').count(), 5)
    const offlineFirst = await derived(page)
    assert.equal(offlineFirst.inventory.remainingMg, 88000)
    assert.equal(offlineFirst.inventory.portions.find(row => row.id === 'p1').remainingMg, 8000)
    if (browser.browserType().name() === 'chromium') await page.screenshot({ path: join(evidenceDir, 'offline-390.png'), fullPage: true, caret: 'initial' })

    await submitCupUI(page, { portion: 'p1', dose: 3 })
    await waitResult(page, 'cup-result', 'Чашка сохранена')
    await waitTotal(page, 85000)
    let view = await derived(page)
    assert.equal(view.inventory.remainingMg, 85000)
    assert.equal(view.inventory.portions.find(row => row.id === 'p1').remainingMg, 5000)
    assert.equal(view.ledger.events.filter(event => event.kind === 'saved-cup').length, 2)
    assert.equal(view.ledger.events.length, 6)

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => document.documentElement.dataset.labReady === 'true')
    await waitTotal(page, 85000)
    view = await derived(page)
    assert.equal(view.inventory.remainingMg, 85000)
    assert.equal(view.inventory.knownCupConsumptionMg, 15000)
    assert.equal(view.inventory.freeMg, 20000)
    assert.equal(view.inventory.portions.find(row => row.id === 'p1').remainingMg, 5000)
    assert.equal(view.ledger.events.length, 6)
    assert.equal(view.ledger.events.filter(event => event.kind === 'saved-cup').length, 2)
    assert.equal(await page.locator('#history-list .history-item').count(), 6)
    // Offline interactions may issue same-origin requests only; no external traffic.
    const offlineRequests = c.requests.slice(beforeOfflineRequests)
    assert.ok(offlineRequests.every(url => url.startsWith(origin)), `unexpected offline requests: ${offlineRequests.filter(url => !url.startsWith(origin)).join(',')}`)
    await c.close()
  } catch (error) {
    await c.ctx.close().catch(() => {})
    throw error
  }
})

test('two independent bags API scope and copy collisions',async browser=>{
  const c=await newContext(browser)
  try{
    const page=await c.open()
    await api(page,'seedBag','bag-1',100000)
    await api(page,'seedBag','bag-2',60000)
    const a=anchor('two-a'),b=anchor('two-b')
    const one=await api(page,'saveCup',{bagId:'bag-1',anchor:a,portionId:null,doseMg:12000,doseSource:'actual-dry-dose'})
    const two=await api(page,'saveCup',{bagId:'bag-2',anchor:b,portionId:null,doseMg:10000,doseSource:'actual-dry-dose'})
    assert.equal(one.remainingMg,88000);assert.equal(two.remainingMg,50000)
    const va=await api(page,'readView','bag-1'),vb=await api(page,'readView','bag-2')
    assert.deepEqual(va.cups.map(row=>row.cup.bagId),['bag-1'],'bag A must not see B cups')
    assert.deepEqual(vb.cups.map(row=>row.cup.bagId),['bag-2'],'bag B must not see A cups')
    assert.ok(va.operations.every(op=>op.bagId==='bag-1'))
    assert.ok(vb.operations.every(op=>op.bagId==='bag-2'))
    const original=await snapshot(page)
    await assert.rejects(api(page,'saveCup',{anchor:anchor('missing-bag'),portionId:null,doseMg:1000,doseSource:'actual-dry-dose'}))
    assert.equal((await api(page,'exportCopy',1700000000000)).reason,'bag-required')
    assert.equal((await api(page,'importCopy',{})).reason,'bag-required')
    assert.deepEqual(await snapshot(page),original)
    const duplicate=await api(page,'saveCup',{bagId:'bag-2',anchor:a,portionId:null,doseMg:12000,doseSource:'actual-dry-dose'})
    assert.equal(duplicate.status,'conflict')
    assert.deepEqual(await snapshot(page),original)
    const expA=await api(page,'exportCopy',1700000000001,'bag-1')
    const expB=await api(page,'exportCopy',1700000000002,'bag-2')
    assert.equal(expA.copy.bag.bagId,'bag-1')
    assert.equal(expB.copy.bag.bagId,'bag-2')
    assert.equal((await api(page,'importCopy',expA.copy,'bag-2')).reason,'wrong-bag')
    assert.deepEqual(await snapshot(page),original)
    const forged=structuredClone(expB.copy)
    // A forged extension of B's valid prefix reuses A's genuine cup identity.
    // Replay itself is valid; only the global bag/anchor boundary can refuse it.
    forged.bag.events.push(...structuredClone(expA.copy.bag.events))
    forged.cups.push(...expA.copy.cups.map(cup=>({...structuredClone(cup),bagId:'bag-2'})))
    assert.equal((await api(page,'importCopy',forged,'bag-2')).reason,'cup-identity-collision')
    assert.deepEqual(await snapshot(page),original)
    const other=await newContext(browser)
    try {
      const receiver=await other.open('bag-2')
      const prior=structuredClone(expB.copy);prior.bag.events=[];prior.cups=[]
      assert.equal((await api(receiver,'importCopy',prior,'bag-2')).status,'imported')
      assert.equal((await api(receiver,'readView','bag-2')).inventory.remainingMg,60000)
      assert.equal((await api(receiver,'importCopy',expB.copy,'bag-2')).status,'imported')
      assert.equal((await api(receiver,'readView','bag-2')).inventory.remainingMg,50000)
      assert.equal((await api(receiver,'importCopy',prior,'bag-2')).status,'noop')
      assert.equal((await api(receiver,'importCopy',expB.copy,'bag-2')).status,'noop')
      assert.equal((await api(receiver,'readView','bag-2')).inventory.remainingMg,50000)
      await api(receiver,'seedBag','bag-1',100000)
      const adjustment={portionId:null,deltaMg:-1000,reason:'identity',operationId:'same-adjust'}
      const first=await api(receiver,'adjustStock',{...adjustment,bagId:'bag-1'})
      assert.equal(first.status,'committed')
      const beforeCollision=await snapshot(receiver)
      assert.equal((await api(receiver,'adjustStock',{...adjustment,bagId:'bag-2'})).status,'conflict')
      assert.deepEqual(await snapshot(receiver),beforeCollision)
      const freeze={count:1,massMg:20000,atMs:1700000000123,operationId:'same-freeze'}
      assert.equal((await api(receiver,'freezePortions',{...freeze,bagId:'bag-1'})).status,'committed')
      const frozen=await snapshot(receiver)
      assert.equal((await api(receiver,'freezePortions',{...freeze,bagId:'bag-2'})).status,'conflict')
      assert.deepEqual(await snapshot(receiver),frozen)
      const revision=(await api(receiver,'readView','bag-1')).ledger.events.length
      const reconcile={portionId:null,measuredMg:79000,reason:'identity',operationId:'same-reconcile',expectedRemainingMg:79000,expectedRevision:revision}
      assert.equal((await api(receiver,'reconcileStock',{...reconcile,bagId:'bag-1'})).status,'committed')
      const reconciled=await snapshot(receiver)
      assert.equal((await api(receiver,'reconcileStock',{...reconcile,bagId:'bag-2'})).status,'conflict')
      assert.equal((await api(receiver,'reconcileStock',{...reconcile,bagId:'bag-1',expectedRevision:revision+1})).status,'conflict')
      assert.deepEqual(await snapshot(receiver),reconciled)
      // A pending intent with no committed cup also reserves its original bag.
      const held=await api(receiver,'saveCup',{bagId:'bag-1',anchor:anchor('reserved-a'),portionId:null,doseMg:1000,doseSource:'actual-dry-dose',fault:'after-ledger'})
      assert.equal(held.status,'response-lost')
      const beforeOrphan=await snapshot(receiver)
      const orphan=structuredClone(expB.copy)
      orphan.cups.push({key:held.cupKey,anchor:held.anchor,bagId:'bag-2',portionId:null,doseMg:1000,doseSource:'actual-dry-dose',savedAt:1700000000200})
      assert.equal((await api(receiver,'importCopy',orphan,'bag-2')).reason,'cup-identity-collision','unaccounted copy cannot bind another bag pending anchor')
      assert.deepEqual(await snapshot(receiver),beforeOrphan)
      const resumed=await api(receiver,'retryCupOperation',held.operationId)
      assert.equal(resumed.status,'committed')
      assert.equal(resumed.remainingMg,98000)
      assert.equal((await api(receiver,'readView','bag-1')).inventory.freeMg,78000)
      assert.equal((await api(receiver,'readView','bag-1')).inventory.portions.find(x=>x.id==='p1').remainingMg,20000)
      assert.equal((await api(receiver,'readView','bag-2')).inventory.remainingMg,50000)
      await other.close()
    }catch(e){await other.ctx.close().catch(()=>{});throw e}
    const unknown=await api(page,'saveCup',{bagId:'bag-2',anchor:anchor('two-unknown'),portionId:null,doseMg:null,doseSource:'unknown'})
    assert.equal(unknown.remainingMg,null)
    assert.equal((await api(page,'readView','bag-1')).inventory.remainingMg,88000)
    assert.equal((await api(page,'readView','bag-2')).inventory.remainingMg,null)
    await c.close()
  }catch(e){await c.ctx.close().catch(()=>{});throw e}
})

test('two bags UI explicit source, pending anchor, tabs and offline reload',async browser=>{
  const c=await newContext(browser,{width:390,height:844})
  try{
    const page=await c.open(null)
    assert.equal(await page.inputValue('#bag-choice'),'')
    assert.equal(await page.locator('#bag-workspace').isVisible(),false)
    assert.equal((await snapshot(page)).ledgers.length,0)
    await chooseBagUI(page,'bag-1')
    await seedAndFreezeUI(page)
    await page.selectOption('#cup-portion','p1')
    await page.fill('#cup-dose','12')
    const unsaved=await snapshot(page)
    await chooseBagUI(page,'bag-2')
    assert.equal(await page.inputValue('#cup-dose'),'')
    await chooseBagUI(page,'bag-1')
    assert.deepEqual(await snapshot(page),unsaved)
    const other=await c.open('bag-2')
    await other.click('#seed-btn')
    await waitResult(other,'setup-result','Создана')
    await waitTotal(other,60000)
    await other.click('#freeze-btn')
    await waitResult(other,'freeze-result','Заморожено')
    await waitTotal(other,60000)
    await submitCupUI(page,{portion:'p1',dose:12,fault:'after-cup'})
    await waitResult(page,'cup-result','Ответ потерян')
    await waitTotal(page,100000)
    const pending=(await api(page,'readView','bag-1')).pendingInFlight[0]
    assert.equal(pending.bagId,'bag-1');assert.equal(pending.portionId,'p1')
    assert.equal((await api(page,'exportCopy',1700000000011,'bag-1')).reason,'pending-in-flight')
    await chooseBagUI(page,'bag-2')
    await waitTotal(page,60000)
    assert.equal(await page.locator('#pending-list .pending-card').count(),0)
    assert.equal(await page.inputValue('#cup-dose'),'')
    assert.equal(await page.inputValue('#cup-portion'),'')
    // Different tab still explicitly on B; same portion ID p1 is a distinct stock.
    await submitCupUI(other,{portion:'p1',dose:10})
    await waitResult(other,'cup-result','Чашка сохранена')
    assert.equal((await api(other,'readView','bag-2')).inventory.remainingMg,50000,'B debit must not target A')
    await waitTotal(other,50000)
    await waitTotal(page,50000)
    assert.equal((await api(page,'exportCopy',1700000000012,'bag-2')).status,'ok')
    await chooseBagUI(page,'bag-1')
    await waitTotal(page,100000)
    await page.waitForFunction(()=>!document.getElementById('pending-section').hidden)
    await page.reload()
    await page.waitForFunction(()=>document.documentElement.dataset.labReady==='true')
    await waitTotal(page,100000)
    assert.equal(await page.inputValue('#bag-choice'),'bag-1')
    assert.equal(await page.locator('#pending-list .pending-card').getAttribute('data-operation-id'),pending.operationId)
    await page.locator('#pending-list button[data-action="retry"]').click()
    await waitResult(page,'pending-result','проведено')
    await waitTotal(page,88000)
    const a=await api(page,'readView','bag-1'),b=await api(page,'readView','bag-2')
    assert.equal(a.inventory.portions.find(x=>x.id==='p1').remainingMg,8000)
    assert.equal(b.inventory.portions.find(x=>x.id==='p1').remainingMg,10000)
    assert.equal(a.cups.length,1);assert.equal(b.cups.length,1)
    assert.deepEqual(a.cups[0].cup.anchor,pending.anchor)
    assert.equal(await other.inputValue('#bag-choice'),'bag-2')
    await waitTotal(other,50000)
    // Export from visible B explicitly, not active A in the other tab.
    await other.click('#export-btn')
    await waitResult(other,'import-result','Копия подготовлена')
    const copy=JSON.parse(await other.inputValue('#copy-text'))
    assert.equal(copy.bag.bagId,'bag-2');assert.ok(copy.cups.every(x=>x.bagId==='bag-2'))
    await page.evaluate(()=>navigator.serviceWorker.ready)
    await page.waitForFunction(()=>Boolean(navigator.serviceWorker.controller))
    await c.ctx.setOffline(true)
    await chooseBagUI(page,'bag-2')
    await waitTotal(page,50000)
    await page.reload()
    await page.waitForFunction(()=>document.documentElement.dataset.labReady==='true')
    await waitTotal(page,50000)
    assert.equal(await page.inputValue('#bag-choice'),'bag-2')
    await submitCupUI(page,{portion:'',unknown:true})
    await waitResult(page,'cup-result','Доза неизвестна')
    await waitTotal(page,null)
    assert.equal(await page.getAttribute('#total-remaining','data-mg'),'unknown')
    await chooseBagUI(page,'bag-1')
    await waitTotal(page,88000)
    await page.reload()
    await page.waitForFunction(()=>document.documentElement.dataset.labReady==='true')
    await waitTotal(page,88000)
    assert.equal((await api(page,'readView','bag-2')).inventory.remainingMg,null)
    await noHorizontalScroll(page,'two bags 390')
    if(browser.browserType().name()==='chromium')await page.screenshot({path:join(evidenceDir,'two-bags-final.png'),fullPage:true,caret:'initial'})
    await c.close()
  }catch(e){await c.ctx.close().catch(()=>{});throw e}
})

const engineFilter = process.env.BAG_PILOT_ENGINE
const runEngines = engineFilter ? engines.filter(([name]) => name === engineFilter) : engines
if (!runEngines.length) throw new Error('Unknown BAG_PILOT_ENGINE')
const filter = process.env.BAG_PILOT_CASE
const chosen = tests.filter(([name]) => !filter || name.includes(filter))
if (!chosen.length) throw new Error('Unknown BAG_PILOT_CASE')
const totalExpected = chosen.length * runEngines.length
const evidence = join(evidenceDir, 'lab-check.json')
const results = []
const engineStatus = {}

const writeReport = async complete => {
  const passed = results.filter(row => row.pass).length
  const failed = results.length - passed
  const ranEngines = Object.entries(engineStatus).filter(([, value]) => value.ran).length
  const success = complete && ranEngines === runEngines.length && results.length === totalExpected && passed === totalExpected
  const report = {
    origin, expected: totalExpected, executed: results.length, passed, failed,
    complete, success, engineStatus, results, engineFilter: engineFilter ?? null, caseFilter: filter ?? null,
  }
  await writeFile(evidence + '.tmp', JSON.stringify(report, null, 2))
  await rename(evidence + '.tmp', evidence)
  console.log(JSON.stringify({
    expected: totalExpected, executed: results.length, passed, failed, complete, success,
    engineStatus: Object.fromEntries(Object.entries(engineStatus).map(([name, value]) => [name, value.version ?? value.status])),
  }))
  return success
}

await writeFile(evidence, JSON.stringify({ expected: totalExpected, complete: false, success: false, results }, null, 2))

const server = spawn(process.execPath, ['server.mjs'], { cwd: here, stdio: ['ignore', 'pipe', 'inherit'] })
let completed = false
try {
  await new Promise((resolveReady, rejectReady) => {
    const timer = setTimeout(() => rejectReady(new Error('server did not start in time')), 10000)
    server.once('error', error => { clearTimeout(timer); rejectReady(error) })
    server.once('exit', code => { clearTimeout(timer); rejectReady(new Error(`server exited ${code}`)) })
    server.stdout.once('data', () => { clearTimeout(timer); resolveReady() })
  })

  for (const [engineName, engineType, options] of runEngines) {
    let browser
    try {
      browser = await engineType.launch({ headless: true, ...options })
      engineStatus[engineName] = { ran: true, version: browser.version() }
      for (const [name, fn] of chosen) {
        const started = Date.now()
        try {
          await fn(browser)
          results.push({ engine: engineName, case: name, pass: true, ms: Date.now() - started })
          console.log(engineName, name, 'PASS')
        } catch (error) {
          results.push({
            engine: engineName, case: name, pass: false, ms: Date.now() - started,
            error: error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error),
          })
          console.error(engineName, name, 'FAIL', error instanceof Error ? error.message : String(error))
        }
      }
    } catch (error) {
      engineStatus[engineName] = {
        ran: false, status: 'NOT RUN',
        error: error instanceof Error ? error.message : String(error),
      }
      console.error(engineName, 'NOT RUN', engineStatus[engineName].error)
      for (const [name] of chosen) {
        results.push({ engine: engineName, case: name, pass: false, notRun: true, error: engineStatus[engineName].error })
      }
    } finally {
      await browser?.close().catch(() => {})
    }
  }
  completed = true
} catch (error) {
  console.error('RUNNER FAILED', error)
  results.push({ engine: 'runner', case: 'setup', pass: false, error: String(error) })
} finally {
  server.kill()
  const success = await writeReport(completed)
  if (!success) process.exitCode = 1
}
