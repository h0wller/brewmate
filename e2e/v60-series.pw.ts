import { chromium, expect, test, webkit } from '@playwright/test'
import type { BrewLog } from '../src/types'

const bean = { id: 'lot', name: 'Руанда Киву', roastDate: '2026-05-22', createdAt: Date.UTC(2026, 4, 30) }
const water = { name: 'Фильтр', gh: 64, alkalinity: 38, tds: 105 }
const grind = {
  size: 'medium_fine' as const, setting: '24 клика',
  grinder: { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' },
}

function cup(day: number, title: string, changes: Partial<BrewLog> = {}): BrewLog {
  const startedAt = Date.UTC(2026, 5, day, 9)
  return {
    id: 'cup-' + day, recipeId: 'plan-' + day, method: 'v60', title, startedAt, createdAt: startedAt + 180_000,
    beanId: bean.id, beanName: bean.name, beanRoastDate: bean.roastDate, waterSnapshot: water,
    grind, doseG: 15.8, tempC: 93, waterG: 240, durationS: 180,
    steps: [{ duration: 30, pourTo: 45 }, { duration: 150, pourTo: 240 }],
    ...changes,
  }
}

test('linked V60 series counts comparable choices offline and reopens one idle plan', async ({ browserName, baseURL, request }, info) => {
  test.setTimeout(60_000)
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const width = info.project.use.viewport?.width === 390 ? 390 : 320
  const engine = browserName === 'webkit' ? webkit : chromium
  const launch = (offline: boolean) => engine.launchPersistentContext(info.outputPath('profile'), {
    baseURL, offline, isMobile: true, hasTouch: true, locale: 'ru-RU', timezoneId: 'UTC',
    viewport: { width, height: width === 320 ? 568 : 844 }, colorScheme: width === 320 ? 'light' : 'dark',
  })
  const cups = [
    cup(1, 'Первая чашка', { doseG: 15 }),
    cup(2, 'Проба с новой дозой'),
    cup(3, 'Повтор пробы'),
    cup(4, 'Проба при 95 °C', { tempC: 95 }),
    cup(5, 'Другая проба', { waterSnapshot: undefined }),
    cup(6, 'Утренняя чашка'),
  ]
  let context = await launch(false)
  try {
    let page = await context.newPage()
    await page.goto('/')
    await page.evaluate(async ({ cups, bean }) => {
      await navigator.serviceWorker.ready
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1', JSON.stringify(cups))
      cups.forEach((row, i) => {
        if (i !== 5) localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([row.id, row.createdAt]), i === 0 ? 'Доработать' : 'Повторить')
        if (!i) return
        const parent = i === 2 ? cups[1] : cups[0]
        const link = i === 2 ? [parent.id, parent.createdAt, 'repeat'] : [parent.id, parent.createdAt]
        localStorage.setItem('brewmate.trial-source.v1.' + row.recipeId, JSON.stringify(link))
      })
    }, { cups, bean })
    await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
    const sourceData = () => page.evaluate(() => Object.entries(localStorage)
      .filter(([key]) => key === 'brewmate.logs.v1' || key.startsWith('brewmate.decision.v1.') || key.startsWith('brewmate.trial-source.v1.plan-'))
      .sort())
    const before = await sourceData()
    await context.close()
    context = await launch(true)
    page = await context.newPage()
    await page.goto('/#/journal')
    expect(await page.evaluate(() => navigator.onLine)).toBe(false)
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    const shot = async (name: string) => {
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled' })
    }
    const summary = page.locator('summary').filter({ hasText: 'Серия V60' })
    const open = page.getByRole('button', { name: 'Открыть план на завтра' })
    const included = page.getByRole('list', { name: 'Сравнимые чашки' })
    const excluded = page.getByRole('list', { name: 'Исключены' })
    const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
    const trial = page.getByRole('button', { name: /^Проба с новой дозой/ })
    await trial.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
    await expect(trial).toBeInViewport()
    await expect(trial).toContainText('Серия V60 · Повторить')
    await shot('01-journal')
    await trial.click()
    await expect(summary).toContainText('Сравнимы 3 из 6')
    const entry = page.url()
    await summary.click()
    await expect(included.getByRole('listitem')).toHaveCount(3)
    await expect(included.getByRole('listitem').filter({ hasText: 'Доработать' })).toHaveCount(1)
    await expect(included.getByRole('listitem').filter({ hasText: 'Повторить' })).toHaveCount(2)
    await expect(excluded.getByRole('listitem')).toHaveCount(3)
    for (const reason of ['Изменилась температура', 'Не указана вода', 'Нет вердикта']) {
      await expect(excluded.getByText(reason, { exact: false })).toBeVisible()
    }
    await expect(summary.locator('..')).toContainText(/15,8 г.*2 из 2/s)
    for (const [target, name] of [[summary, '02-series'], [included, '03-included'], [excluded, '04-excluded']] as const) {
      await target.evaluate((el, first) => el.scrollIntoView({ block: first ? 'start' : 'center', behavior: 'instant' }), target === summary)
      await shot(name)
    }
    expect(await recipes()).toEqual([])
    await open.click()
    const idle = async () => {
      await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.getByText(/^Исходная чашка ·/)).toContainText(cups[2].title)
      await expect(page.getByRole('combobox', { name: /Вода для этой чашки/ })).toHaveValue('')
    }
    await idle()
    await shot('05-plan')
    await page.goto('/#/recipes')
    await page.getByRole('button', { name: 'В избранное', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Убрать из избранного' })).toBeVisible()
    const saved = await recipes()
    expect(saved).toMatchObject([{ favorite: true, doseG: 15.8, waterG: 240, tempC: 93, steps: cups[2].steps, beanId: bean.id, grind }])
    await page.goto(entry)
    await summary.click()
    await open.click()
    await idle()
    expect(page.url()).toContain(saved[0].id)
    expect(await recipes()).toEqual(saved)
    expect(await sourceData()).toEqual(before)

    // The recommended source is no longer the same after a verdict changes in another tab.
    await page.goto(entry)
    await summary.click()
    const other = await context.newPage()
    await other.goto('/#/journal/' + cups[2].id)
    const assessment = other.getByRole('region', { name: 'Быстрая оценка' })
    if (await page.locator('html').getAttribute('data-recipe-study') === 'recipe32') {
      const record = assessment.locator('details.guided-stored-decision')
      if (!await record.evaluate(el => el.hasAttribute('open'))) await record.locator(':scope > summary').click()
    }
    const improve = assessment.getByRole('group', { name: 'Отметка для чашки', exact: true })
      .getByRole('button', { name: 'Доработать', exact: true })
    await improve.click()
    await expect(improve).toHaveAttribute('aria-pressed', 'true')
    await other.close()
    await open.click()
    await expect(page.getByText(/Серия изменилась/)).toBeVisible()
    expect(await recipes()).toEqual(saved)
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual(cups)
  } finally { await context.close() }
})

test('conflicting V60 counts and shares leave both plans to the barista', async ({ page, request }, info) => {
  expect((await request.post('/__e2e/switch', { data: { version: 'v1' } })).ok()).toBe(true)
  const width = info.project.use.viewport?.width === 390 ? 390 : 320
  await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
  const cups = Array.from({ length: 21 }, (_, index) =>
    cup(index + 1, 'Чашка ' + (index + 1), { doseG: index === 20 ? 15.8 : 15 }))
  await page.goto('/')
  await page.evaluate(({ cups, bean }) => {
    localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
    localStorage.setItem('brewmate.logs.v1', JSON.stringify(cups))
    const source = JSON.stringify([cups[0].id, cups[0].createdAt])
    for (const [i, row] of cups.entries()) {
      if (i) localStorage.setItem('brewmate.trial-source.v1.' + row.recipeId, source)
      localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([row.id, row.createdAt]),
        [1, 2, 20].includes(i) ? 'Повторить' : 'Доработать')
    }
  }, { cups, bean })
  await page.reload()
  const entry = '/#/journal/cup-1'
  await page.goto(entry)
  const summary = page.locator('summary').filter({ hasText: 'Серия V60' })
  const panel = summary.locator('..')
  const recipes = () => page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]'))
  await summary.click()
  await expect(panel).toContainText('15 г · «Повторить» — 2 из 20')
  await expect(panel).toContainText('15,8 г · «Повторить» — 1 из 1')
  await expect(panel).toContainText('Выберите план для проверки')
  await expect(panel.getByText('Открыть план на завтра')).toHaveCount(0)
  // Two plan choices plus the printable report.
  await expect(panel.getByRole('button')).toHaveCount(3)
  await expect(panel.getByRole('button', { name: /^Открыть план · / })).toHaveCount(2)
  await summary.evaluate(el => el.scrollIntoView({ block: 'start', behavior: 'instant' }))
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await page.screenshot({ path: info.outputPath('conflict.png'), animations: 'disabled' })
  expect(await recipes()).toEqual([])
  for (const [label, selected] of [['15 г', cups[2]], ['15,8 г', cups[20]]] as const) {
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!page.url().endsWith(entry)) {
        await page.goto(entry)
        await summary.click()
      }
      await panel.getByRole('button', { name: 'Открыть план · ' + label, exact: true }).click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.getByRole('button', { name: 'Старт', exact: true })).toBeEnabled()
      await expect(page.getByText(/^Исходная чашка ·/)).toContainText(selected.title)
      const saved = await recipes()
      expect(saved).toHaveLength(selected === cups[2] ? 1 : 2)
      expect(saved[0].doseG).toBe(selected.doseG)
      expect(page.url()).toContain(saved[0].id)
    }
  }
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('brewmate.logs.v1')!))).toEqual(cups)
})

