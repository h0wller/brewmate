import {readFile} from 'node:fs/promises'
import {expect,test,type Page} from '@playwright/test'
import type {BrewLog,Recipe} from '../src/types'

const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
const other={name:'Другой профиль',gh:70,alkalinity:35,tds:130}
const lot={id:'mocca-save-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'mocca-save-plan',title:'Moccamaster · сохранить сравнение',method:'moccamaster',doseG:30,waterG:500,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:300,pourTo:500}],createdAt:1}
const prefix='brewmate.temperature-outcome.v4.'
const snapshot=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)!])))
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const verdict=(page:Page)=>panel(page).getByRole('group',{name:/крепост.*исходной чашк/i})
const save=(page:Page)=>button(page,'Сохранить результат')
async function pair(page:Page,mode:'same'|'unknown'|'different'){
 await page.setViewportSize({width:390,height:844});await page.addInitScript(({plan,lot,water,other})=>{
  if(localStorage.getItem('brewmate.recipes.v1'))return
  localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]));localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...other,id:'b'}]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}));localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
 },{plan,lot,water,other})
 await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
 await page.getByText(plan.title,{exact:true}).click();await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
 async function brew(second:boolean){
  const picker=page.getByRole('combobox',{name:/Вода для этой чашки/});await expect(picker).toHaveValue('');if(mode!=='unknown')await picker.selectOption(second&&mode==='different'?'profile:b':'profile:a')
  await page.clock.fastForward(1000);await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(300000);await expect(page.getByRole('timer')).toHaveText('5:00')
  const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click()
  await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  await button(page,'Да').click();await button(page,'Меньше крепости').click()
 }
 await brew(false);await expect(panel(page).locator('.guided-values')).toContainText(/28[.,]5 г/);await button(page,'Попробовать этот вариант').click();await brew(true)
 const before=await snapshot(page),[c,s]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
 expect([s.doseG,c.doseG,s.durationS,c.durationS]).toEqual([30,28.5,300,300]);expect(c.startedAt).toBeGreaterThan(s.createdAt)
 expect(before['brewmate.trial-source.v1.'+c.recipeId]).toBe(JSON.stringify([s.id,s.createdAt]))
 if(mode==='same'){expect(s.waterSnapshot).toEqual(water);expect(c.waterSnapshot).toEqual(water);expect(c.provenance?.fields?.waterSnapshot?.kind).toBe('user_selected');expect(s.provenance?.fields?.waterSnapshot?.kind).toBe('user_selected')}
 if(mode==='unknown'){expect(s.waterSnapshot).toBeUndefined();expect(c.waterSnapshot).toBeUndefined()}
 if(mode==='different'){expect(s.waterSnapshot).toEqual(water);expect(c.waterSnapshot).toEqual(other)}
 const key=prefix+JSON.stringify([[s.id,s.createdAt,s.startedAt],[c.id,c.createdAt,c.startedAt],'moccamaster','doseG','too-strong'])
 expect(Object.keys(before).filter(k=>k.startsWith(prefix))).toEqual([]);return {before,c,s,key}
}
async function explicitlyCompare(page:Page){
 // The old baseline has one combined attestation and no separate goal control.
 // GREEN requires two distinct affirmative controls; still reach the missing
 // Save assertion on the existing transient workflow instead of a fixture error.
 const originalGoal=button(page,'Да, цель была той же')
 const separateGoal=await originalGoal.count()===1
 if(separateGoal)await originalGoal.click()
 await button(page,'Подтверждаю условия').click()
 await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
 return separateGoal
}
test('Moccamaster comparable actual water: explicit durable Save and verified reopen',async({page,browser,baseURL},info)=>{
 const {before,c,s,key}=await pair(page,'same');const separateGoal=await explicitlyCompare(page)
 expect(await snapshot(page)).toEqual(before);await expect(panel(page).locator('.guided-values')).toHaveCount(0)
 console.log(JSON.stringify({s:s.id,c:c.id,recordedWater:c.waterSnapshot,separateGoal,saveVisible:await save(page).isVisible(),outcomeKeys:Object.keys(before).filter(k=>k.startsWith(prefix))}))
 await page.screenshot({path:info.outputPath('before-save.png'),fullPage:true})
 // Actual RED in current product: the same pair can be rated transiently,
 // but there is no Save. Do not treat selecting the answer as a write.
 await expect(save(page)).toBeVisible();expect(separateGoal).toBe(true)
 await save(page).click();const historical=panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости Moccamaster'})
 await expect(historical).toContainText('Меньше')
 const after=await snapshot(page),raw=after[key]
 expect(JSON.parse(raw)).toMatchObject({version:1,lifecycle:'active'})
 expect(JSON.parse(JSON.parse(raw).recordRaw)).toMatchObject({version:4,result:'better',source:'user_reported',confirmed:true,pair:{method:'moccamaster',axis:'doseG',goal:'too-strong'},attestation:{sourceGoalConfirmed:true,samePreparationConfirmed:true},witness:{algorithm:'SHA-256',schema:4}})
 expect(after).toEqual({...before,[key]:raw});await expect(panel(page).locator('.guided-values')).toHaveCount(0)
 await page.reload();await expect(historical).toContainText('Меньше');expect(await snapshot(page)).toEqual(after)
 await page.goto('/#/settings');const task=page.waitForEvent('download');await page.getByRole('region',{name:'Резервная копия'}).getByRole('button',{name:'Скачать копию',exact:true}).click()
 const path=info.outputPath('moccamaster-v4-backup.json');await(await task).saveAs(path);expect(JSON.parse(await readFile(path,'utf8')).data.temperatureOutcomes.active).toContainEqual({key,raw})
 const clean=await browser.newContext({baseURL,viewport:{width:390,height:844}})
 try{
  const dest=await clean.newPage();await dest.goto('/#/settings')
  const notice=dest.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await dest.getByRole('region',{name:'Резервная копия'}).locator('input[type=file]').setInputFiles(path)
  await expect.poll(async()=> (await snapshot(dest))[key]).toBe(raw)
  await dest.goto('/#/journal/'+c.id)
  await expect(panel(dest).getByRole('region',{name:'Сохранённый результат сравнения крепости Moccamaster'})).toContainText('Меньше')
  expect((await snapshot(dest))[key]).toBe(raw)
 }finally{await clean.close()}

})
for(const mode of ['unknown','different'] as const)test('Moccamaster V4 control · '+mode+' actual water remains unsaved',async({page})=>{
 const {before}=await pair(page,mode)
 if(mode==='unknown')await explicitlyCompare(page)
 else await expect(panel(page).getByText(/Не могу подтвердить сопоставимость чашек/)).toBeVisible()
 await expect(save(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
})
for(const [answer,result] of [['Так же','same'],['Больше','worse'],['Не знаю','unknown']] as const)test('Moccamaster V4 explicitly saves '+answer,async({page})=>{
 const {before,key}=await pair(page,'same')
 await button(page,'Да, цель была той же').click();await button(page,'Подтверждаю условия').click()
 await verdict(page).getByRole('button',{name:answer,exact:true}).click()
 expect(await snapshot(page)).toEqual(before);await save(page).click()
 await expect(panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости Moccamaster'})).toContainText(answer)
 const after=await snapshot(page),raw=after[key];expect(JSON.parse(JSON.parse(raw).recordRaw).result).toBe(result)
 expect(after).toEqual({...before,[key]:raw})
 await page.reload();await expect(panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости Moccamaster'})).toContainText(answer)
 expect(await snapshot(page)).toEqual(after)
})
test('Moccamaster V4 both attestations, refusal and skip never write',async({page})=>{
 const {before}=await pair(page,'same')
 await expect(button(page,'Подтверждаю условия')).toHaveCount(0);await expect(save(page)).toHaveCount(0)
 await button(page,'Нет или не помню').click();await expect(verdict(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
 await button(page,'Сравнить снова').click();await button(page,'Да, цель была той же').click()
 await button(page,'Не могу подтвердить условия').click();await expect(verdict(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
 await button(page,'Подтверждаю условия').click();await verdict(page).getByRole('button',{name:'Не знаю',exact:true}).click()
 await button(page,'Не сравнивать сейчас').click();await expect(save(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
 await page.reload();await expect(panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости Moccamaster'})).toHaveCount(0)
 expect(await snapshot(page)).toEqual(before)
})
test('Moccamaster V4 changed source after explicit comparison rejects save, no side effects',async({page})=>{
 const {before,s}=await pair(page,'same');await explicitlyCompare(page)
 const changed=await page.evaluate(id=>{const key='brewmate.logs.v1';const rows=JSON.parse(localStorage.getItem(key)!);rows.find((x:BrewLog)=>x.id===id).notes='Новая заметка';const raw=JSON.stringify(rows);localStorage.setItem(key,raw);return raw},s.id)
 await save(page).click();await expect(panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости Moccamaster'})).toHaveCount(0)
 await expect(panel(page).getByRole('alert')).toContainText(/Сравнение изменилось|не сохранён/)
 expect(await snapshot(page)).toEqual({...before,'brewmate.logs.v1':changed})
})
