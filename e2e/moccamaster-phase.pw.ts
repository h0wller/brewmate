import { expect, test, type Page } from '@playwright/test'
import type { BrewLog, Recipe } from '../src/types'

const grinder = { id: 'timemore-c3-esp', label: 'Моя кофемолка', profileId: '01234567-1234-4321-8123-456789abcdef' }
const plan: Recipe = { id: 'mocca-phase', title: 'Moccamaster 5:00', method: 'moccamaster', doseG: 30, waterG: 500, tempC: 93,
  grind: { size: 'medium', grinder, setting: '20 кликов' }, createdAt: 1, steps: [{ duration: 300, pourTo: 500 }] }

const stored = (page: Page) => page.evaluate(() => ({
  recipes: localStorage.getItem('brewmate.recipes.v1'),
  logs: localStorage.getItem('brewmate.logs.v1'),
  measurements: localStorage.getItem('brewmate.extraction-records.v1'),
  context: Object.fromEntries(Object.keys(localStorage).filter(key => key === 'brewmate.deleted.v1' || key === 'brewmate.grinder.v1' || key.startsWith('brewmate.temperature-outcome.') || key.startsWith('brewmate.observation.') || key.startsWith('brewmate.decision.v1.')).sort().map(key => [key, localStorage.getItem(key)])),
}))

// Plan 5:00 → timer 13:00 → saved cup with one manual TDS record.
async function saveCup(page: Page, seconds = 780, width = 320) {
  await page.setViewportSize({ width, height: 844 })
  await page.addInitScript(value => {
    if (sessionStorage.getItem('seeded')) return
    localStorage.setItem('brewmate.recipes.v1', JSON.stringify([value]))
    localStorage.setItem('brewmate.grinder.v1', JSON.stringify({ grinder: value.grind?.grinder, calibration: {} }))
    sessionStorage.setItem('seeded', 'true')
  }, plan)
  await page.goto('/#/recipes')
  const notice = page.getByRole('button', { name: 'Понятно', exact: true })
  if (await notice.isVisible()) await notice.click()
  await page.getByText(plan.title, { exact: true }).click()
  await page.clock.install()
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 1000)
  await page.getByRole('button', { name: 'Старт', exact: true }).click()
  await page.clock.fastForward(seconds * 1000)
  await expect(page.getByRole('timer')).toHaveText(`${Math.floor(seconds / 60)}:00`)
  const finish = page.getByRole('button', { name: 'Завершить заваривание', exact: true })
  if (await finish.isVisible()) await finish.click()
  else await page.getByRole('button', { name: 'Пауза', exact: true }).click()
  await page.getByRole('button', { name: /записать в журнал/i }).click()
  await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const disclosure = page.getByText('Измерения TDS и EY', { exact: true })
  if (await disclosure.isVisible()) await disclosure.click()
  const add = page.getByRole('button', { name: 'Добавить замер', exact: true })
  if (await add.isVisible()) await add.click()
  await page.getByLabel('TDS напитка, %', { exact: true }).fill('1,3')
  await page.getByRole('button', { name: 'Сохранить замер', exact: true }).click()
  await expect(page.getByRole('status').filter({ hasText: /^Замер сохранён на устройстве\.$/ })).toBeVisible()
  const raw = await stored(page)
  expect(raw.measurements).not.toBeNull()
  const [cup] = JSON.parse(raw.logs!) as BrewLog[]
  expect(cup).toMatchObject({recipeId: plan.id, durationS: seconds, provenance:{version:1,fields:{durationS:{kind:'timer',clock:'app_wall_clock'},steps:{kind:'recipe_snapshot',recipeId:plan.id}}}})
  expect(cup.createdAt - cup.startedAt!).toBe(seconds * 1000)
  return cup
}

async function chooseLessBitter(page: Page) {
  const decision = page.getByRole('region', { name: 'Быстрая оценка' })
  await decision.getByRole('button', { name: 'Да', exact: true }).click()
  await decision.getByRole('button', { name: 'Меньше горечи', exact: true }).click()
  return decision
}