test('mixed verdicts show no preferred plan and EY identifies unconfirmed planned dose', async ({context,page,request})=>{
  expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)
  const cups=[cup(1,'Исходная',{doseG:15}),cup(2,'Понравилась'),cup(3,'Не понравилась')]
  await context.addInitScript(({cups,bean})=>{
    if(localStorage.getItem('qa-mixed-seed'))return
    localStorage.setItem('qa-mixed-seed','1');localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]));localStorage.setItem('brewmate.logs.v1',JSON.stringify(cups))
    cups.forEach((row,i)=>{localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([row.id,row.createdAt]),['Доработать','Повторить','Не повторять'][i]);if(i)localStorage.setItem('brewmate.trial-source.v1.'+row.recipeId,JSON.stringify([cups[0].id,cups[0].createdAt]))})
  },{cups,bean})
  await page.goto('/#/journal/'+cups[0].id)
  await page.locator('summary').filter({hasText:'Серия V60'}).click()
  await expect(page.getByText('Отметки одного варианта противоречивы. Предпочтительный план не определён. Выберите план для проверки.')).toBeVisible()
  await expect(page.getByRole('button',{name:'Открыть план на завтра'})).toHaveCount(0)
  await expect(page.getByText(/«Не повторять» — 1/)).toBeVisible()
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  const panel=page.getByRole('region',{name:study?'Замер TDS и EY':'Экстракция',exact:true})
  if(study)await panel.getByRole('button',{name:'Добавить замер',exact:true}).click()
  else await page.getByText('Измерения TDS и EY',{exact:true}).click()
  await expect(page.getByText('Рассчитать EY или записать массы · доза по плану 15 г, не подтверждена',{exact:true})).toBeVisible()
  await page.getByText('Рассчитать EY или записать массы · доза по плану 15 г, не подтверждена',{exact:true}).click()
  const actualDose=panel.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
  await expect(actualDose).toHaveValue('')
  await expect(actualDose).toHaveAttribute('placeholder','По плану: 15 г')
  const before=await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))
  await actualDose.fill('14')
  await expect(actualDose).toHaveValue('14')
  expect(await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))).toBe(before)
  await expect(page.getByText('Рассчитать EY или записать массы · фактическая доза 14 г',{exact:true})).toBeVisible()
})

