import {readFile} from 'node:fs/promises'
import {expect,test,type Page} from '@playwright/test'
import type {BrewLog,Recipe} from '../src/types'
const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Своя',gh:60,alkalinity:30,tds:100}
const lot={id:'strength-save-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'strength-save-plan',title:'V60 · сохранить сравнение',method:'v60',doseG:15,waterG:250,tempC:93,
  beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},
  steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}],createdAt:1}
const prefix='brewmate.temperature-outcome.v3.'
const snapshot=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)!])))
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const verdict=(page:Page)=>panel(page).getByRole('group',{name:/крепост.*исходной чашк/i})
async function sourceAndChild(page:Page){
  await page.setViewportSize({width:320,height:844})
  await page.addInitScript(({plan,lot,water})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
  },{plan,lot,water})
  await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  async function brew(){
    await page.getByRole('combobox',{name:/Вода для этой чашки/}).selectOption('profile:a')
    await page.clock.fastForward(1000)
    await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(180000)
    await expect(page.getByRole('timer')).toHaveText('3:00')
    await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    await button(page,'Да').click();await button(page,'Меньше крепости').click();await button(page,'Равномерно').click()
    await button(page,'Сохранить ответы').click();await expect(panel(page).getByText('Ответы сохранены.',{exact:true})).toBeVisible()
  }
  await brew();await expect(panel(page).locator('.guided-values')).toContainText(/14[.,]3 г/)
  await button(page,'Попробовать этот вариант').click();await brew()
  const before=await snapshot(page),[c,s]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
  expect([s.doseG,c.doseG,s.durationS,c.durationS]).toEqual([15,14.3,180,180])
  expect(c.startedAt).toBeGreaterThan(s.createdAt)
  expect(c.waterSnapshot).toEqual(s.waterSnapshot)
  expect(before['brewmate.trial-source.v1.'+c.recipeId]).toBe(JSON.stringify([s.id,s.createdAt]))
  const key=prefix+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'doseG','too-strong'])
  expect(before[key]).toBeUndefined()
  return {before,c,s,key}
}
const choices=[['Меньше','better'],['Так же','same'],['Больше','worse'],['Не знаю','unknown']] as const
for(const [label,result] of choices)test('explicit strength Save · '+result,async({page},info)=>{
  const {before,c,key}=await sourceAndChild(page)
  await button(page,'Не могу подтвердить условия').click();await expect(verdict(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
  await button(page,'Подтверждаю условия').click();await button(page,'Не сравнивать сейчас').click();expect(await snapshot(page)).toEqual(before)
  await button(page,'Сравнить снова').click();await button(page,'Подтверждаю условия').click()
  await verdict(page).getByRole('button',{name:label,exact:true}).click()
  await expect(button(page,'Сохранить результат')).toBeVisible()
  expect(await snapshot(page)).toEqual(before)
  const target=button(page,'Сохранить результат')
  const box=await target.evaluate(el=>{el.scrollIntoView({block:'center',behavior:'instant'});const b=el.getBoundingClientRect();const at=document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);return {h:b.height,hit:!!at&&el.contains(at)}})
  expect(box.h).toBeGreaterThanOrEqual(44);expect(box.hit).toBe(true)
  await target.click()
  const historical=panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости'})
  await expect(historical).toContainText(label)
  const after=await snapshot(page),raw=after[key]
  expect(JSON.parse(raw)).toMatchObject({version:1,lifecycle:'active'})
  expect(JSON.parse(JSON.parse(raw).recordRaw)).toMatchObject({version:3,result,source:'user_reported',confirmed:true,pair:{goal:'too-strong',axis:'doseG'}})
  expect(after).toEqual({...before,[key]:raw})
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  await page.screenshot({path:info.outputPath('strength-saved.png'),fullPage:true})
  await page.reload();await expect(historical).toContainText(label);expect(await snapshot(page)).toEqual(after)
  await page.goto('/#/settings')
  const download=page.waitForEvent('download');await page.getByRole('region',{name:'Резервная копия'}).getByRole('button',{name:'Скачать копию',exact:true}).click()
  const path=info.outputPath('saved-strength.json');await (await download).saveAs(path)
  expect(JSON.parse(await readFile(path,'utf8')).data.temperatureOutcomes.active).toEqual([{key,raw}])
  await page.goto('/#/journal/'+c.id);await expect(historical).toContainText(label)
  const original=after['brewmate.trial-source.v1.'+c.recipeId]
  await page.evaluate(k=>localStorage.removeItem(k),'brewmate.trial-source.v1.'+c.recipeId)
  await page.reload();await expect(historical).toHaveCount(0)
  await expect(panel(page).getByText(/Сохранённое сравнение крепости.*недоступно/)).toBeVisible()
  expect((await snapshot(page))[key]).toBe(raw)
  // Historical record stays on disk; no automatic recommendation.
  await button(page,'Да').click();await button(page,'Меньше крепости').click()
  await expect(panel(page).locator('.guided-values')).toHaveCount(0)
  expect((await snapshot(page))[key]).toBe(raw)
  await page.evaluate(({k,v})=>localStorage.setItem(k,v),{k:'brewmate.trial-source.v1.'+c.recipeId,v:original})
})
test('explicit Save stale after selected answer; quota uncertain and exact retry',async({page})=>{
  const {before,c,key}=await sourceAndChild(page)
  await button(page,'Подтверждаю условия').click();await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
  const sourceKey='brewmate.trial-source.v1.'+c.recipeId
  await page.evaluate(k=>localStorage.removeItem(k),sourceKey)
  await button(page,'Сохранить результат').click()
  await expect(panel(page).getByRole('alert')).toContainText('Сравнение изменилось')
  expect((await snapshot(page))[key]).toBeUndefined()
  await page.evaluate(({k,v})=>localStorage.setItem(k,v),{k:sourceKey,v:before[sourceKey]})
  await page.reload();await button(page,'Да').click();await button(page,'Меньше крепости').click()
  await button(page,'Подтверждаю условия').click();await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
  await page.evaluate(k=>{const set=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key===k)throw Error('synthetic quota');return set.call(this,key,value)};Object.assign(window,{__restoreStrengthSet:()=>{Storage.prototype.setItem=set}})},key)
  await button(page,'Сохранить результат').click();await expect(panel(page).getByRole('alert')).toContainText('Не удалось подтвердить запись')
  expect((await snapshot(page))[key]).toBeUndefined()
  await page.evaluate(()=>(window as unknown as {__restoreStrengthSet:()=>void}).__restoreStrengthSet())
  await button(page,'Сохранить результат').click()
  await expect(panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости'})).toContainText('Меньше')
})
