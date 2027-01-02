import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const ledger = 'brewmate.bag-ledger.v1'
const logs = 'brewmate.logs.v1'
const measurements = 'brewmate.extraction-records.v1'
const app = 'brewmate-measurements-backup'
const lot = { id: 'bag-lot', name: 'Кения', origin: 'Кения', roastDate: '2026-10-10', notes: '', createdAt: 1 }
const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const water = { name: 'Профиль A', gh: 60, alkalinity: 30, tds: 100 }
const plan: Recipe = {
  id: 'bag-plan', title: 'V60 · пачка QA', method: 'v60', doseG: 15, waterG: 250, tempC: 93, createdAt: 1,
  beanId: lot.id, beanRoastDate: lot.roastDate, waterPlan: water, grind: { size: 'medium', grinder, setting: '24 клика' },
  steps: [{ duration: 45, pourTo: 45 }, { duration: 45, pourTo: 150 }, { duration: 90, pourTo: 250 }],
}
const opening = { kind: 'open', bag: 'A', bean: lot.id, initialMg: 200000 }
const confirmation = ({ id, createdAt, startedAt, beanId }: BrewLog) => ({
  kind: 'confirm', bag: 'A', revision: 0, actualMg: 14200, cup: { id, createdAt, startedAt, beanId },
})
const snapshot = (page: Page) => page.evaluate(() => Object.fromEntries(
  Object.keys(localStorage).map(key => [key, localStorage.getItem(key)!]),
))
const auditWrites = (page:Page) => page.evaluateHandle(() => {
    const writes: string[] = []
    const { setItem, removeItem, clear } = Storage.prototype
    Storage.prototype.setItem = function(k, v) { if (this === localStorage) writes.push(k); setItem.call(this, k, v) }
    Storage.prototype.removeItem = function(k) { if (this === localStorage) writes.push(k); removeItem.call(this, k) }
    Storage.prototype.clear = function() { if (this === localStorage) writes.push('clear'); clear.call(this) }
    return writes
  })
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
async function visit(page: Page, route: string) {
  await page.goto(route)
  const expected = process.env.VITE_BM_RECIPE_STUDY === '1' ? 'recipe32' : ''
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.recipeStudy ?? '')).toBe(expected)
  const notice = button(page, 'Понятно')
  if (await notice.isVisible()) await notice.click()
}

