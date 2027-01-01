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
const memory=(page:Page)=>panel(page).getByRole('region',{name:'Предыдущая сопоставимая проба Moccamaster'})
async function savePrior(page:Page,key:string,value:'better'|'worse'|'same'|'unknown'){
 await button(page,'Да, цель была той же').click();await button(page,'Подтверждаю условия').click()
 const labels={better:'Меньше',worse:'Больше',same:'Так же',unknown:'Не знаю'}
 await verdict(page).getByRole('button',{name:labels[value],exact:true}).click();await save(page).click()
 await expect(panel(page).getByRole('region',{name:'Сохранённый результат сравнения крепости Moccamaster'})).toContainText(labels[value])
 const stored=(await snapshot(page))[key];expect(JSON.parse(JSON.parse(stored).recordRaw).result).toBe(value);return stored
}
async function repeatSource(page:Page,s:BrewLog,profile='a'){
 await page.goto('/#/journal/'+s.id);await page.clock.fastForward(1000)
 const before=await snapshot(page);await button(page,'Создать рецепт').click()
 const dialog=page.getByRole('dialog',{name:'Какую воду взять для повтора?'})
 if(await dialog.isVisible())await dialog.getByRole('button',{name:/^План:/}).click()
 await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
 const copy=await snapshot(page),r=(JSON.parse(copy['brewmate.recipes.v1']) as Recipe[])[0]
 expect(copy['brewmate.trial-source.v1.'+r.id]).toBe(JSON.stringify([s.id,s.createdAt,'repeat']))
 expect(copy).toEqual({...before,'brewmate.recipes.v1':copy['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+r.id]:copy['brewmate.trial-source.v1.'+r.id]})
 const picker=page.getByRole('combobox',{name:/Вода для этой чашки/});await expect(picker).toHaveValue('');await picker.selectOption('profile:'+profile)
 await page.clock.fastForward(1000);await page.getByRole('button',{name:'Старт',exact:true}).click();await page.clock.fastForward(300000)
 await expect(page.getByRole('timer')).toHaveText('5:00');const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click()
 await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
 const after=await snapshot(page),rows=JSON.parse(after['brewmate.logs.v1']) as BrewLog[],n=rows[0]
 expect(rows).toHaveLength(3);expect(n.recipeId).toBe(r.id);expect(n.doseG).toBe(s.doseG);expect(n.startedAt).toBeGreaterThan(rows[1].createdAt)
 expect(n.waterSnapshot).toEqual(profile==='a'?water:other);expect(after).toEqual({...copy,'brewmate.logs.v1':after['brewmate.logs.v1']})
 await button(page,'Да').click();await button(page,'Меньше крепости').click()
 expect(await snapshot(page)).toEqual(after)
 return {n,before:after}
}
for(const value of ['better','worse','same','unknown'] as const)test('Moccamaster V4 memory '+value+' on genuine S/C/N',async({page},info)=>{
 const {s,c,key}=await pair(page,'same');const stored=await savePrior(page,key,value)
 const {n,before}=await repeatSource(page,s);expect(before[key]).toBe(stored)
 expect(JSON.parse(JSON.parse(stored).recordRaw).recordedAt).toBeLessThan(n.startedAt)
 await page.screenshot({path:info.outputPath('before-memory.png'),fullPage:true})
 console.log(JSON.stringify({value,source:s.id,child:c.id,current:n.id,prior:JSON.parse(JSON.parse(stored).recordRaw),text:await panel(page).innerText()}))
 await expect(memory(page)).toBeVisible()
 await expect(panel(page).locator('.guided-values')).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
 if(value==='same'||value==='unknown'){await expect(memory(page).getByRole('button',{name:'Да, сопоставимы',exact:true})).toHaveCount(0);return}
 await memory(page).getByRole('button',{name:'Да, сопоставимы',exact:true}).click();expect(await snapshot(page)).toEqual(before)
 const action=memory(page).getByRole('button',{name:value==='better'?/^Попробовать 28[.,]5 г$/:/^Повторить 30 г$/})
 await expect(action).toBeVisible()
 await action.click();await expect(page).toHaveURL(/#\/brew\/[^/]+$/)
 const after=await snapshot(page),r=(JSON.parse(after['brewmate.recipes.v1']) as Recipe[])[0]
 expect(r.doseG).toBe(value==='better'?28.5:30);expect(r.waterPlan).toEqual(water)
 expect(after).toEqual({...before,'brewmate.recipes.v1':after['brewmate.recipes.v1'],['brewmate.trial-source.v1.'+r.id]:JSON.stringify(value==='better'?[n.id,n.createdAt]:[n.id,n.createdAt,'repeat'])})
 await expect(page.getByRole('combobox',{name:/Вода для этой чашки/})).toHaveValue('')
})
test('Moccamaster V4 memory does not transfer to changed actual water',async({page})=>{
 const {s,key}=await pair(page,'same');await savePrior(page,key,'better');const {before}=await repeatSource(page,s,'b')
 await expect(memory(page)).toHaveCount(0);expect(await snapshot(page)).toEqual(before)
})
test('Moccamaster V4 invalidation after reaffirmation blocks action without changes',async({page})=>{
 const {s,c,key}=await pair(page,'same');await savePrior(page,key,'better');const {before}=await repeatSource(page,s)
 await memory(page).getByRole('button',{name:'Да, сопоставимы',exact:true}).click()
 const action=memory(page).getByRole('button',{name:/^Попробовать 28[.,]5 г$/})
 await expect(action).toBeVisible()
 const raw=await page.evaluate(id=>{const k='brewmate.logs.v1',rows=JSON.parse(localStorage.getItem(k)!);rows.find((x:BrewLog)=>x.id===id).notes='Новая заметка';const raw=JSON.stringify(rows);localStorage.setItem(k,raw);return raw},c.id)
 await action.click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
 await expect(panel(page).getByRole('alert')).toContainText(/Сравнение изменилось|недоступно/)
 expect(await snapshot(page)).toEqual({...before,'brewmate.logs.v1':raw})
 await expect(panel(page).locator('.guided-values')).toHaveCount(0)
})

// A valid later manual measurement can contradict the plan of either old cup.
// Synthetic sidecar fixtures use the exact anchors of cups brewed through UI.
async function reportDose(page:Page,cup:BrewLog,grams:number){
 await page.evaluate(({cup,grams})=>{
   const k='brewmate.extraction-records.v1',records=JSON.parse(localStorage.getItem(k)??'[]')
   const recordedAtMs=Date.now()
   records.push({version:1,id:'qa-dose-'+cup.id,logId:cup.id,cupAnchor:{createdAt:cup.createdAt,startedAt:cup.startedAt},measurement:{version:1,readings:[{source:'manual',instrument:'other-refractometer',tdsPercent:1.3,recordedAtMs}],selectedReadingIndex:0,actualDryDose:{grams,source:'user_reported',recordedAtMs}}})
   localStorage.setItem(k,JSON.stringify(records))
 },{cup,grams})
}
test('historical dose mismatch blocks falsely directional pair after reload',async({page})=>{
 const {s,c}=await pair(page,'same')
 // Source planned 30 but actual 28, child plan/actual 28.5: increase, not reduction.
 await reportDose(page,s,28);await reportDose(page,c,28.5)
 await page.reload()
 if(await button(page,'Да').isVisible())await button(page,'Да').click()
 if(await button(page,'Меньше крепости').isVisible())await button(page,'Меньше крепости').click()
 const before=await snapshot(page)
 await expect(panel(page).getByText('Не могу подтвердить сопоставимость чашек. Проверь условия перед новой пробой.',{exact:true})).toBeVisible()
 await expect(button(page,'Да, цель была той же')).toHaveCount(0)
 await expect(panel(page).locator('.guided-values')).toHaveCount(0)
 expect(await snapshot(page)).toEqual(before)
})
test('historical dose mismatch after confirmation blocks save without writing',async({page})=>{
 const {s,key}=await pair(page,'same')
 await button(page,'Да, цель была той же').click();await button(page,'Подтверждаю условия').click()
 await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
 await reportDose(page,s,28)
 const before=await snapshot(page)
 await save(page).click()
 await expect(panel(page).getByRole('alert')).toContainText(/Сравнение изменилось|сопоставимость/)
 expect((await snapshot(page))[key]).toBeUndefined()
 expect(await snapshot(page)).toEqual(before)
})
test('historical dose mismatch after memory reaffirmation blocks reuse without writing',async({page})=>{
 const {s,c,key}=await pair(page,'same');await savePrior(page,key,'better')
 await repeatSource(page,s)
 await memory(page).getByRole('button',{name:'Да, сопоставимы',exact:true}).click()
 const action=memory(page).getByRole('button',{name:/^Попробовать 28[.,]5 г$/})
 await expect(action).toBeVisible()
 await reportDose(page,c,29)
 const before=await snapshot(page)
 await action.click()
 await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
 await expect(panel(page).getByRole('alert')).toContainText(/Сравнение изменилось|недоступно/)
 expect(await snapshot(page)).toEqual(before)
 await expect(memory(page)).toHaveCount(0)
})
