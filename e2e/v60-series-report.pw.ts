import { expect, test } from '@playwright/test'
import type { Page } from '@playwright/test'
import type { BrewLog } from '../src/types'

const bean = { id: 'lot', name: 'Руанда Киву', origin: 'Руанда', variety: 'Бурбон', process: 'washed', roastDate: '2026-05-22', createdAt: 1 }
const water = { name: 'Фильтр', gh: 64, alkalinity: 38, tds: 105 }
const grind = {
  size: 'medium_fine' as const, setting: '24 клика',
  grinder: { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' },
}
function cup(day: number, changes: Partial<BrewLog> = {}): BrewLog {
  const startedAt = Date.UTC(2026, 5, day, 9)
  return {
    id: 'cup-' + day, recipeId: 'plan-' + day, method: 'v60', title: 'Чашка ' + day, startedAt, createdAt: startedAt + 180_000,
    beanId: bean.id, beanName: bean.name, beanRoastDate: bean.roastDate, waterSnapshot: water,
    grind, doseG: 15, tempC: 93, waterG: 240, durationS: 180,
    steps: [{ duration: 30, pourTo: 45, note: 'Смачивание' }, { duration: 150, pourTo: 240 }],
    ...changes,
  }
}
const at = Date.UTC(2026, 5, 2)
const reported = { kind: 'user_reported' as const, capturedAtMs: at }
const rated = { rating: 4, taste: 'balanced' as const, provenance: { version: 1 as const, fields: { rating: reported, taste: reported } } }

async function seed(page: Page, cups: BrewLog[], verdicts: (string | null)[]) {
  await page.goto('/#/')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  await page.evaluate(({ cups, verdicts, bean }) => {
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('brewmate.logs.v1', JSON.stringify(cups))
    cups.forEach((row, i) => {
      if (verdicts[i]) localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([row.id, row.createdAt]), verdicts[i]!)
      if (i) localStorage.setItem('brewmate.trial-source.v1.' + row.recipeId, JSON.stringify([cups[0].id, cups[0].createdAt]))
    })
    const second = cups[1]
    localStorage.setItem('brewmate.extraction-records.v1', JSON.stringify([{
      version: 1, id: 'm1', logId: second.id, cupAnchor: { createdAt: second.createdAt, startedAt: second.startedAt },
      measurement: {
        version: 1, selectedReadingIndex: 0,
        readings: [{ tdsPercent: 1.38, source: 'manual', instrument: 'other-refractometer', recordedAtMs: 1 }],
        actualDryDose: { grams: 15.8, source: 'user_reported', recordedAtMs: 1 },
        beverageMass: { grams: 205, source: 'user_reported', recordedAtMs: 1 },
      },
    }, {
      version: 1, id: 'm2', logId: second.id, cupAnchor: { createdAt: second.createdAt, startedAt: second.startedAt },
      measurement: { version: 1, selectedReadingIndex: 0, readings: [{ tdsPercent: 1.5, source: 'manual', instrument: 'other-refractometer', recordedAtMs: 2 }] },
    }]))
  }, { cups, verdicts, bean })
}

async function openReport(page: Page) {
  await page.goto('/#/journal/cup-1')
  await page.reload()
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.locator('summary').filter({ hasText: 'Серия V60' }).click()
  await page.getByRole('button', { name: 'Отчёт для печати · PDF' }).click()
}

const variants = [
  { width: 320, height: 568, scheme: 'light' }, { width: 390, height: 844, scheme: 'dark' },
] as const