async function answerFlow(page: Page, answer: string) {
  await saveCup(page)
  const before = await stored(page)
  const decision = await chooseLessBitter(page)
  await decision.getByRole('group', { name: 'Что было на самом деле' }).getByRole('button', { name: answer, exact: true }).click()
  return { decision, before }
}

async function repeatMakesOneUnchangedCopy(page: Page, before: Awaited<ReturnType<typeof stored>>) {
  expect(await stored(page)).toEqual(before)
  await page.getByRole('region', { name: 'Быстрая оценка' }).getByRole('button', { name: 'Повторить исходный план', exact: true }).click()
  const old = JSON.parse(before.recipes!) as Recipe[]
  await expect.poll(async () => (JSON.parse((await stored(page)).recipes!) as Recipe[]).length).toBe(old.length + 1)
  const after = await stored(page)
  expect(after.logs).toBe(before.logs)
  expect(after.measurements).toBe(before.measurements)
  expect(after.context).toEqual(before.context)
  const recipes = JSON.parse(after.recipes!) as Recipe[]
  expect(JSON.stringify(recipes.filter(row => old.some(o => o.id === row.id)))).toBe(before.recipes)
  const [copy] = recipes.filter(row => !old.some(o => o.id === row.id))
  const brewing = ({ method, doseG, waterG, tempC, grind, steps, waterPlan }: Recipe) =>
    ({ method, doseG, waterG, tempC, grind, steps, waterPlan })
  expect(brewing(copy)).toEqual(brewing(old[0]))
  await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
  await expect(page.getByRole('timer')).toHaveText('0:00')
  await expect(page.getByRole('button',{name:'Старт',exact:true})).toBeEnabled()
}

const changeProposal = (decision: ReturnType<Page['getByRole']>) => decision.getByRole('button', { name: /заварить пробу|попробовать этот вариант|помол крупнее|помол мельче/i })
const repeatButton = (decision: ReturnType<Page['getByRole']>) => decision.getByRole('button', { name: 'Повторить исходный план', exact: true })
async function expectManualCoarser(decision:ReturnType<Page['getByRole']>){
  await expect(decision.getByRole('heading',{name:/помол.*крупнее/i})).toBeVisible()
  const setting=decision.getByRole('textbox',{name:'Настройка для пробного помола'})
  await expect(setting).toBeVisible()
  await expect(setting).toHaveValue('')
  const action=decision.getByRole('button',{name:/^Заварить пробу(?: · помол крупнее)?$/i})
  await expect(action).toHaveCount(1)
  await expect(action).toBeDisabled()
}

// One question, five distinct user-reported states. Neither the timer nor
// the synthetic fixture claims that the machine actually delivered water.
for (const width of [320,390]) test(`confirmed Moccamaster delay: optional phase choices, skip and exact repeat · ${width}px`, async ({ page }) => {
  await saveCup(page,780,width)
  const before = await stored(page)
  let decision = await chooseLessBitter(page)
  await expect(decision.getByText(/Таймер 13:00 · план 5:00/)).toBeVisible()
  await decision.getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:'Медленнее',exact:true}).click()
  const phase = decision.getByRole('group', {name:'Что затянулось в Moccamaster',exact:true})
  const choices = [
    'Кофеварка дольше подавала воду', 'Вода медленно стекала после подачи', 'Оба этапа', 'Не могу определить', 'Таймер остался включён',
  ]
  // One bounded readiness wait, then record all actual controls together.
  // Avoid serial missing-locator timeouts masking the repeat and skip RED.
  await expect.soft(phase,'one optional phase question').toHaveCount(1,{timeout:1000})
  const counts={phase:await phase.count(),choices:await Promise.all(choices.map(name=>phase.getByRole('button',{name,exact:true}).count())),total:await phase.getByRole('button').count(),repeat:await repeatButton(decision).count(),skip:await decision.getByRole('button',{name:'Не сейчас',exact:true}).count()}
  console.log(JSON.stringify({kind:'moccamaster-phase',width,...counts,visible:await decision.innerText()}))
  expect(await stored(page)).toEqual(before)
  await page.screenshot({path:test.info().outputPath('confirmed-delay-visible.png')})
  expect(counts).toEqual({phase:1,choices:[1,1,1,1,1],total:5,repeat:1,skip:1})
  expect(test.info().errors).toHaveLength(0)
  for(const name of choices){
    const choice=phase.getByRole('button',{name,exact:true})
    await choice.click()
    await expect(choice).toHaveAttribute('aria-pressed','true')
    await expect(phase.getByRole('button',{pressed:true})).toHaveCount(1)
    await expect(repeatButton(decision)).toHaveCount(1)
    await expect(changeProposal(decision)).toHaveCount(0)
    expect(await stored(page)).toEqual(before)
  }
  await decision.getByRole('button',{name:'Не сейчас',exact:true}).click()
  await expect(phase).toHaveCount(0)
  await expect(repeatButton(decision)).toHaveCount(0)
  expect(await stored(page)).toEqual(before)
  await page.reload()
  decision=await chooseLessBitter(page)
  await decision.getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:'Медленнее',exact:true}).click()
  await repeatMakesOneUnchangedCopy(page,before)
})

