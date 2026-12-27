import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { createBrewLogProvenance } from '../src/brewlog/provenance'
import { sourceKey } from '../src/brewlog/cupDecision'
import type { BrewLog, Recipe } from '../src/types'

const grinder = { id: 'comandante-c40', label: 'Моя кухонная', profileId: '11111111-1111-4111-8111-111111111111' }
const v60: BrewLog = { id: 'tried-a', title: 'Исходная', method: 'v60', beanId: 'bean', beanRoastDate: '2026-12-01',
  doseG: 15, waterG: 250, tempC: 93, grind: { grinder, setting: '22' }, waterSnapshot: { name: 'Своя', gh: 60, alkalinity: 40, tds: 100 }, waterPlan: { name: 'Своя', gh: 60, alkalinity: 40, tds: 100 },
  steps: [{ duration: 45, pourTo: 45 }, { duration: 120, pourTo: 250 }], startedAt: 1700000000000, createdAt: 1700000000200, durationS: 165 }
const sw: BrewLog = { ...v60, method: 'hario-switch',
  steps: [{ duration: 45, pourTo: 45, valve: 'closed' }, { duration: 60, pourTo: 150, valve: 'closed' }, { duration: 60, pourTo: 250, valve: 'open' }] }
const child = (from: BrewLog, patch: Partial<BrewLog>): BrewLog => ({ ...from, id: 'tried-b', recipeId: 'tried-recipe',
  createdAt: from.createdAt + 1000, startedAt: from.startedAt + 1000, ...patch })
// V60: 15 → 14.3, Enso then offers 15 again. Switch: 250 → 263 g water, then 250 again.
const cases = [
  { from: v60, next: child(v60, { doseG: 14.3 }), back: 'Плотнее тело', recipe: { doseG: 15, waterG: 250 } },
  { from: sw, next: child(sw, { waterG: 263, steps: [{ duration: 45, pourTo: 47, valve: 'closed' },
    { duration: 60, pourTo: 158, valve: 'closed' }, { duration: 60, pourTo: 263, valve: 'open' }] }),
  back: 'Плотнее тело', recipe: { doseG: 15, waterG: 250 } },
]
function recorded(row: BrewLog): BrewLog {
  const log = {...row,recipeId:row.recipeId ?? 'root-'+row.id,startedAt:row.createdAt-row.durationS*1000}
  return {...log,provenance:createBrewLogProvenance(log,log.createdAt)}
}
const section = (page: Page) => page.getByRole('region', { name: 'Быстрая оценка' })
const button = (page: Page, name: string) => section(page).getByRole('button', { name, exact: true })
const raw = (page: Page) => page.evaluate(() => ({
  logs: localStorage.getItem('brewmate.logs.v1'),
  recipes: JSON.parse(localStorage.getItem('brewmate.recipes.v1') ?? '[]') as Recipe[],
  links: Object.keys(localStorage).filter(key => key.startsWith('brewmate.trial-source.')).sort(),
}))
async function open(page: Page, context: BrowserContext, logs: BrewLog[], id: string, goal: string, width: number) {
  await context.addInitScript(([logs, key, identity]) => {
    if (localStorage.getItem('brewmate.logs.v1')) return
    localStorage.setItem('brewmate.logs.v1', logs)
    localStorage.setItem('brewmate.recipes.v1', '[]')
    localStorage.setItem(key, identity)
  }, [JSON.stringify(logs.map(recorded)), sourceKey('tried-recipe'), JSON.stringify(['tried-a', v60.createdAt])])
  await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
  await page.goto('/#/journal/' + id)
  await expect(section(page)).toBeVisible()
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await button(page, 'Да').click()
  await section(page).getByRole('group', { name: 'Что хочется улучшить' }).getByRole('button', { name: goal, exact: true }).click()
}

