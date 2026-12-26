import { updateBrewLogWithProvenance } from '../src/brewlog/provenance'
import type { BrewLog } from '../src/types'
import { expect, test } from '@playwright/test'

// The product no longer mounts chat. Legacy transport/history contracts remain
// covered by companion/chatClient.test.ts and chat.test.ts. These browser
// witnesses retain actual measurement, stale-parent and journal preservation.
test.use({ serviceWorkers: 'block' })
const cup = {
  id:'measured-a',title:'Measured A',method:'v60',doseG:12,waterG:200,tempC:93,
  steps:[{duration:45,pourTo:200}],startedAt:1700000000000,createdAt:1700000001000,
  updatedAt:1700000001000,durationS:180,notes:'SYNTHETIC_PRIVATE_CUP_NOTE',waterTdsBand:'low',
}
const otherCup={...cup,id:'measured-b',title:'Measured B',createdAt:cup.createdAt+1}
const guide=(page: import('@playwright/test').Page)=>page.getByRole('complementary',{name:'Подсказка Enso'})

for(const width of [320,390]) for(const mode of ['Free','BYOK']) test(`Enso ${mode}: confirmed measurement and cross-tab freshness at ${width}px`,async({page,context,baseURL})=>{
  const origin=new URL(baseURL!).origin
  const requests:string[]=[]
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin||url.pathname==='/api/vision'){requests.push(url.href);return route.abort()}
    return route.continue()
  })
  await context.addInitScript(({cup,otherCup,mode})=>{
    if(!localStorage.getItem('brewmate.logs.v1'))localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup,otherCup]))
    if(mode==='BYOK')localStorage.setItem('brewmate.ai.v1',JSON.stringify({provider:'custom',apiKey:'synthetic-not-a-credential',baseUrl:'https://example.invalid/v1',model:'synthetic-model'}))
  },{cup,otherCup,mode})
  await page.setViewportSize({width,height:844})
  await page.goto('/#/journal/'+cup.id)
  await expect(guide(page)).toContainText('Низкий TDS')
  const raw=await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))
  const other=await context.newPage()
  try {
    await other.goto('/#/journal/'+cup.id)
    await other.getByText('Измерения TDS и EY',{exact:true}).click()
    const form=other.getByRole('form',{name:'Экстракция'})
    await form.getByLabel('TDS напитка, %').fill('1.55')
    await form.getByRole('combobox',{name:/Рефрактометр/}).selectOption('difluid-r2')
    await form.getByRole('button',{name:'Сохранить замер'}).click()
    await expect(other.getByRole('list',{name:'Сохранённые замеры'})).toContainText('1,55%')
    await expect(guide(page)).toContainText('Если нужен EY')
    await expect(guide(page)).toContainText('фактическую сухую дозу и массу всего напитка')
    await form.getByLabel('TDS напитка, %').fill('1.55')
    await form.getByText(/^Рассчитать EY/).click()
    await form.getByLabel('Масса напитка без тары, г (необязательно)').fill('171')
    await form.getByRole('checkbox',{name:/Я использовал 12 г кофе/}).check()
    await form.getByRole('button',{name:'Сохранить замер'}).click()
    await expect(other.getByRole('list',{name:'Сохранённые замеры'})).toContainText('22,09%')
    await expect(guide(page)).toContainText('Нет подтверждённой оценки вкуса')
    await expect(guide(page)).not.toContainText(cup.notes)
    const records=await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))
    expect(records).toBeTruthy()
    await context.setOffline(true)
    await page.goto('/#/journal/'+otherCup.id)
    await expect(guide(page)).toContainText('Низкий TDS')
    await expect(guide(page)).not.toContainText('1,55%')
    await page.goto('/#/journal/'+cup.id)
    await expect(guide(page)).toContainText('Нет подтверждённой оценки вкуса')
    await expect(page.locator('.companion-panel,.companion-fab')).toHaveCount(0)
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))).toBe(records)
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.logs.v1'))).toBe(raw)
    await context.setOffline(false)
    await other.evaluate(cup=>{
      const rows=JSON.parse(localStorage.getItem('brewmate.logs.v1')!)
      localStorage.setItem('brewmate.logs.v1',JSON.stringify(rows.map((r:{id:string})=>r.id===cup.id?{...r,createdAt:cup.createdAt+100}:r)))
    },cup)
    await expect(guide(page)).toHaveCount(0)
    expect(await page.evaluate(()=>localStorage.getItem('brewmate.extraction-records.v1'))).toBe(records)
    expect(requests).toEqual([])
  }finally{await other.close()}
})