for (const width of [320, 390]) test(`V60 saved cup · explicit bag use and reopen · ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
  // Only the starting recipe and equipment are fixtures. The timer saves the cup.
  await page.addInitScript(({ plan, lot, water, grinder }) => {
    if (localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([plan]))
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1', JSON.stringify([{ ...water, id: 'a' }]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder, calibration: {} }))
  }, { plan, lot, water, grinder })
  await visit(page, '/#/recipes')
  await page.getByText(plan.title, { exact: true }).click()
  await page.getByRole('combobox', { name: /Вода для этой чашки/ }).selectOption('profile:a')
  await page.clock.install()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await button(page, 'Старт').click()
  await page.clock.fastForward(180_000)
  await expect(page.getByRole('timer')).toHaveText('3:00')
  await page.getByRole('button', { name: /Записать в журнал/ }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const saved = await snapshot(page)
  expect(saved[ledger]).toBeUndefined()
  const cups = JSON.parse(saved[logs]) as BrewLog[]
  expect(cups).toHaveLength(1)
  expect(cups[0]).toMatchObject({ recipeId: plan.id, beanId: lot.id, doseG: 15, waterG: 250, durationS: 180,
    provenance: { fields: { durationS: { kind: 'timer' } } } })

  const disclosure = page.getByText('Измерения TDS и EY', { exact: true })
  if (await disclosure.isVisible()) await disclosure.click()
  const add = button(page, 'Добавить замер')
  if (await add.isVisible()) await add.click()
  await page.getByLabel('TDS напитка, %', { exact: true }).fill('1,3')
  await button(page, 'Сохранить замер').click()
  await expect(page.getByRole('status').filter({ hasText: 'Замер сохранён на устройстве' })).toBeVisible()
  const before = await snapshot(page)
  expect(before[measurements]).toBeTruthy()
  expect(before[logs]).toBe(saved[logs])
  expect(before[ledger]).toBeUndefined()

  const summary = page.locator('summary').filter({ hasText: 'Пачка кофе' })
  await summary.click()
  const use = button(page, 'Учесть расход')
  await expect(use).toHaveCount(0)
  await button(page, 'Добавить пачку').click()
  await page.getByLabel('Уникальная метка пачки').fill('A')
  await page.getByLabel('Масса до расхода, г').fill('200')
  await button(page, 'Сохранить пачку').click()
  await use.click()
  const dose = page.getByLabel('Фактический расход из пачки, г')
  await expect(dose).toHaveValue('')
  await dose.fill('16')
  await button(page, 'Отмена').click()
  expect(await snapshot(page)).toEqual({ ...before, [ledger]: JSON.stringify([opening]) })
  await use.click()
  await expect(dose).toHaveValue('')
  await dose.fill('14,2')
  await button(page, 'Подтвердить расход').click()
  await expect(page.getByText('Остаток 185.8 г', { exact: true })).toBeVisible()
  const after = await snapshot(page)
  expect(JSON.parse(after[ledger])).toEqual([opening, confirmation(cups[0])])
  expect(after).toEqual({ ...before, [ledger]: expect.any(String) })

  await page.clock.resume()
  await page.reload()
  await summary.click()
  await page.getByLabel('Физическая пачка').selectOption('A')
  await expect(page.getByText(/Расход уже учтён/)).toBeVisible()
  await expect(use).toHaveCount(0)
  expect(await snapshot(page)).toMatchObject({ [ledger]: after[ledger], [logs]: before[logs], [measurements]: before[measurements] })
})

test('Settings · V4 restores physical consumption and rejects a legacy cup replacement before writes', async ({ page }, info) => {
  const cup: BrewLog = { id: 'cup-a', title: 'Кения', method: 'v60', beanId: lot.id, doseG: 15, waterG: 250,
    tempC: 93, steps: [], durationS: 180, startedAt: 1000, createdAt: 181000, updatedAt: 181000 }
  const records = {
    [logs]: JSON.stringify([cup]),
    [ledger]: JSON.stringify([opening, confirmation(cup)]),
    [measurements]: JSON.stringify([{ id: 'm', logId: cup.id, version: 1, cupAnchor: { createdAt: cup.createdAt,
      startedAt: cup.startedAt }, measurement: { version: 9, opaque: [4] } }]),
  }
  await visit(page, '/#/settings')
  const region = page.getByRole('region', { name: 'Резервная копия' })
  await expect(region).toBeVisible()
  await page.evaluate(seed => { for (const [k, v] of Object.entries(seed)) localStorage.setItem(k, v) }, records)
  const pending = page.waitForEvent('download')
  await button(page, 'Скачать копию').click()
  const path = info.outputPath('inventory.json')
  await (await pending).saveAs(path)
  const file = JSON.parse(await readFile(path, 'utf8'))
  expect(file).toMatchObject({ app, version: 4, ledger: records[ledger] })
  await page.evaluate(keys => keys.forEach(key => localStorage.removeItem(key)), Object.keys(records))
  await page.reload()
  const input = region.locator('input[type=file]')
  const status = region.getByRole('status')
  await input.setInputFiles(path)
  await expect(status).toContainText('Импорт завершён')
  const restored = await snapshot(page)
  expect(restored).toMatchObject(records)

  // Same timestamps, newer edit. The existing timestamp collision guard alone cannot catch this.
  const legacy = { app, version: 1, data: { app: 'brewmate', version: 1, recipes: [],
    logs: [{ ...cup, updatedAt: cup.updatedAt! + 1, beanId: 'different-lot' }] } }
  const audit = await auditWrites(page)
  await input.setInputFiles({ name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(legacy)) })
  await expect(status).toContainText('История пачек повреждена или несовместима')
  expect(await audit.jsonValue()).toEqual([])
  expect(await snapshot(page)).toEqual(restored)
})

for (const width of [320, 390]) test(`espresso · explicit bag use · ${width}`, async ({ page }, info) => {
  await page.setViewportSize({width,height:650})
  const shots = 'brewmate.espresso-shots.v1'
  const cup = { id:'filter',title:'Кения',method:'v60',beanId:lot.id,doseG:15,waterG:250,tempC:93,steps:[],durationS:180,startedAt:1000,createdAt:181000 }
  await page.addInitScript(({lot,cup,logs})=>{
    if(localStorage.getItem(logs)) return
    localStorage.setItem(logs,JSON.stringify([cup]))
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
  },{lot,cup,logs})
  await visit(page,'/#/journal/filter')
  await page.locator('summary').filter({hasText:'Пачка кофе'}).click()
  for(const [label,g] of [['A','200'],['B','10']]){
    await button(page,'Добавить пачку').click()
    await page.getByLabel('Уникальная метка пачки').fill(label)
    await page.getByLabel('Масса до расхода, г').fill(g)
    await button(page,'Сохранить пачку').click()
    await expect(page.getByText('Пачка добавлена. Расход не списан.')).toBeVisible()
  }
  const before=await snapshot(page)
  await visit(page,'/#/lab/espresso')
  await page.getByText('Условия шота',{exact:true}).click()
  await page.getByLabel('Лот зерна').selectOption(lot.id)
  await page.getByLabel('Фактическая доза, г').fill('18,2')
  await page.getByLabel('Масса напитка, г',{exact:true}).fill('36')
  await page.getByLabel('Цель',{exact:true}).selectOption('keep')
  await button(page,'Разобрать чашку').click()
  await button(page,'Сохранить исходную чашку').click()
  await button(page,'Открыть журнал').click()
  const journal=page.locator('.espresso-journal')
  await journal.locator('summary').first().click()
  const saved=await snapshot(page)
  expect(saved[ledger]).toBe(before[ledger])
  expect(JSON.parse(saved[shots]).shots[0]).toMatchObject({doseG:18.2,context:{lot:{id:lot.id}}})
  const bag=journal.getByRole('button',{name:'Пачка кофе'})
  await expect(bag).toHaveCount(1)
  await bag.click()
  const choose=journal.getByLabel('Физическая пачка')
  const use=button(page,'Учесть расход'), confirm=button(page,'Подтвердить расход')
  await expect(use).toHaveCount(0)
  await choose.selectOption('B')
  await use.click()
  await expect(confirm).toBeDisabled()
  await button(page,'Отмена').click()
  await choose.selectOption('A')
  await use.click()
  await button(page,'Отмена').click()
  expect(await snapshot(page)).toEqual(saved)
  const stale=await page.context().newPage()
  await visit(stale,'/#/journal')
  const other=stale.locator('.espresso-journal')
  await other.locator('summary').first().click()
  await other.getByRole('button',{name:'Пачка кофе'}).click()
  await other.getByLabel('Физическая пачка').selectOption('A')
  await button(stale,'Учесть расход').click()
  await use.click()
  await expect(journal).toContainText('18.2 г из этой пачки')
  await confirm.click()
  await expect(journal).toContainText('Остаток 181.8 г')
  const charged=await snapshot(page)
  expect(charged).toEqual({...saved,[ledger]:charged[ledger]})
  const shot=JSON.parse(saved[shots]).shots[0]
  expect(JSON.parse(charged[ledger])).toEqual([...JSON.parse(saved[ledger]),{
    kind:'espresso',bag:'A',revision:0,shotId:shot.id,recordedAt:shot.recordedAt,bean:lot.id,lotCreatedAt:1,actualMg:18200,
  }])
  await button(stale,'Подтвердить расход').click()
  await expect(other).toContainText('Пачка изменилась')
  await stale.close()
  await page.reload()
  await journal.locator('summary').first().click()
  await bag.click()
  await choose.selectOption('B')
  await expect(use).toHaveCount(0)
  await expect(journal).toContainText('Остаток 10 г')
  expect((await snapshot(page))[ledger]).toBe(charged[ledger])
  if(width!==320)return
  await visit(page,'/#/settings')
  const pending=page.waitForEvent('download')
  await button(page,'Скачать копию').click()
  const path=info.outputPath('shot-bag.json')
  await (await pending).saveAs(path)
  const file=JSON.parse(await readFile(path,'utf8'))
  expect(file).toMatchObject({app,version:6,ledger:charged[ledger],espressoShots:saved[shots]})
  await page.evaluate(keys=>keys.forEach(k=>localStorage.removeItem(k)),[shots,ledger])
  await page.reload()
  const region=page.getByRole('region',{name:'Резервная копия'})
  const input=region.locator('input[type=file]')
  // Simulate quota exhaustion on the last key only. The source must survive
  // and retrying this exact file must not rewrite it or duplicate the charge.
  await page.evaluate(key=>{
    const set=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){
      if(this===localStorage&&k===key){
        Storage.prototype.setItem=set
        throw new DOMException('Synthetic quota failure','QuotaExceededError')
      }
      set.call(this,k,v)
    }
  },ledger)
  await input.setInputFiles(path)
  const status=region.getByRole('status')
  await expect(status).toContainText('Импорт частичный')
  await expect(status).toContainText('история пачек не подтверждена')
  await expect(status).toContainText('повторите импорт')
  const partial=await snapshot(page)
  expect(partial[shots]).toBe(saved[shots])
  expect(partial[ledger]).toBeUndefined()
  const retry=await auditWrites(page)
  await input.setInputFiles(path)
  await expect(region.getByRole('status')).toContainText('Импорт завершён')
  const restored=await snapshot(page)
  expect((await retry.jsonValue()).filter(k=>k===shots||k===ledger)).toEqual([ledger])
  expect(restored).toMatchObject({[shots]:saved[shots],[ledger]:charged[ledger]})
  const audit=await auditWrites(page)
  file.ledger=file.ledger.replace('"initialMg":200000','"initialMg":220000')
  await input.setInputFiles({name:'fork.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(file))})
  await expect(region.getByRole('status')).toContainText('История пачек повреждена или несовместима')
  expect(await snapshot(page)).toEqual(restored)
  expect(await audit.jsonValue()).toEqual([])
})

test('espresso · no lot means no bag assignment',async({page})=>{
  await visit(page,'/#/lab/espresso')
  await page.getByLabel('Фактическая доза, г').fill('17')
  await page.getByLabel('Масса напитка, г',{exact:true}).fill('35')
  await page.getByLabel('Цель',{exact:true}).selectOption('keep')
  await button(page,'Разобрать чашку').click()
  await button(page,'Сохранить исходную чашку').click()
  await button(page,'Открыть журнал').click()
  await page.locator('.espresso-journal summary').first().click()
  await expect(button(page,'Пачка кофе')).toHaveCount(0)
  expect((await snapshot(page))[ledger]).toBeUndefined()
})