for (const { width, height, scheme } of variants) {
  test(`offline V60 series report at ${width}px, ${scheme} screen and light paper`, async ({ page, context, request, browserName }, info) => {
    test.setTimeout(60_000)
    expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
    await page.setViewportSize({ width, height })
    await page.emulateMedia({ colorScheme: scheme })
    const cups = [
      cup(1), cup(2, { doseG: 15.8, ...rated, notes: 'Слаще, чем в первой чашке.' }),
      cup(3, { doseG: 15.8, durationS: 0 }), cup(4), cup(5, { waterSnapshot: undefined }), cup(6, { tempC: 95 }),
    ]
    await seed(page, cups, ['Доработать', 'Повторить', 'Повторить', 'Доработать', 'Повторить', 'Повторить'])
    const stored = () => page.evaluate(() => JSON.stringify(Object.entries(localStorage).sort()))
    await context.setOffline(true)
    await openReport(page)
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)

    const report = page.getByRole('main').filter({ hasText: 'Протокол серии V60' })
    await expect(report.getByRole('heading', { level: 1, name: bean.name })).toBeFocused()
    await expect(report).toContainText('4 из 6')
    await expect(report).toContainText('Предпочтение по отметкам: 15,8 г')
    await expect(report).toContainText('Исключение 1: Не указана вода')
    await expect(report).toContainText('Исключение 2: Изменилась температура')
    await expect(report).toContainText('1,38 % · введено вручную')
    const measured = report.locator('.v60-report-cup').filter({ hasText: 'Слаще, чем в первой чашке.' })
    const measurements = measured.locator('.v60-report-measurement')
    await expect(measurements).toHaveCount(2)
    await expect(measurements.nth(0)).toContainText('17,91 % · расчёт')
    await expect(measurements.nth(0)).toContainText('15,8 г · со слов пользователя')
    await expect(measurements.nth(0)).toContainText('205 г · со слов пользователя')
    await expect(measurements.nth(1)).toContainText('1,5 % · введено вручную')
    await expect(measurements.nth(1)).toContainText('не рассчитан')
    await expect(measurements.nth(1)).not.toContainText('17,91')
    await expect(report).toContainText('Слепой протокол не подтверждён')
    await expect(report).toContainText('не измерено')
    await expect(report).toContainText('TDS и фактические массы не записаны; EY не рассчитан.')
    const before = await stored()
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)
    expect(await overflow()).toBeLessThanOrEqual(0)
    // A header word broken across lines still fits the page width, so check the cells themselves.
    expect(await report.locator('th').evaluateAll(cells =>
      cells.filter(cell => cell.scrollWidth > cell.clientWidth).map(cell => cell.textContent))).toEqual([])
    await page.screenshot({ path: info.outputPath(`screen-${width}-${scheme}.png`) })
    await report.getByRole('table', { name: 'Решения по вариантам' })
      .screenshot({ path: info.outputPath(`table-${width}-${scheme}.png`) })
    await page.screenshot({ path: info.outputPath(`screen-${width}-${scheme}-full.png`), fullPage: true })

    await page.emulateMedia({ media: 'print', colorScheme: scheme })
    await expect(page.locator('#root')).toBeHidden()
    await expect(report.getByRole('button', { name: 'Печать / PDF' })).toBeHidden()
    expect(await report.evaluate(el => [getComputedStyle(el).backgroundColor, getComputedStyle(el).color]))
      .toEqual(['rgb(255, 255, 255)', 'rgb(17, 17, 17)'])
    if (browserName === 'chromium') await page.pdf({ path: info.outputPath(`report-${width}-${scheme}.pdf`), preferCSSPageSize: true, printBackground: true })
    await page.emulateMedia({ media: 'screen', colorScheme: scheme })

    await page.keyboard.press('Escape')
    await expect(report).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'Отчёт для печати · PDF' })).toBeFocused()
    await expect(page).toHaveURL(/#\/journal\/cup-1$/)
    expect(await stored()).toBe(before)
  })
}

test('V60 series report names no winner on a single variant', async ({ page, request }, info) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.setViewportSize({ width: 390, height: 844 })
  await seed(page, [cup(1), cup(2)], ['Повторить', 'Повторить'])
  await openReport(page)
  const report = page.getByRole('main').filter({ hasText: 'Протокол серии V60' })
  await expect(report).toContainText('Победитель не определён')
  await expect(report).toContainText('относятся к одному варианту')
  await page.screenshot({ path: info.outputPath('no-winner-390.png') })
})