for (const width of [320, 390]) for (const item of cases) {
  test(`shows the cup already brewed and lets repeat it ${item.from.method} ${width}`, async ({ page, context }, info) => {
    await open(page, context, [item.from, item.next], item.next.id, item.back, width)
    await expect(section(page)).toContainText('Уже заваривали')
    await expect(button(page, 'Попробовать этот вариант')).toHaveCount(0)
    const before = await raw(page)
    await button(page, 'Всё равно повторить').scrollIntoViewIfNeeded()
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
    await page.screenshot({ path: info.outputPath(`tried-${item.from.method}-${width}.png`) })
    await button(page, 'Не сейчас').click()
    expect(await raw(page)).toEqual(before)
    // «Да» after «Не сейчас» asks for the goal again.
    await button(page, 'Да').click()
    await section(page).getByRole('group', { name: 'Что хочется улучшить' }).getByRole('button', { name: item.back, exact: true }).click()
    await button(page, 'Открыть ту чашку').click()
    await expect(page).toHaveURL(new RegExp('/journal/' + item.from.id + '$'))
    await page.goBack()
    await button(page, 'Да').click()
    const goal = section(page).getByRole('group', { name: 'Что хочется улучшить' }).getByRole('button', { name: item.back, exact: true })
    if (await goal.isVisible()) await goal.click()
    await button(page, 'Всё равно повторить').click()
    await expect(page).toHaveURL(/\/brew\//)
    const after = await raw(page)
    expect(after.recipes).toHaveLength(1)
    expect(after.recipes[0]).toMatchObject(item.recipe)
    expect(after.logs).toBe(before.logs)
  })

  test(`does not save when a matching cup appears before accepting ${item.from.method} ${width}`, async ({ page, context }) => {
    // The Switch step Enso offers from the 263 g cup is the source's 250 g.
    // Start from a genuine root, not an orphan whose missing parent makes
    // history unknowable. The late child is explicitly linked to this root.
    const source = { ...item.next, recipeId: undefined }
    const match = { ...item.from, id: 'tried-late', recipeId: undefined }
    const lateChild = child(source, { id: 'tried-late', recipeId: 'late-recipe', createdAt: source.createdAt + 5, startedAt: source.startedAt + 5,
      doseG: item.recipe.doseG, waterG: item.recipe.waterG, steps: match.steps })
    await open(page, context, [source], source.id, item.back, width)
    await expect(button(page, 'Попробовать этот вариант')).toBeVisible()
    await page.evaluate(([logs, key, identity]) => {
      localStorage.setItem('brewmate.logs.v1', logs)
      localStorage.setItem(key, identity)
    }, [JSON.stringify([source, lateChild].map(recorded)), sourceKey('late-recipe'), JSON.stringify([source.id, source.createdAt])])
    const before = await raw(page)
    await button(page, 'Попробовать этот вариант').click()
    await expect(section(page).getByRole('alert')).toContainText('Проба не создана')
    await expect(button(page, 'Всё равно повторить')).toBeVisible()
    expect(await raw(page)).toEqual(before)
    await button(page, 'Всё равно повторить').click()
    await expect(page).toHaveURL(/\/brew\//)
    expect((await raw(page)).recipes).toHaveLength(1)
  })
}

for (const width of [320, 390]) test(`warns about a typed grind setting already brewed ${width}`, async ({ page, context }) => {
  const coarser = { ...v60, grind: { grinder, setting: '24' } }
  // Enso offers a grind step only for the grinder that is active now.
  await context.addInitScript(profile => localStorage.setItem('brewmate.grinder.v1', profile), JSON.stringify({ grinder, calibration: {} }))
  await open(page, context, [coarser, child(v60, {})], 'tried-b', 'Меньше сухости', width)
  const input = section(page).getByLabel('Настройка для пробного помола')
  await input.fill('25')
  await expect(button(page, 'Попробовать более крупный помол')).toBeVisible()
  await expect(section(page)).not.toContainText('Уже заваривали')
  await input.fill('24')
  await expect(section(page)).toContainText('Уже заваривали')
  await expect(button(page, 'Всё равно повторить')).toBeVisible()
  expect((await raw(page)).recipes).toHaveLength(0)
})

for (const width of [320,390]) {
  const full: BrewLog = { ...sw, id: 'full', doseG:23,waterG:383,
    steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}] }
  const exact: BrewLog = { ...full,id:'exact',recipeId:'exact-r',createdAt:full.createdAt+1000,startedAt:full.startedAt+1000,doseG:21.8 }
  const scaled: BrewLog = { ...exact,id:'scaled',recipeId:'scaled-r',waterG:363,steps:exact.steps.map(step=>({...step,pourTo:363})) }
  async function linked(context: BrowserContext) {
    await context.addInitScript(([keys,identity])=>keys.forEach(key=>localStorage.setItem(key,identity)),
      [[sourceKey('exact-r'),sourceKey('scaled-r')],JSON.stringify([full.id,full.createdAt])] as [string[],string])
  }
  test(`dose-only history does not match the scaled cup ${width}`,async({page,context})=>{
    await linked(context)
    await open(page,context,[full,scaled],full.id,'Меньше крепости',width)
    await expect(button(page,'Попробовать этот вариант')).toBeVisible()
    await button(page,'Попробовать этот вариант').click()
    await expect(page).toHaveURL(/\/brew\//)
    const result=await raw(page)
    expect(result.recipes).toHaveLength(1)
    expect(result.recipes[0]).toMatchObject({doseG:21.8,waterG:383,steps:full.steps})
  })
  test(`same-water prior is reviewed again if its witness changes ${width}`,async({page,context})=>{
    await linked(context)
    await open(page,context,[full,exact,scaled],full.id,'Меньше крепости',width)
    await expect(button(page,'Всё равно повторить')).toBeVisible()
    await expect(section(page)).not.toContainText('всего таких: 2')
    await page.evaluate(logs=>localStorage.setItem('brewmate.logs.v1',logs),JSON.stringify([full,{...exact,rating:4},scaled].map(recorded)))
    const before=await raw(page)
    await button(page,'Всё равно повторить').click()
    await expect(section(page).getByRole('alert')).toContainText('Проба не создана')
    expect(await raw(page)).toEqual(before)
    await expect(button(page,'Обновить журнал, чтобы открыть чашку')).toBeVisible()
    await button(page,'Всё равно повторить').click()
    await expect(page).toHaveURL(/\/brew\//)
    const result=await raw(page)
    expect(result.recipes).toHaveLength(1)
    expect(result.recipes[0]).toMatchObject({doseG:21.8,waterG:383,steps:full.steps})
    expect(result.logs).toBe(before.logs)
  })
  test(`known prior deletion changes the decision even when no matches remain ${width}`,async({page,context})=>{
    await linked(context)
    await open(page,context,[full,exact],full.id,'Меньше крепости',width)
    await expect(button(page,'Всё равно повторить')).toBeVisible()
    await page.evaluate(id=>localStorage.setItem('brewmate.deleted.v1',JSON.stringify({[id]:Date.now()})),exact.id)
    const before=await raw(page)
    await button(page,'Всё равно повторить').click()
    await expect(section(page).getByRole('alert')).toContainText('Проба не создана')
    expect(await raw(page)).toEqual(before)
    await expect(button(page,'Открыть ту чашку')).toHaveCount(0)
    await button(page,'Попробовать этот вариант').click()
    await expect(page).toHaveURL(/\/brew\//)
    const result=await raw(page)
    expect(result.recipes).toHaveLength(1)
    expect(result.logs).toBe(before.logs)
    expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.deleted.v1')!))).toHaveProperty(exact.id)
  })
  test(`identical reported water names alone never prove a previous cup ${width}`,async({page,context})=>{
    await linked(context)
    const nameOnly={name:'Своя'}
    await open(page,context,[{...full,waterSnapshot:nameOnly},{...exact,waterSnapshot:nameOnly}],full.id,'Меньше крепости',width)
    await expect(button(page,'Попробовать этот вариант')).toBeVisible()
    await expect(section(page)).not.toContainText('Уже заваривали')
    const before=await raw(page)
    await button(page,'Не сейчас').click()
    expect(await raw(page)).toEqual(before)
  })

  for(const replace of [false,true]) test(`opening stale known prior never navigates ${replace?'replacement':'deletion'} ${width}`,async({page,context})=>{
    await linked(context)
    await open(page,context,[full,exact],full.id,'Меньше крепости',width)
    await expect(button(page,'Открыть ту чашку')).toBeVisible()
    if(replace) await page.evaluate(rows=>localStorage.setItem('brewmate.logs.v1',rows),JSON.stringify([full,{...exact,createdAt:exact.createdAt+1000}].map(recorded)))
    else await page.evaluate(id=>localStorage.setItem('brewmate.deleted.v1',JSON.stringify({[id]:Date.now()})),exact.id)
    const before=await raw(page)
    await button(page,'Открыть ту чашку').click()
    await expect(page).toHaveURL(/\/journal\/full$/)
    await expect(section(page).getByRole('alert')).toContainText('чашка')
    expect(await raw(page)).toEqual(before)
  })

}

test('legacy string grind permits a dose trial but a new journal change still blocks it', async ({ page, context }) => {
  const legacy = { ...v60, grind: '23 клика' }
  await context.addInitScript(row => {
    if (!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1', JSON.stringify([row]))
  }, legacy)
  await page.goto('/#/journal/' + legacy.id)
  await button(page, 'Да').click()
  await button(page, 'Меньше крепости').click()
  const original = await raw(page)
  await page.evaluate(row => localStorage.setItem('brewmate.logs.v1', JSON.stringify([{ ...row, notes: 'Изменено в другой вкладке' }])), legacy)
  await button(page, 'Попробовать этот вариант').click()
  await expect(section(page).getByRole('alert')).toContainText('Исходная чашка изменилась')
  expect((await raw(page)).recipes).toEqual([])
  await page.evaluate(logs => localStorage.setItem('brewmate.logs.v1', logs!), original.logs)
  await button(page, 'Попробовать этот вариант').click()
  await expect(page).toHaveURL(/#\/brew\//)
  const after = await raw(page)
  expect(after.logs).toBe(original.logs)
  expect(after.recipes).toMatchObject([{ doseG: 14.3, waterG: 250, grind: { setting: '23 клика' } }])
})
