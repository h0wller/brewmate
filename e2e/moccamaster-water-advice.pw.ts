import { expect,test,type Page } from '@playwright/test'
import type { Recipe } from '../src/types'

const source='https://support.moccamaster.com/hc/en-us/articles/1500009388901-What-kind-of-water-should-I-use'
const water={name:'Профиль A',tds:20}
const raw=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)])))
function planFor(method:Recipe['method']):Recipe {
  return {id:'water-advice-plan',title:'Проба воды QA',method,doseG:method==='moccamaster'?30:15,waterG:method==='moccamaster'?500:250,tempC:93,waterPlan:water,grind:{size:'medium'},createdAt:1,steps:method==='moccamaster'?[{duration:300,pourTo:500}]:method==='hario-switch'?[{duration:120,pourTo:250,valve:'closed'},{duration:60,pourTo:250,valve:'open'}]:[{duration:180,pourTo:250}]}
}
for(const [method,width] of [['moccamaster',320],['moccamaster',390],['v60',390],['hario-switch',320]] as const) test(`${method} · optional OEM water advice · ${width}`,async({page},info)=>{
  const plan=planFor(method)
  await page.setViewportSize({width,height:width===320?568:844})
  await page.addInitScript(({plan,water})=>{
    if(localStorage.getItem('brewmate.recipes.v1')) return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{id:'neutral-water',...water}]))
  },{plan,water})
  await page.goto('/#/recipes')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  const start=page.getByRole('button',{name:'Старт',exact:true});await expect(start).toBeEnabled()
  const before=await raw(page)
  const details=page.locator('details').filter({has:page.getByText('Рекомендация производителя по воде',{exact:true})})
  const directSource=page.locator(`a[href="${source}"]`)
  if(method==='moccamaster'){
    // Neutral plan water with TDS-only data is not evidence of RO or actual cup water.
    await expect(page.getByRole('combobox',{name:/Вода для этой чашки/})).toHaveCount(0)
    expect.soft(await details.count(),'Moccamaster offers optional manufacturer recommendation').toBe(1)
    if(await details.count()===1){
      await expect(details).not.toHaveAttribute('open','')
      await details.locator('summary').click()
      await expect(details).toContainText(/не рекомендует.*дистиллированн/i)
      await expect(details).toContainText(/обратного осмоса/i)
      await expect(details).toContainText(/реминерализованн.*не указа/i)
      await expect(details).not.toContainText(/\d+\s*(ppm|мг\/л|°dH|°dKH)/i)
      await expect(directSource).toHaveCount(1)
      await expect(directSource).toBeVisible()
      await page.screenshot({path:info.outputPath('oem-water-open.png'),fullPage:true})
      await details.locator('summary').click()
    }
  }else{
    await expect(details).toHaveCount(0)
    await expect(directSource).toHaveCount(0)
  }
  expect(await raw(page),'view and optional disclosure do not change local data').toEqual(before)
  await page.screenshot({path:info.outputPath('idle-before-start.png'),fullPage:true})
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  await start.click();await page.clock.fastForward(1000)
  await expect(page.getByRole('timer')).toHaveText('0:01')
  await expect(page.getByRole('button',{name:'Пауза',exact:true})).toBeVisible()
  expect((await raw(page))['brewmate.logs.v1']).toBe(before['brewmate.logs.v1'])
  console.log(JSON.stringify({method,width,waterPlan:water,actualWaterSelector:method==='moccamaster'?'unavailable':'supported',rawPreservedBeforeStart:true,started:true,sourceNote:await details.count()}))
})