test('linked V60 series groups equivalent division spellings without writing history', async ({page}) => {
  const profile={...grind.grinder,id:'eureka-drogheria'}
  const cups=['6.1','6,10','6.2','6.20'].map((setting,index)=>cup(index+1,'Чашка '+index,{grind:{...grind,grinder:profile,setting}}))
  await page.setViewportSize({width:390,height:844})
  await page.addInitScript(({cups,bean,profile})=>{
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
    localStorage.setItem('brewmate.logs.v1',JSON.stringify(cups))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:profile,calibration:{}}))
    for (const [i,row] of cups.entries()) {
      localStorage.setItem('brewmate.decision.v1.'+JSON.stringify([row.id,row.createdAt]),i===0?'Доработать':'Повторить')
      if(i) localStorage.setItem('brewmate.trial-source.v1.'+row.recipeId,JSON.stringify([cups[0].id,cups[0].createdAt]))
    }
  },{cups,bean,profile})
  await page.goto('/#/journal/'+cups[0].id)
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  const summary=page.locator('summary').filter({hasText:'Серия V60'})
  await expect(summary).toContainText('Сравнимы 4 из 4')
  const before=await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
  await summary.click()
  const series=summary.locator('..')
  const groups=series.locator('.log-view-disclosure-body > div').filter({hasText:/«Повторить» —/})
  await expect(groups).toHaveCount(2)
  await expect(groups.filter({hasText:/^6\.1\s*·\s*«Повторить» — 1 из 2$/})).toHaveCount(1)
  await expect(groups.filter({hasText:/^6\.2\s*·\s*«Повторить» — 2 из 2$/})).toHaveCount(1)
  await expect(series.getByRole('list',{name:'Сравнимые чашки'}).getByRole('listitem')).toHaveCount(4)
  expect(await page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))).toEqual(before)
})