// A backup/import can preserve records in either array order, while the cup
// hint has no selected measurement. Do not invent an ordering or overwrite
// earlier complete evidence with a later or differently positioned TDS-only record.
for (const width of [320, 390]) test(`Enso measurement context is order-independent and conditional at ${width}px`, async ({page,context,baseURL}) => {
  const origin = new URL(baseURL!).origin
  const requests:string[]=[]
  await context.route('**/*',route=>{
    const url=new URL(route.request().url())
    if(url.origin!==origin||url.pathname.startsWith('/api/')){requests.push(url.href);return route.abort()}
    return route.continue()
  })
  const missingTaste={...cup,id:'mixed-a',title:'Mixed A'} as BrewLog
  const confirmedTaste=updateBrewLogWithProvenance({...cup,id:'mixed-b',title:'Mixed B'} as BrewLog,{taste:'balanced'},cup.createdAt+5)
  const onlyCup={...cup,id:'only-tds',title:'Only TDS'} as BrewLog
  const unsupportedCup={...cup,id:'opaque-cup',title:'Opaque measurement'} as BrewLog
  function measurement(log:BrewLog,id:string,time:number,complete:boolean) {
    return {id,version:1,logId:log.id,cupAnchor:{createdAt:log.createdAt,startedAt:log.startedAt},
      measurement:{version:1,readings:[{source:'manual',instrument:'difluid-r2',tdsPercent:1.5,recordedAtMs:time}],selectedReadingIndex:0,
        ...(complete?{actualDryDose:{grams:12,source:'user_reported',recordedAtMs:time},beverageMass:{grams:171,source:'user_reported',recordedAtMs:time}}:{})}}
  }
  const logs=[missingTaste,confirmedTaste,onlyCup,unsupportedCup]
  const records=[
    measurement(missingTaste,'a-complete',200,true),measurement(missingTaste,'a-older-only',100,false),
    measurement(confirmedTaste,'b-complete',100,true),measurement(confirmedTaste,'b-newer-only',200,false),
    measurement(onlyCup,'c-only',300,false),
    {...measurement(unsupportedCup,'d-opaque',400,false),measurement:{version:99,opaque:true}},
  ]
  const keys=['brewmate.logs.v1','brewmate.extraction-records.v1']
  await context.addInitScript(({logs,records,keys})=>{
    if(!localStorage.getItem(keys[0])) {
      localStorage.setItem(keys[0],JSON.stringify(logs));localStorage.setItem(keys[1],JSON.stringify(records))
    }
  },{logs,records,keys})
  await page.setViewportSize({width,height:width===320?568:844})
  const read=()=>page.evaluate(keys=>keys.map(key=>localStorage.getItem(key)),keys)
  await page.goto('/#/journal/mixed-a')
  const original=await read()
  await expect(guide(page)).toContainText('Нет подтверждённой оценки вкуса')
  await expect(guide(page)).not.toContainText('Если нужен EY')
  await expect(guide(page)).toHaveCount(1)
  const other=await context.newPage()
  try {
    await other.goto('/#/journal')
    // Actual cross-tab storage event: reversing array does not change facts.
    // Observe the event and two painted frames before asserting silence (which
    // otherwise can pass before the subscribed guidance actually refreshes).
    const replaceOrder = async (next: typeof records) => {
      await page.evaluate(key=>{
        document.documentElement.removeAttribute('data-qa-records-refresh')
        window.addEventListener('storage',function seen(event) {
          if(event.key!==key)return
          window.removeEventListener('storage',seen)
          requestAnimationFrame(()=>requestAnimationFrame(()=>document.documentElement.setAttribute('data-qa-records-refresh','done')))
        })
      },keys[1])
      await other.evaluate(({key,next})=>localStorage.setItem(key,JSON.stringify(next)),{key:keys[1],next})
      await expect(page.locator('html')).toHaveAttribute('data-qa-records-refresh','done')
    }
    const reversed=[...records].reverse()
    await replaceOrder(reversed)
    await expect(guide(page)).toContainText('Нет подтверждённой оценки вкуса')
    expect(await read()).toEqual([original[0],JSON.stringify(reversed)])
    await page.goto('/#/journal/mixed-b')
    await expect(page.getByRole('heading',{name:'Mixed B',exact:true})).toBeVisible()
    await expect(guide(page)).toHaveCount(0)
    await replaceOrder(records)
    await expect(guide(page)).toHaveCount(0)
    await page.goto('/#/journal/only-tds')
    await expect(guide(page)).toContainText('Если нужен EY')
    await expect(guide(page)).toContainText('фактическую сухую дозу и массу всего напитка')
    await page.goto('/#/journal/opaque-cup')
    await expect(guide(page)).toContainText('Нет замеров напитка с подтверждённой привязкой и поддерживаемым форматом')
    await expect(page.locator('.companion-fab,.companion-panel')).toHaveCount(0)
    expect(await read()).toEqual(original)
    expect(requests).toEqual([])
  } finally { await other.close() }
})

for (const width of [320,390]) test(`manual dose checkbox has a full touch target ${width}`,async({page},testInfo)=>{
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(cup=>localStorage.setItem('brewmate.logs.v1',JSON.stringify([cup])),cup)
  await page.goto('/#/journal/'+cup.id)
  const consent=page.getByRole('button',{name:'Понятно',exact:true})
  if(await consent.isVisible())await consent.click()
  await page.getByText('Измерения TDS и EY',{exact:true}).click()
  const form=page.getByRole('form',{name:'Экстракция'})
  await form.getByLabel('TDS напитка, %').fill('1.55')
  await form.getByText(/^Рассчитать EY/).click()
  await form.getByLabel('Масса напитка без тары, г (необязательно)').fill('171')
  const checkbox=form.getByRole('checkbox',{name:/Я использовал 12 г кофе/})
  const label=checkbox.locator('..')
  await label.evaluate(el=>el.scrollIntoView({block:'center',inline:'nearest'}))
  const size=await checkbox.boundingBox();const target=await label.boundingBox()
  await page.screenshot({path:testInfo.outputPath('dose-checkbox.png')})
  expect(size?.width).toBeCloseTo(20,0)
  expect(size?.height).toBeCloseTo(20,0)
  expect(target?.height??0).toBeGreaterThanOrEqual(44)
  const dose=form.getByLabel('Фактическая доза, г (необязательно)',{exact:true})
  await expect(dose).toHaveValue('')
  await expect(checkbox).not.toBeChecked()
  await label.click({position:{x:Math.min((target?.width??200)-20,120),y:22}})
  await expect(checkbox).toBeChecked()
  await expect(dose).toHaveValue('12')
  await checkbox.uncheck()
  await expect(dose).toHaveValue('')
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.extraction-records.v1')??'[]').length)).toBe(0)
  await checkbox.check()
  await form.getByRole('button',{name:'Сохранить замер'}).click()
  await expect(page.getByRole('list',{name:'Сохранённые замеры'})).toContainText('22,09%')
})
