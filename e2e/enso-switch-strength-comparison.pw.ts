import {expect,test,type Page} from '@playwright/test'
import type {BrewLog,Recipe} from '../src/types'

const grinder={id:'timemore-c3-esp',label:'Своя',profileId:'11111111-1111-4111-8111-111111111111'}
const water={name:'Мой профиль',gh:60,alkalinity:30,tds:100}
const other={name:'Другой профиль',gh:70,alkalinity:35,tds:130}
const lot={id:'switch-strength-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
const plan:Recipe={id:'switch-strength-plan',title:'Switch · сравнение крепости',method:'hario-switch',doseG:23,waterG:383,tempC:93,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},steps:[{duration:120,pourTo:383,valve:'closed'},{duration:60,pourTo:383,valve:'open'}],createdAt:1}
const panel=(page:Page)=>page.getByRole('region',{name:'Быстрая оценка'})
const button=(page:Page,name:string)=>panel(page).getByRole('button',{name,exact:true})
const raw=(page:Page)=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(key=>[key,localStorage.getItem(key)!])))
const proposal=(page:Page)=>panel(page).locator('.guided-values:visible')
const verdict=(page:Page)=>panel(page).getByRole('group',{name:/крепост.*исходной чашк/i})
async function pair(page:Page, mode:'same'|'same-water'|'different-water'|'late'|'early'|'other-goal'='same'){
  await page.setViewportSize(mode==='same'?{width:320,height:568}:{width:390,height:844})
  await page.addInitScript(({plan,lot,water,other})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'},{...other,id:'b'}]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]))
  },{plan,lot,water,other})
  await page.goto('/#/recipes')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click()
  await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  async function brew(second:boolean){
    const picker=page.getByRole('combobox',{name:/Вода для этой чашки/});await expect(picker).toHaveValue('')
    if(mode==='different-water'||mode==='same-water') await picker.selectOption(second&&mode==='different-water'?'profile:b':'profile:a')
    await page.clock.fastForward(1000)
    await page.getByRole('button',{name:'Старт',exact:true}).click()
    if(second&&mode==='early'){
      await page.clock.fastForward(30_000)
      await expect(page.getByRole('timer')).toHaveText('0:30')
      await page.getByRole('button',{name:'Пауза',exact:true}).click()
      await page.getByRole('button',{name:/Закончить и записать в журнал/}).click()
    }else{
      await page.clock.fastForward(121_000)
      await expect(page.locator('.steps [aria-current="step"]')).toContainText('Клапан: открой вручную')
      const seconds=second&&mode==='late'?780:180
      await page.clock.fastForward((seconds-121)*1000)
      await expect(page.getByRole('timer')).toHaveText(seconds===780?'13:00':'3:00')
      const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click()
      await page.getByRole('button',{name:/Записать в журнал/}).click()
    }
    await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
    const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
    await button(page,study?'Да':'Доработать').click()
    await button(page,second&&mode==='other-goal'?'Больше сладости':'Меньше крепости').click()
  }
  await brew(false)
  await expect(proposal(page)).toContainText(/21[.,]8 г/)
  await button(page,'Попробовать этот вариант').click()
  await brew(true)
  const before=await raw(page),[c,s]=JSON.parse(before['brewmate.logs.v1']) as BrewLog[]
  expect([s.doseG,c.doseG,s.waterG,c.waterG]).toEqual([23,21.8,383,383])
  expect(c.steps).toEqual(plan.steps);expect(s.steps).toEqual(plan.steps)
  expect(before['brewmate.trial-source.v1.'+c.recipeId]).toBe(JSON.stringify([s.id,s.createdAt]))
  return {before,c,s}
}
test('Switch linked dose-only trial asks comparison rather than another dose decrease',async({page},info)=>{
  const {before,c,s}=await pair(page)
  console.log(JSON.stringify({source:s.doseG,child:c.doseG,visible:await panel(page).innerText(),numeric:await proposal(page).allTextContents()}))
  await panel(page).screenshot({path:info.outputPath('switch-linked-review.png')})
  // RED: exact second timer-produced cup currently offers another -5% step.
  await expect(proposal(page)).toHaveCount(0)
  await expect(button(page,'Да, цель была той же')).toBeVisible()
  await expect(verdict(page)).toHaveCount(0)
  await button(page,'Нет или не помню').click()
  await expect(panel(page)).toContainText('Сравнение пропущено. Ничего не записано.')
  await expect(proposal(page)).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
  await button(page,'Сравнить снова').click()
  await button(page,'Да, цель была той же').click()
  await expect(panel(page)).toContainText('Фактическая вода не записана.')
  await button(page,'Не могу подтвердить условия').click()
  await expect(verdict(page)).toHaveCount(0)
  await expect(proposal(page)).toHaveCount(0)
  await button(page,'Подтверждаю условия').click()
  for(const label of ['Меньше','Так же','Больше','Не знаю']){
    await verdict(page).getByRole('button',{name:label,exact:true}).click()
    await expect(panel(page)).toContainText('Оценка временная, не записана.')
    await expect(panel(page)).toContainText('Не предлагаю новую дозу автоматически.')
    await expect(proposal(page)).toHaveCount(0)
    await expect(button(page,'Сохранить результат')).toHaveCount(0)
    expect(await raw(page)).toEqual(before)
  }
  await button(page,'Не сравнивать сейчас').click()
  await expect(panel(page)).toContainText('Сравнение пропущено. Ничего не записано.')
  await expect(proposal(page)).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})