test('many comparable variants stay readable at 320px and on paper', async ({ page, request, browserName }, info) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  await page.setViewportSize({ width: 320, height: 568 })
  const cups = [cup(1), ...Array.from({ length: 7 }, (_, i) => cup(i + 2, { doseG: 15 + (i + 1) / 10 }))]
  await seed(page, cups, cups.map(() => 'Повторить'))
  await openReport(page)
  const report = page.getByRole('main').filter({ hasText: 'Протокол серии V60' })
  await expect(report.getByRole('table', { name: /Решения по вариантам/ })).toHaveCount(4)
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  await expect(report).toContainText('Победитель не определён')
  await page.emulateMedia({ media: 'print' })
  await expect(page.locator('#root')).toBeHidden()
  await expect(report.getByRole('table', { name: /Решения по вариантам/ })).toHaveCount(4)
  if (browserName === 'chromium') await page.pdf({path: info.outputPath('many-variants.pdf'), preferCSSPageSize: true})
  await page.emulateMedia({ media: 'screen' })
  await report.getByRole('button', { name: '← К чашке' }).click()
  await expect(page).toHaveURL(/#\/journal\/cup-1$/)
})

test('open V60 report follows another tab saving or invalidating the cup measurement', async ({page,context,request})=>{
  test.setTimeout(45_000)
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  const cups=[cup(1),cup(2,{doseG:15.8,...rated}),cup(3),cup(4,{doseG:15.8})]
  await seed(page,cups,['Доработать','Повторить','Доработать','Повторить'])
  await openReport(page)
  const report=page.getByRole('main').filter({hasText:'Протокол серии V60'})
  await expect(report).toContainText('4 из 4')
  await page.evaluate(()=>{
    const seen:string[]=[]
    Object.assign(window,{__qaEyEvents:seen,__qaEyPrints:0})
    window.addEventListener('storage',e=>{if(e.key)seen.push(e.key)})
    window.print=()=>{(window as Window&{__qaEyPrints:number}).__qaEyPrints++}
  })
  const logKey='brewmate.logs.v1',measureKey='brewmate.extraction-records.v1'
  const original=await page.evaluate(key=>localStorage.getItem(key),logKey)
  const writer=await context.newPage()
  try{
    await writer.goto('/#/journal/cup-1')
    const notice=writer.getByRole('button',{name:'Понятно',exact:true})
    if(await notice.isVisible())await notice.click()
    const study=await writer.locator('html').getAttribute('data-recipe-study')==='recipe32'
    const panel=writer.getByRole('region',{name:study?'Замер TDS и EY':'Экстракция',exact:true})
    if(study){
      await panel.getByRole('button',{name:'Добавить замер',exact:true}).click()
    }else{
      const disclosure=writer.locator('summary').filter({hasText:/^Измерения TDS и EY$/})
      if(!await disclosure.evaluate(el=>el.parentElement?.hasAttribute('open')))await disclosure.click()
    }
    await context.setOffline(true)
    await panel.getByLabel('TDS напитка, %',{exact:true}).fill('1,2')
    await panel.getByText(/^Рассчитать EY/).click()
    await panel.getByLabel('Масса напитка без тары, г (необязательно)',{exact:true}).fill('250')
    await panel.getByRole('checkbox',{name:'Я использовал 15 г кофе'}).check()
    await panel.getByRole('button',{name:'Сохранить замер',exact:true}).click()
    await expect(panel.getByText('Замер сохранён на устройстве.',{exact:true})).toBeVisible()
    await expect.poll(()=>page.evaluate(key=>(window as Window&{__qaEyEvents:string[]}).__qaEyEvents.includes(key),measureKey)).toBe(true)
    expect(await page.evaluate(key=>localStorage.getItem(key),logKey)).toBe(original)
    await expect(report).toContainText('1,2 % · введено вручную')
    await expect(report).toContainText('20 % · расчёт')
    await expect(report).toContainText('Предпочтение по отметкам: 15,8 г')
    await expect(report.locator('.v60-report-cup').nth(0).locator('dl').filter({hasText:'Решение'})).toHaveText(/РешениеДоработать/)
    await report.getByRole('button',{name:'Печать / PDF',exact:true}).click()
    expect(await page.evaluate(()=>(window as Window&{__qaEyPrints:number}).__qaEyPrints)).toBe(1)
    await page.evaluate(()=>(window as Window&{__qaEyPrints:number}).__qaEyPrints=0)
    const saved=await page.evaluate(key=>localStorage.getItem(key),measureKey)
    expect(JSON.parse(saved ?? '[]')).toContainEqual(expect.objectContaining({
      logId:cups[0].id, measurement:expect.objectContaining({
        actualDryDose:expect.objectContaining({grams:15,source:'user_reported'}),
      }),
    }))
    // Synthetic invalidation of sidecar in another tab, then exact restore:
    // no stale numeric result while malformed or absent.
    await writer.evaluate(key=>localStorage.setItem(key,'{broken'),measureKey)
    await expect(report).not.toContainText('20 % · расчёт')
    await expect(report).toContainText('не прочитано')
    await writer.evaluate(({key,saved})=>localStorage.setItem(key,saved!),{key:measureKey,saved})
    await expect(report).toContainText('20 % · расчёт')
    await writer.evaluate(key=>localStorage.removeItem(key),measureKey)
    await expect(report).not.toContainText('20 % · расчёт')
    await writer.evaluate(({key,saved})=>localStorage.setItem(key,saved!),{key:measureKey,saved})
    await expect(report).toContainText('20 % · расчёт')
    expect(await page.evaluate(key=>localStorage.getItem(key),logKey)).toBe(original)
    // Same-document synthetic raw update cannot emit a native storage event.
    // The print control must still recheck its rendered measurement witness.
    await page.evaluate(key=>localStorage.setItem(key,'{broken'),measureKey)
    await report.getByRole('button',{name:'Печать / PDF',exact:true}).click()
    expect(await page.evaluate(()=>(window as Window&{__qaEyPrints:number}).__qaEyPrints)).toBe(0)
    await expect(report).not.toContainText('20 % · расчёт')
    await expect(report).toContainText('не прочитано')
    await writer.evaluate(({key,saved})=>localStorage.setItem(key,saved!),{key:measureKey,saved})
    await expect(report).toContainText('20 % · расчёт')
    writer.once('dialog', dialog => dialog.accept())
    await writer.getByRole('button',{name:'Удалить запись',exact:true}).click()
    await expect(writer).toHaveURL(/#\/journal$/)
    await expect(report).not.toContainText('20 % · расчёт')
    await expect(report).toContainText('Сохранённая чашка изменилась или удалена')
    await expect(report.getByRole('alert')).toContainText('Журнал изменился')
    await expect(report.getByRole('button',{name:'Печать / PDF',exact:true})).toBeDisabled()
    expect(await page.evaluate(key=>localStorage.getItem(key),measureKey)).toBe(saved)
  }finally{await writer.close()}
})

test('open V60 report blocks inconsistent decision-only changes and reopens with new conclusion', async ({page,context,request}) => {
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  const cups = [cup(1),cup(2,{doseG:15.8}),cup(3),cup(4,{doseG:15.8})]
  await seed(page,cups,['Доработать','Повторить','Доработать','Повторить'])
  await openReport(page)
  const report = page.getByRole('main').filter({hasText:'Протокол серии V60'})
  const print = report.getByRole('button',{name:'Печать / PDF',exact:true})
  await expect(report).toContainText('Предпочтение по отметкам: 15,8 г')
  const writer = await context.newPage()
  try {
    const original = await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))
    await writer.goto('/#/journal/cup-2')
    const notice = writer.getByRole('button',{name:'Понятно',exact:true})
    if(await notice.isVisible()) await notice.click()
    const assessment = writer.getByRole('region',{name:'Быстрая оценка'})
    if(await writer.locator('html').getAttribute('data-recipe-study')==='recipe32'){
      const record = assessment.locator('details.guided-stored-decision')
      if(!await record.evaluate(el=>el.hasAttribute('open'))) await record.locator(':scope > summary').click()
    }
    const reject = assessment.getByRole('group',{name:'Отметка для чашки',exact:true})
      .getByRole('button',{name:'Не повторять',exact:true})
    await reject.click()
    await expect(reject).toHaveAttribute('aria-pressed','true')
    expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(original)
    // Decision-only change must invalidate without relying on another storage event.
    await expect(print).toBeDisabled({timeout:4000})
    await expect(report.getByRole('alert')).toContainText('Журнал изменился')
    // Sidecar refresh must not mix a new verdict with the old conclusion.
    await writer.evaluate(() => localStorage.setItem('brewmate.extraction-records.v1','[]'))
    await expect(report).toContainText('Предпочтение по отметкам: 15,8 г')
    await expect(report.locator('.v60-report-cup').nth(1).locator('dl').filter({hasText:'Решение'})).toHaveText(/РешениеПовторить/)
    await report.getByRole('button',{name:'← К чашке'}).click()
    await page.getByRole('button',{name:'Отчёт для печати · PDF'}).click()
    await expect(print).toBeEnabled()
    await expect(report).toContainText('Победитель не определён')
    await expect(report.locator('.v60-report-cup').nth(1).locator('dl').filter({hasText:'Решение'})).toHaveText(/РешениеНе повторять/)
  } finally {await writer.close()}
})