for (const answer of ['Не знаю', 'Таймер не остановил', 'Быстрее']) {
  test(`control: «${answer}» keeps bytes and repeats the unchanged plan once`, async ({ page }) => {
    const { before,decision } = await answerFlow(page, answer)
    if(answer==='Быстрее'){
      await expect(decision.getByText(/более быстрый цикл, а таймер вышел/i)).toBeVisible()
      await expect(decision.getByRole('group',{name:'Что затянулось в Moccamaster'})).toHaveCount(0)
      await expect(changeProposal(decision)).toHaveCount(0)
    }
    await repeatMakesOneUnchangedCopy(page, before)
  })
}

test('control: genuine 5:00 timer and ordinary Moccamaster taste hypothesis',async({page})=>{
  await saveCup(page,300)
  const before=await stored(page),decision=await chooseLessBitter(page)
  await expectManualCoarser(decision)
  await expect(repeatButton(decision)).toHaveCount(0)
  expect(await stored(page)).toEqual(before)
})

// Untrusted nonzero duration is different from the legacy zero sentinel
// (no usable duration). Keep the original cup ID/anchors and plan provenance;
// only remove the precise source claim and, for the zero sentinel, its now
// invalid derived startedAt provenance. No wholesale provenance deletion.
for (const duration of [780,0]) test(`legacy control: ${duration === 780 ? '13:00 without timer source' : 'absent duration sentinel'} preserves plan/anchors`,async({page})=>{
  const original=await saveCup(page)
  const beforeMutation=await stored(page)
  const raw=JSON.parse(beforeMutation.logs!) as BrewLog[]
  expect(raw).toHaveLength(1)
  await page.evaluate(seconds=>{
    const logs=JSON.parse(localStorage.getItem('brewmate.logs.v1')!)
    logs[0].durationS=seconds
    delete logs[0].provenance.fields.durationS
    if(seconds===0) delete logs[0].provenance.fields.startedAt
    localStorage.setItem('brewmate.logs.v1',JSON.stringify(logs))
  },duration)
  const before=await stored(page)
  const [legacy]=JSON.parse(before.logs!) as BrewLog[]
  expect(legacy).toMatchObject({id:original.id,createdAt:original.createdAt,startedAt:original.startedAt,recipeId:original.recipeId,steps:original.steps,durationS:duration,provenance:{version:1,fields:{steps:original.provenance!.fields!.steps}}})
  expect(legacy.provenance!.fields!.durationS).toBeUndefined()
  const expected=JSON.parse(JSON.stringify(original))
  expected.durationS=duration;delete expected.provenance.fields.durationS
  if(duration===0) delete expected.provenance.fields.startedAt
  expect(legacy).toEqual(expected)
  expect(before.recipes).toBe(beforeMutation.recipes)
  expect(before.measurements).toBe(beforeMutation.measurements)
  await page.reload()
  await expect(page).toHaveURL(new RegExp(`/journal/${original.id}$`))
  const decision=await chooseLessBitter(page)
  if(duration===780){
    const counts={change:await changeProposal(decision).count(),repeat:await repeatButton(decision).count(),uncertain:await decision.getByText(/фактическое время не подтверждено/i).count()}
    console.log(JSON.stringify({kind:'moccamaster-untrusted',...counts,visible:await decision.innerText(),anchorsPreserved:true,planProvenancePreserved:true}))
    expect.soft(counts.change,'untrusted 13:00: no immediate changed plan').toBe(0)
    expect.soft(counts.repeat,'untrusted 13:00: one safe unchanged repeat').toBe(1)
    expect.soft(counts.uncertain,'untrusted 13:00: truthful limitation').toBeGreaterThan(0)
  }else{
    await expectManualCoarser(decision)
    await expect(decision.getByText(/сопоставимое время не подтверждено/i).first()).toBeVisible()
  }
  expect(await stored(page)).toEqual(before)
  await page.screenshot({path:test.info().outputPath('legacy-duration-visible.png')})
  if(duration===780){
    expect(test.info().errors).toHaveLength(0)
    await repeatMakesOneUnchangedCopy(page,before)
  }
})