test('Switch selected water equal is still transient, not durable memory',async({page})=>{
  const {before}=await pair(page,'same-water')
  await button(page,'Да, цель была той же').click()
  await expect(panel(page)).toContainText('Профили фактической воды совпадают, это не замер её состава.')
  await button(page,'Подтверждаю условия').click();await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
  await expect(panel(page)).toContainText('Оценка временная, не записана.')
  await expect(button(page,'Сохранить результат')).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})
test('Switch changed actual water blocks comparison and further number',async({page})=>{
  const {before}=await pair(page,'different-water')
  await expect(panel(page)).toContainText('Не могу подтвердить сопоставимость чашек.')
  await expect(proposal(page)).toHaveCount(0);await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})
test('Switch changed goal does not reuse a strength review',async({page})=>{
  const {before}=await pair(page,'other-goal')
  await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  await expect(verdict(page)).toHaveCount(0)
  expect(await raw(page)).toEqual(before)
})
test('Switch delayed timer keeps unchanged repeat guidance, no linked review',async({page})=>{
  const {before}=await pair(page,'late')
  await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  await expect(proposal(page)).toHaveCount(0)
  await expect(panel(page)).toContainText('Сначала повтори исходный план')
  expect(await raw(page)).toEqual(before)
})
test('Switch stale grinder after choosing comparison refuses confirmation',async({page})=>{
  const {before}=await pair(page)
  await button(page,'Да, цель была той же').click()
  await page.evaluate(()=>localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:{id:'timemore-c3-esp',label:'Другая',profileId:'22222222-2222-4222-8222-222222222222'},calibration:{}})))
  const changed=await raw(page)
  await button(page,'Подтверждаю условия').click()
  await expect(panel(page)).toContainText('Сравнение изменилось.')
  await expect(verdict(page)).toHaveCount(0)
  await expect(proposal(page)).toHaveCount(0)
  expect(await raw(page)).toEqual(changed)
  expect(changed['brewmate.recipes.v1']).toBe(before['brewmate.recipes.v1'])
})

test('Switch early linked timer permits only unchanged repeat, no further dose',async({page})=>{
  const {before}=await pair(page,'early')
  await expect(proposal(page)).toHaveCount(0)
  await expect(button(page,'Да, цель была той же')).toHaveCount(0)
  await expect(panel(page)).toContainText('Сначала повтори исходный план')
  expect(await raw(page)).toEqual(before)
})
for(const mutation of ['grinder','link','decision'] as const) test('Switch other-tab '+mutation+' invalidates a selected transient result immediately',async({page,context})=>{
  const {c,s}=await pair(page)
  await button(page,'Да, цель была той же').click()
  await button(page,'Подтверждаю условия').click()
  await verdict(page).getByRole('button',{name:'Меньше',exact:true}).click()
  await expect(panel(page)).toContainText('Оценка временная, не записана.')
  const other=await context.newPage()
  try {
    await other.goto('/#/recipes')
    await expect(other.getByText(plan.title,{exact:true})).toBeVisible()
    const before=await raw(page)
    const changed=await other.evaluate(({mutation,c,s})=>{
      const key=mutation==='grinder'?'brewmate.grinder.v1':mutation==='link'?'brewmate.trial-source.v1.'+c.recipeId:'brewmate.decision.v1.'+JSON.stringify([s.id,s.createdAt])
      if(mutation==='grinder')localStorage.setItem(key,JSON.stringify({grinder:{id:'timemore-c3-esp',label:'Другая',profileId:'22222222-2222-4222-8222-222222222222'},calibration:{}}))
      else if(mutation==='link')localStorage.removeItem(key)
      else localStorage.setItem(key,'Не повторять')
      return {key,value:localStorage.getItem(key)}
    },{mutation,c,s})
    await expect(verdict(page)).toHaveCount(0)
    await expect(panel(page)).not.toContainText('Оценка временная, не записана.')
    await expect(panel(page)).toContainText('Не могу подтвердить сопоставимость чашек.')
    await expect(proposal(page)).toHaveCount(0)
    const expected={...before}
    if(changed.value===null)delete expected[changed.key]
    else expected[changed.key]=changed.value
    expect(await raw(page)).toEqual(expected)
  } finally {await other.close()}
})