test('reopened V60 report reads current journal rather than stale App history',async ({page,context,request}) => {
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  const cups=[cup(1),cup(2,{doseG:15.8}),cup(3),cup(4,{doseG:15.8,notes:'Старая отметка'})]
  await seed(page,cups,['Доработать','Повторить','Доработать','Повторить'])
  await openReport(page)
  const report=page.getByRole('main').filter({hasText:'Протокол серии V60'})
  const print=report.getByRole('button',{name:'Печать / PDF',exact:true})
  await expect(report).toContainText('4 из 4')
  const writer=await context.newPage()
  try {
    await writer.goto('/#/journal/cup-4')
    const notice=writer.getByRole('button',{name:'Понятно',exact:true})
    if(await notice.isVisible())await notice.click()
    writer.once('dialog', dialog => dialog.accept())
    await writer.getByRole('button',{name:'Удалить запись',exact:true}).click()
    await expect(writer).toHaveURL(/#\/journal$/)
    await expect(print).toBeDisabled()
    await report.getByRole('button',{name:'← К чашке'}).click()
    await page.getByRole('button',{name:'Отчёт для печати · PDF'}).click()
    await expect(print).toBeEnabled()
    await expect(report).toContainText('3 из 3',{timeout:4000})
    await expect(report).not.toContainText('Старая отметка')
    await expect(report).toContainText('Победитель не определён')
  } finally {await writer.close()}
})

test('V60 report print rechecks same-document cleared decision without storage notification',async({page,request})=>{
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  const cups=[cup(1),cup(2,{doseG:15.8}),cup(3),cup(4,{doseG:15.8})]
  await seed(page,cups,['Доработать','Повторить','Доработать','Повторить'])
  await openReport(page)
  const report=page.getByRole('main').filter({hasText:'Протокол серии V60'})
  const print=report.getByRole('button',{name:'Печать / PDF',exact:true})
  await expect(report).toContainText('Предпочтение по отметкам: 15,8 г')
  await page.evaluate(row=>{
    const win=window as Window&{__qaEyPrints:number}
    win.__qaEyPrints=0
    window.print=()=>{win.__qaEyPrints++}
    localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([row.id,row.createdAt]),'__brewmate_cleared__')
  },cups[1])
  await expect(print).toBeEnabled()
  await print.click()
  expect(await page.evaluate(()=>(window as Window&{__qaEyPrints:number}).__qaEyPrints)).toBe(0)
  await expect(print).toBeDisabled()
  await expect(report).toContainText('Предпочтение по отметкам: 15,8 г')
  await report.getByRole('button',{name:'← К чашке'}).click()
  await page.getByRole('button',{name:'Отчёт для печати · PDF'}).click()
  await expect(print).toBeEnabled()
  await expect(report).toContainText('Исключение 1: Нет вердикта')
  await expect(report.locator('.v60-report-cup').filter({hasText:'Исключение 1'})).toContainText('нет вердикта')
  await expect(report).toContainText('Победитель не определён')
  await print.click()
  expect(await page.evaluate(()=>(window as Window&{__qaEyPrints:number}).__qaEyPrints)).toBe(1)
})