// Only the label is qualified, not the underlying saved value or clock. The
// legacy variants are synthetic provenance fixtures derived from a real UI cup.
for(const mode of ['valid5','missing13','estimated13','opaque13','absent0','trusted0'] as const) test(`Moccamaster duration label: ${mode} on journal list and detail`,async({page})=>{
  const original=await saveCup(page,mode==='valid5'||mode.endsWith('0')?300:780)
  if(mode!=='valid5')await page.evaluate(mode=>{
    const logs=JSON.parse(localStorage.getItem('brewmate.logs.v1')!)
    const cup=logs[0]
    if(mode==='missing13')delete cup.provenance.fields.durationS
    if(mode==='estimated13')cup.provenance.fields.durationS={kind:'estimated',estimatedAtMs:cup.createdAt,method:'unknown',version:'1',inputs:[]}
    if(mode==='opaque13')cup.provenance.version=2
    if(mode.endsWith('0')){
      cup.durationS=0
      delete cup.provenance.fields.startedAt
      if(mode==='absent0')delete cup.provenance.fields.durationS
    }
    localStorage.setItem('brewmate.logs.v1',JSON.stringify(logs))
  },mode)
  const before=await stored(page)
  await page.reload()
  const trusted=mode==='valid5'||mode==='trusted0'
  const displayed=mode==='valid5'?'5:00':mode==='trusted0'?'0:00':mode==='absent0'?'—':'13:00'
  const facts=page.getByLabel('План и время',{exact:true})
  const timerCell=facts.locator('.study-time-fact')
  await expect.soft(timerCell.locator('dt'),'detail duration source').toHaveText(trusted?'Время по таймеру':'Время в записи (не подтверждено)')
  await expect.soft(timerCell.locator('dd').first(),'detail known vs missing value').toHaveText(displayed)
  await expect(facts.getByText('Время по плану',{exact:true})).toBeVisible()
  expect(await timerCell.locator('dt').evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320)
  await page.screenshot({path:test.info().outputPath('duration-detail.png')})
  expect(await stored(page)).toEqual(before)
  await page.getByRole('button',{name:'← Журнал',exact:true}).click()
  const card=page.getByRole('button',{name:/Moccamaster 5:00/})
  await expect(card).toBeVisible()
  const listLabel=trusted?`По таймеру: ${displayed}`:mode==='absent0'?'Время не подтверждено':`В записи: ${displayed} (не подтверждено)`
  await expect.soft(card,'list duration source').toContainText(listLabel)
  if(!trusted)await expect.soft(card,'untrusted not called a timer measurement').not.toContainText('По таймеру:')
  expect(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1)).toBe(true)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320)
  await page.screenshot({path:test.info().outputPath('duration-list.png')})
  expect(await stored(page)).toEqual(before)
  await card.click()
  await expect(page).toHaveURL(new RegExp(`/journal/${original.id}$`))
  await expect.soft(timerCell.locator('dt'),'same anchored cup reopened').toHaveText(trusted?'Время по таймеру':'Время в записи (не подтверждено)')
  expect(await stored(page)).toEqual(before)
})
