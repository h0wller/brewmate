import { expect,test,type Page } from '@playwright/test'
import { methodSteps } from '../src/beans/engine'
import type { Recipe } from '../src/types'
const cases = [
  {name:'Moccamaster 1L manual-prewet', method:'moccamaster',dose:60,water:1000,mode:'manual-prewet'},
  {name:'Moccamaster 1.25L standard', method:'moccamaster',dose:75,water:1250,mode:'standard'},
  {name:'V60',method:'v60',dose:15,water:250},
  {name:'Switch',method:'hario-switch',dose:15,water:250},
  {name:'French press',method:'french',dose:15,water:250},
] as const
const id='recovery-plan'
const key='brewmate.active-brew.v1:'+id
const button=(page:Page,name:string|RegExp)=>page.getByRole('button',{name,exact:typeof name==='string'})
const raw=(page:Page,k:string)=>page.evaluate(k=>localStorage.getItem(k),k)
const logs=(page:Page)=>page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.logs.v1')??'[]'))
async function setup(page:Page,width:number,item:typeof cases[number]){
  const recipe:Recipe={id,title:item.name,method:item.method,doseG:item.dose,waterG:item.water,tempC:94,createdAt:1,updatedAt:1,steps:methodSteps(item.method,item.dose,item.water,{bloom:35,...('mode' in item?{moccamasterMode:item.mode}:{})})}
  await page.setViewportSize({width,height:844})
  await page.addInitScript(recipe=>{if(!localStorage.getItem('brewmate.recipes.v1'))localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))},recipe)
  await page.goto('/#/brew/'+id)
  const notice=button(page,'Понятно');if(await notice.isVisible())await notice.click()
  await expect(button(page,'Старт')).toBeEnabled()
  await page.clock.install()
  return recipe
}
async function paused(page:Page){
  await button(page,'Старт').click()
  await page.clock.runFor(2500)
  await button(page,'Пауза').click()
  await expect(button(page,'Продолжить')).toBeEnabled()
}
for(const width of [320,390]) for(const item of cases){
  test(`unfinished plan cannot be edited · ${item.name} · ${width}px`,async({page})=>{
    const recipe=await setup(page,width,item)
    await paused(page)
    const draft=await raw(page,key)
    const recipes=await raw(page,'brewmate.recipes.v1')
    await button(page,/Изменить рецепт/).click()
    await page.getByLabel('Кофе, г',{exact:true}).fill(String(item.dose+5))
    await button(page,'Сохранить').click()
    await expect(page.getByText(/незавершённое заваривание/)).toBeVisible({timeout:1500})
    expect(await raw(page,'brewmate.recipes.v1')).toBe(recipes)
    expect(await raw(page,key)).toBe(draft)
    // Returning to the paused timer abandons a dirty recipe edit. Cancel must
    // keep both the editor and the original durable brew/recipe untouched.
    const editorUrl = page.url()
    const confirmations: string[] = []
    page.once('dialog',async dialog=>{confirmations.push(dialog.message());await dialog.dismiss()})
    await page.goto('/#/brew/'+id)
    await expect.poll(()=>page.url()).toBe(editorUrl)
    await expect(page.getByLabel('Кофе, г',{exact:true})).toHaveValue(String(item.dose+5))
    expect(confirmations).toEqual(['Есть несохранённые изменения рецепта. Выйти без сохранения?'])
    expect(await raw(page,'brewmate.recipes.v1')).toBe(recipes)
    expect(await raw(page,key)).toBe(draft)
    page.once('dialog',async dialog=>{confirmations.push(dialog.message());await dialog.accept()})
    await page.goto('/#/brew/'+id)
    await expect(button(page,'Продолжить')).toBeEnabled()
    expect(confirmations).toHaveLength(2)
    await button(page,/Закончить и записать в журнал/).click()
    await expect(page).toHaveURL(/#\/journal\//)
    const [cup]=await logs(page)
    expect(cup).toMatchObject({doseG:recipe.doseG,waterG:recipe.waterG,steps:recipe.steps,method:recipe.method})
    expect(cup.provenance.fields.doseG.kind).toBe('recipe_snapshot')
    expect(cup.durationS).toBeGreaterThan(0)
  })
  test(`confirmed journal save with failed draft cleanup is idempotent · ${item.name} · ${width}px`,async({page})=>{
    const recipe=await setup(page,width,item)
    if(item.method==='moccamaster') {
      await button(page,'Старт').click()
      await page.clock.fastForward((recipe.steps.reduce((sum,step)=>sum+step.duration,0)+1)*1000)
      await expect(button(page,/Записать в журнал/)).toHaveCount(0)
      await button(page,'Завершить заваривание').click()
    } else await paused(page)
    // Only removal of this active-draft key is refused; journal writes succeed.
    await page.evaluate(key=>{const remove=Storage.prototype.removeItem;Storage.prototype.removeItem=function(name){if(name===key)throw new DOMException('qa remove failure','QuotaExceededError');return remove.call(this,name)}},key)
    await button(page,item.method==='moccamaster'?/Записать в журнал/:/Закончить и записать в журнал/).click()
    await expect(page).toHaveURL(/#\/journal\//)
    const original=await raw(page,'brewmate.logs.v1')
    const [cup]=await logs(page)
    expect(original).not.toBeNull()
    const savedDraft=JSON.parse((await raw(page,key))!)
    expect(savedDraft.entryId).toBe(cup.id)
    await page.reload()
    await page.goto('/#/brew/'+id)
    await expect(button(page,'Открыть чашку')).toBeVisible({timeout:1500})
    await button(page,'Открыть чашку').click()
    await expect(page).toHaveURL(new RegExp('#/journal/'+cup.id+'$'))
    expect(await raw(page,'brewmate.logs.v1')).toBe(original)
    expect(await raw(page,key)).toBeNull()
  })
}
for(const width of [320,390]) for(const name of ['changed','unbound'] as const){
  test(`cannot mix an imported or unproven plan with existing draft · ${name} · ${width}px`,async({page})=>{
    await setup(page,width,cases[0])
    await paused(page)
    const draft=await page.evaluate(({key,name})=>{
      if(name==='changed'){
        const rows=JSON.parse(localStorage.getItem('brewmate.recipes.v1')!)
        rows[0].doseG=75;rows[0].waterG=1250;rows[0].updatedAt=Date.now()
        localStorage.setItem('brewmate.recipes.v1',JSON.stringify(rows))
      }else{
        const row=JSON.parse(localStorage.getItem(key)!)
        delete row.planWitness
        localStorage.setItem(key,JSON.stringify(row))
      }
      return localStorage.getItem(key)
    },{key,name})
    await page.reload()
    await expect(page.getByText(/Не удалось подтвердить исходный план/)).toBeVisible({timeout:1500})
    await expect(button(page,'Продолжить')).toHaveCount(0)
    await expect(button(page,'Старт')).toHaveCount(0)
    const download=page.waitForEvent('download')
    await button(page,'Скачать черновик').click()
    expect((await download).suggestedFilename()).toBe('brewmate-brew-draft.json')
    page.once('dialog',dialog=>dialog.dismiss())
    await button(page,'Удалить черновик').click()
    expect(await raw(page,key)).toBe(draft)
    expect(await logs(page)).toEqual([])
  })
}