test('V60 report invalidates changed trial-source link and rebuilds membership without reload',async({page,context,request})=>{
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  const cups=[cup(1),cup(2,{doseG:15.8}),cup(3),cup(4,{doseG:15.8})]
  await seed(page,cups,['Доработать','Повторить','Доработать','Повторить'])
  await openReport(page)
  const report=page.getByRole('main').filter({hasText:'Протокол серии V60'})
  const print=report.getByRole('button',{name:'Печать / PDF',exact:true})
  const writer=await context.newPage()
  try {
    await writer.goto('/#/journal/cup-4')
    await writer.evaluate(recipeId=>localStorage.removeItem('brewmate.trial-source.v1.'+recipeId),cups[3].recipeId)
    await expect(print).toBeDisabled()
    await report.getByRole('button',{name:'← К чашке'}).click()
    await page.getByRole('button',{name:'Отчёт для печати · PDF'}).click()
    await expect(print).toBeEnabled()
    await expect(report).toContainText('3 из 3')
    await expect(report).toContainText('Победитель не определён')
  } finally {await writer.close()}
})

test('V60 report reopened after another tab changes stored dose shows the fresh groups',async({page,context,request})=>{
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  const cups=[cup(1,{notes:'Старая доза'}),cup(2,{doseG:15.8}),cup(3),cup(4,{doseG:15.8})]
  await seed(page,cups,['Доработать','Повторить','Доработать','Повторить'])
  await openReport(page)
  const report=page.getByRole('main').filter({hasText:'Протокол серии V60'})
  const print=report.getByRole('button',{name:'Печать / PDF',exact:true})
  await expect(report.getByRole('columnheader',{name:'15 г',exact:true})).toBeVisible()
  const writer=await context.newPage()
  try {
    await writer.goto('/#/journal/cup-1')
    // Synthetic raw external edit: saved plan dose is not editable in LogView.
    await writer.evaluate(()=>{
      const key='brewmate.logs.v1'
      const rows=JSON.parse(localStorage.getItem(key)!)
      rows.filter((row:BrewLog)=>row.id==='cup-1'||row.id==='cup-3').forEach((row:BrewLog)=>{
        row.doseG=16;row.notes='Новая доза'
      })
      localStorage.setItem(key,JSON.stringify(rows))
    })
    await expect(print).toBeDisabled()
    await report.getByRole('button',{name:'← К чашке'}).click()
    await page.getByRole('button',{name:'Отчёт для печати · PDF'}).click()
    await expect(print).toBeEnabled()
    await expect(report.getByRole('columnheader',{name:'16 г',exact:true})).toBeVisible()
    await expect(report.getByRole('columnheader',{name:'15 г',exact:true})).toHaveCount(0)
    await expect(report).not.toContainText('Старая доза')
    await expect(report.locator('.v60-report-cup').filter({hasText:'Новая доза'})).toHaveCount(2)
  } finally {await writer.close()}
})
