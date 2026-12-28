import { expect, test, type Page } from '@playwright/test'

test.use({ serviceWorkers: 'block' })
const recipe = {
  id: 'enso-fixture-recipe', title: 'V60 QA', method: 'v60', beanId: 'enso-fixture-bean',
  doseG: 15, waterG: 250, tempC: 93, createdAt: 1, updatedAt: 1,
  steps: [{duration:45,pourTo:45,note:'Предсмачивание'},{duration:45,pourTo:150,note:'Пролив'},{duration:90,pourTo:250,note:'Последний пролив'}],
}
const bean = {id: 'enso-fixture-bean', name: 'Руанда QA', createdAt: 1, updatedAt: 1}
const log = {id:'enso-fixture-cup', recipeId:recipe.id,title:recipe.title,method:recipe.method,beanId:bean.id,beanName:bean.name,doseG:15,waterG:250,tempC:93,steps:recipe.steps,startedAt:1000,createdAt:181000,durationS:180}
const actor = (page: Page) => page.locator('[data-living-enso]')
async function verifyActor(page: Page) {
  await expect(actor(page)).toHaveCount(1)
  await expect(actor(page)).toBeInViewport({ratio:.7})
  await expect(actor(page)).toHaveAttribute('data-enso-placement', /dock|anchor/)
  await expect(actor(page).locator('.ring-core')).toBeVisible()
  expect(await actor(page).locator('.ring-core').evaluate(el=>{
    const r=el.getBoundingClientRect()
    return r.width>=32 && r.height>=32
  })).toBe(true)
  const buttons = page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button')
  await expect(buttons).toHaveCount(4)
  expect(await buttons.evaluateAll(els=>els.every(el=>{
    const r=el.getBoundingClientRect()
    const label=el.querySelector('.bmux-nav-label')?.getBoundingClientRect()
    return r.width>=44 && r.height>=44 && !!label && label.left>=r.left-1 && label.right<=r.right+1 &&
      el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
  }))).toBe(true)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(()=>innerWidth))
}
for(const width of [320,390]) {
  test('one living Enso on every visited application route · '+width, async ({page},info)=>{
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Production Recipe32')
    await page.setViewportSize({width,height:width===320?568:844})
    await page.addInitScript(({recipe,bean,log})=>{
      localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]))
      localStorage.setItem('brewmate.skillLevel.v1','enthusiast')
    },{recipe,bean,log})
    await page.goto('/#/')
    await verifyActor(page)
    await actor(page).evaluate(el=>el.setAttribute('data-qa-identity','original'))
    // Actual app hash navigation, no synthetic visual or cloned actor.
    for(const [name,route] of [
      ['today','#/'],['journal','#/journal'],['lab','#/lab'],['recipes','#/recipes'],
      ['beans','#/beans'],['bean','#/beans/'+bean.id],['editor','#/brew/'+recipe.id+'/edit'],
      ['water','#/lab/water'],['grinder','#/grinder'],['grind','#/grind'],
      ['cupping','#/cupping'],['settings','#/settings'],['cup','#/journal/'+log.id],
      ['ready','#/brew/'+recipe.id],
    ]){
      const oldRoute=await page.evaluate(()=>location.hash)
      const oldContent=await page.locator('main').innerText()
      await page.evaluate(hash=>{location.hash=hash},route)
      await expect.poll(()=>page.evaluate(()=>location.hash)).toBe(route)
      if(oldRoute!==route) await expect.poll(()=>page.locator('main').innerText()).not.toBe(oldContent)
      await verifyActor(page)
      await expect(actor(page)).toHaveAttribute('data-qa-identity','original')
      await page.screenshot({path:info.outputPath(name+'-'+width+'.png')})
      await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
      await verifyActor(page)
      await page.screenshot({path:info.outputPath(name+'-'+width+'-scroll.png')})
    }
    const start=page.getByRole('button',{name:'Старт',exact:true})
    await start.scrollIntoViewIfNeeded()
    await expect(start).toBeVisible()
    await start.click()
    await expect(page.getByRole('button',{name:'Пауза',exact:true})).toBeVisible()
    await verifyActor(page)
    await expect(actor(page)).toHaveAttribute('data-qa-identity','original')
    await page.screenshot({path:info.outputPath('running-'+width+'.png')})
    await page.getByRole('button',{name:'Пауза',exact:true}).click()
    await verifyActor(page)
  })
  test('explicit Pro & reduced-motion choices preserved · '+width,async({page})=>{
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Production Recipe32')
    await page.setViewportSize({width,height:width===320?568:844})
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.addInitScript(recipe=>localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe])),recipe)
    await page.goto('/#/brew/'+recipe.id)
    // Non-staying reduced-motion cue still indicates the real first action.
    await expect(actor(page)).toHaveAttribute('data-enso-placement','anchor')
    await expect(actor(page).locator('#held-pointer')).toBeHidden()
    await expect(actor(page)).toHaveAttribute('data-enso-placement','dock',{timeout:5000})
    await page.evaluate(()=>{location.hash='#/settings'})
    await expect(actor(page)).toBeVisible()
    await expect(actor(page).locator('#held-pointer')).toBeHidden()
    await page.locator('summary').filter({hasText:'Подробность подсказок'}).click()
    const pro=page.getByRole('button',{name:'Профессионал',exact:true})
    await pro.click()
    await expect(actor(page)).toHaveCount(0)
    await page.getByRole('button',{name:'Любитель',exact:true}).click()
    await verifyActor(page)
    await expect(actor(page).locator('#held-pointer')).toBeHidden()
    await page.reload()
    await expect(actor(page)).toBeVisible()
  })
}