test('V60 water eligibility names only missing fields and keeps the original cups', async ({ page }) => {
  test.setTimeout(90000)
  const cases: [BrewLog['waterSnapshot'], string, BrewLog['waterSnapshot']?][] = [
    [{ ...water, tds: undefined }, 'Не указан TDS воды'],
    [{ name: water.name, gh: 64 }, 'Не указаны щёлочность и TDS воды'],
    [{ name: water.name, alkalinity: 38 }, 'Не указаны GH и TDS воды'],
    [undefined, 'Не указана вода'],
    [water, 'Разные записи воды', { ...water, tds: 106 }],
    [water, ''],
  ]
  await page.goto('/')
  for (const [first, reason, second = first] of cases) {
    const cups = [cup(1, 'Исходная', { doseG: 15, waterSnapshot: first }), cup(2, 'Проба', { waterSnapshot: second })]
    const raw = JSON.stringify(cups)
    await page.evaluate(({ cups, bean, raw }) => {
      localStorage.setItem('brewmate.beans.v1', JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1', raw)
      localStorage.setItem('brewmate.trial-source.v1.' + cups[1].recipeId, JSON.stringify([cups[0].id, cups[0].createdAt]))
      cups.forEach((row, i) => localStorage.setItem('brewmate.decision.v1.' + JSON.stringify([row.id, row.createdAt]), i ? 'Повторить' : 'Доработать'))
    }, { cups, bean, raw })
    await page.goto('/#/journal/cup-2')
    await page.reload()
    const notice = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await notice.isVisible()) await notice.click()
    const summary = page.locator('summary').filter({ hasText: 'Серия V60' })
    await expect(summary).toContainText('Сравнимы ' + (second !== first ? 1 : reason ? 0 : 2) + ' из 2')
    await summary.click()
    const open = page.getByRole('button', { name: 'Открыть план на завтра' })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(await page.evaluate(() => localStorage.getItem('brewmate.recipes.v1'))).toBeNull()
    if (reason) {
      const excluded = page.getByRole('list', { name: 'Исключены' })
      await expect(excluded).toBeVisible()
      expect((await excluded.getByRole('listitem').first().innerText()).split(' · ').at(-1)).toBe(reason)
      await expect(open).toHaveCount(0)
    } else {
      await open.click()
      await expect(page.getByRole('timer')).toHaveText('0:00')
      await expect(page.getByText(/^Исходная чашка ·/)).toContainText('Проба')
    }
    expect(await page.evaluate(() => localStorage.getItem('brewmate.logs.v1'))).toBe(raw)
  }
})
