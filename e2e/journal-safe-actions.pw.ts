import { expect, test } from '@playwright/test'
import type { BrewLog } from '../src/types'

const journal = 'brewmate.logs.v1'
const deleted = 'brewmate.deleted.v1'
const measurements = 'brewmate.extraction-records.v1'
const common = { method: 'v60', doseG: 15, waterG: 250, tempC: 93, steps: [{ duration: 180, pourTo: 250 }], durationS: 180 } as const
const a: BrewLog = { ...common, steps: [...common.steps], id: 'a', title: 'QA чашка Rwanda', startedAt: 1, createdAt: 2 }
const b: BrewLog = { ...common, steps: [...common.steps], id: 'b', title: 'QA другая чашка', startedAt: 3, createdAt: 4 }
const rows = [a, b]
const sidecar = [{ version: 1, id: 'm-a', logId: 'a', cupAnchor: { createdAt: 2, startedAt: 1 }, measurement: {
  version: 1, selectedReadingIndex: 0, readings: [{ source: 'manual', instrument: 'other-refractometer', tdsPercent: 1.2, recordedAtMs: 123 }],
} }]
for (const width of [320, 390]) {
  test('empty journal opens recipes at ' + width, async ({ page, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.goto('/#/journal')
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    await page.getByRole('link', { name: 'Открыть рецепты →' }).click()
    await expect(page).toHaveURL(/#\/recipes$/)
    await expect(page.getByRole('heading', { name: 'Рецепты', exact: true })).toBeVisible()
    expect(await page.evaluate(key => localStorage.getItem(key), journal)).toBeNull()
  })
  test('delete cup confirmation cancel changes no bytes; accepted once at ' + width, async ({ page, context, request }) => {
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.addInitScript(({ journal, deleted, measurements, rows, sidecar }) => {
      if (localStorage.getItem('qa-safe-journal')) return
      localStorage.setItem(journal, JSON.stringify(rows))
      localStorage.setItem(deleted, JSON.stringify({ other: 99 }))
      localStorage.setItem(measurements, JSON.stringify(sidecar))
      localStorage.setItem('brewmate.recipes.v1', '[]')
      localStorage.setItem('qa-safe-journal', '1')
    }, { journal, deleted, measurements, rows, sidecar })
    await page.goto('/#/journal/a')
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    await expect(page.getByRole('heading', { name: a.title })).toBeVisible()
    const before = await page.evaluate(() => {
      const writes: string[] = []
      Object.assign(window, { __qaJournalWrites: writes })
      for (const method of ['setItem', 'removeItem', 'clear'] as const) {
        const original = Storage.prototype[method]
        Object.defineProperty(Storage.prototype, method, { configurable: true, value(this: Storage, ...args: string[]) {
          if (this === localStorage) writes.push(method + ':' + (args[0] ?? ''))
          return Reflect.apply(original, this, args)
        } })
      }
      return Object.fromEntries(Object.entries(localStorage))
    })
    const messages: string[] = []
    page.once('dialog', async dialog => { messages.push(dialog.type() + ':' + dialog.message()); await dialog.dismiss() })
    const button = page.getByRole('button', { name: 'Удалить запись', exact: true })
    await button.click()
    expect(messages).toEqual([expect.stringContaining('confirm:' )])
    expect(messages[0]).toContain(a.title)
    await expect(page).toHaveURL(/#\/journal\/a$/)
    const state = () => page.evaluate(() => ({
      bytes: Object.fromEntries(Object.entries(localStorage)),
      writes: (window as Window & { __qaJournalWrites: string[] }).__qaJournalWrites,
    }))
    expect(await state()).toEqual({ bytes: before, writes: [] })
    page.on('dialog', async dialog => { messages.push(dialog.type() + ':' + dialog.message()); await dialog.accept() })
    // Two synchronous taps are delivered before an async journal mutation settles.
    // They must not open two confirmations or write two deletion markers.
    await button.evaluate((el: HTMLButtonElement) => { el.click(); el.click() })
    await expect(page).toHaveURL(/#\/journal$/)
    const after = await state()
    expect(messages).toHaveLength(2)
    expect(messages[1]).toContain(a.title)
    expect(after.writes).toEqual(['setItem:' + deleted, 'setItem:' + journal])
    expect(JSON.parse(after.bytes[journal])).toEqual([b])
    const markers = JSON.parse(after.bytes[deleted])
    expect(markers).toEqual({ other: 99, a: expect.any(Number) })
    expect(markers.a).toBeGreaterThan(a.createdAt)
    expect(after.bytes[measurements]).toBe(before[measurements])
    const untouched = (bytes: Record<string,string>) => Object.fromEntries(Object.entries(bytes).filter(([k]) => k !== journal && k !== deleted))
    expect(untouched(after.bytes)).toEqual(untouched(before))
    await context.setOffline(false)
  })
}

for (const width of [320,390]) test(`journal bean selection updates roast date as one association ${width}`,async({page},testInfo)=>{
  const linked: BrewLog={...a,beanId:'bean-1',beanName:'Ethiopia Guji',beanRoastDate:'2026-12-01',notes:'Preserve notes',rating:4,
    provenance:{version:1,fields:{beanRoastDate:{kind:'user_selected',capturedAtMs:1,context:'bean_association'},notes:{kind:'user_reported',capturedAtMs:1}}}}
  const beans=[{id:'bean-1',name:'Ethiopia Guji',roastDate:'2026-12-01',createdAt:1},{id:'bean-2',name:'Kenya AA',roastDate:'2026-12-15',createdAt:2},{id:'bean-3',name:'No date',createdAt:3}]
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({linked,beans,b,journal})=>{
    if(localStorage.getItem('qa-roastdate-seeded'))return
    localStorage.setItem(journal,JSON.stringify([linked,b]))
    localStorage.setItem('brewmate.beans.v1',JSON.stringify(beans))
    localStorage.setItem('qa-roastdate-seeded','true')
  },{linked,beans,b,journal})
  await page.goto('/#/journal/a')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText('Детали заваривания',{exact:true}).click()
  const select=page.locator('#log-bean')
  await expect(select).toHaveValue('bean-1')
  const stored=()=>page.evaluate(key=>JSON.parse(localStorage.getItem(key)!) as BrewLog[],journal)
  await select.selectOption('bean-2')
  await expect.poll(async()=>{const c=(await stored()).find(c=>c.id==='a');return [c?.beanId,c?.beanName,c?.beanRoastDate]}).toEqual(['bean-2','Kenya AA','2026-12-15'])
  await page.screenshot({path:testInfo.outputPath('bean-dated.png')})
  expect((await stored()).find(c=>c.id==='a')?.provenance?.fields?.beanRoastDate).toMatchObject({kind:'user_selected',context:'bean_association'})
  await select.selectOption('bean-3')
  await expect.poll(async()=>{const c=(await stored()).find(c=>c.id==='a');return [c?.beanId,c?.beanName,c?.beanRoastDate]}).toEqual(['bean-3','No date',undefined])
  expect((await stored()).find(c=>c.id==='a')?.provenance?.fields?.beanRoastDate).toBeUndefined()
  await select.selectOption('bean-2')
  await expect.poll(async()=> (await stored()).find(c=>c.id==='a')?.beanRoastDate).toBe('2026-12-15')
  await select.selectOption('')
  await expect.poll(async()=>{const c=(await stored()).find(c=>c.id==='a');return [c?.beanId,c?.beanName,c?.beanRoastDate]}).toEqual([undefined,undefined,undefined])
  const persisted=await stored();const edited=persisted.find(c=>c.id==='a')!
  expect(edited.provenance?.fields?.beanRoastDate).toBeUndefined()
  expect(edited).toMatchObject({notes:linked.notes,rating:linked.rating,doseG:linked.doseG,waterG:linked.waterG,createdAt:linked.createdAt,startedAt:linked.startedAt})
  expect(persisted.find(c=>c.id==='b')).toEqual(b)
  expect(edited.provenance?.fields?.notes).toEqual(linked.provenance?.fields?.notes)
  await page.reload();await page.getByText('Детали заваривания',{exact:true}).click();await expect(select).toHaveValue('')
  expect((await stored()).find(c=>c.id==='a')?.beanRoastDate).toBeUndefined()
})
