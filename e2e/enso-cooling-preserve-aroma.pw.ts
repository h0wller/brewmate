import {expect,test} from '@playwright/test'
import type {Recipe} from '../src/types'

const cooling='Проверить сладость при остывании. Сравни сладость тёплой и остывшей чашки'
const grinder={id:'timemore-c3-esp',label:'Моя кофемолка',profileId:'01234567-1234-4321-8123-456789abcdef'}
const water={name:'Профиль A',gh:60,alkalinity:30,tds:100}
const lot={id:'quality-lot',name:'Кения',origin:'Кения',roastDate:'2026-10-10',notes:'',createdAt:1}
for(const method of ['v60','hario-switch','moccamaster'] as const)for(const aroma of [false,true])test(`initial cooling comparison · ${method} · ${aroma?'preserve aroma':'no aroma selected'}`,async({page},info)=>{
  const plan:Recipe={id:'quality-plan',title:'Тестовая чашка',method,createdAt:1,beanId:lot.id,beanRoastDate:lot.roastDate,waterPlan:water,grind:{size:'medium',grinder,setting:'24 клика'},...(method==='v60'?{doseG:15,waterG:250,tempC:93,steps:[{duration:45,pourTo:45},{duration:45,pourTo:150},{duration:90,pourTo:250}]}:method==='hario-switch'?{doseG:15,waterG:250,tempC:92,steps:[{duration:120,pourTo:250,valve:'closed'},{duration:60,pourTo:250,valve:'open'}]}:{doseG:30,waterG:500,tempC:0,steps:[{duration:300,pourTo:500}]})}
  await page.setViewportSize({width:390,height:844})
  await page.addInitScript(({plan,lot,water})=>{
    if(localStorage.getItem('brewmate.recipes.v1'))return
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify([plan]));localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]));localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([{...water,id:'a'}]));localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:plan.grind?.grinder,calibration:{}}))
  },{plan,lot,water})
  await page.goto('/#/recipes');const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  await page.getByText(plan.title,{exact:true}).click();await page.clock.install();await page.clock.pauseAt((await page.evaluate(()=>Date.now()))+1000)
  const actual=page.getByRole('combobox',{name:/Вода для этой чашки/});if(await actual.isVisible())await actual.selectOption('profile:a')
  await page.getByRole('button',{name:'Старт',exact:true}).click()
  if(method==='hario-switch'){await page.clock.fastForward(121000);await page.clock.fastForward(59000)}else await page.clock.fastForward(method==='moccamaster'?300000:180000)
  await expect(page.getByRole('timer')).toHaveText(method==='moccamaster'?'5:00':'3:00')
  const finish=page.getByRole('button',{name:'Завершить заваривание',exact:true});if(await finish.isVisible())await finish.click()
  await page.getByRole('button',{name:/Записать в журнал/}).click();await expect(page).toHaveURL(/#\/journal\/[^/]+$/)
  const panel=page.getByRole('region',{name:'Быстрая оценка'}),button=(name:string)=>panel.getByRole('button',{name,exact:true})
  const raw=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(k=>[k,localStorage.getItem(k)!])))
  const before=await raw();await expect(button('Да')).toBeVisible();await button('Да').click()
  await panel.locator('.taste-liked > summary').click();const liked=panel.getByRole('group',{name:'Что понравилось',exact:true});if(aroma)await liked.getByRole('button',{name:'Аромат',exact:true}).click();await expect(liked.getByRole('button',{pressed:true})).toHaveText(aroma?['Аромат']:[])
  if(!await button('Больше сладости').isVisible())await panel.locator('.guided-goal-choice > summary').click()
  await button('Больше сладости').click();if(await button('Равномерно').isVisible())await button('Равномерно').click()
  const guided=panel.locator('.taste-guided');const copy=guided.locator(':scope > p.small').filter({hasText:'Проверить сладость при остывании'})
  await expect(copy).toBeVisible();await expect(copy).toContainText(cooling);expect(await raw()).toEqual(before)
  const text=await copy.innerText();console.log({method,aroma,text});await panel.screenshot({path:info.outputPath('screen.png')})
  const comparison=text.split('Недостаток сладости')[0]
  if(aroma)expect(comparison).toMatch(/сравни.*сладост.*аромат|сравни.*аромат.*сладост/i)
  else expect(comparison).not.toMatch(/аромат/i)
})
