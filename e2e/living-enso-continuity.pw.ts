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
  // The transformed SVG box may extend beyond its visible ring. Check the
  // parked original art/feet themselves, not a permissive box ratio.
  if(await actor(page).getAttribute('data-enso-placement')==='dock'){
    const geometry=await actor(page).evaluate(el=>{
      const slot=document.querySelector('[data-enso-dock]')!
      const toolbar=slot.closest('.study-masthead:not(.today-study-badge),.today-title,.timer-links')
      const box=slot.getBoundingClientRect()
      const top=Math.max(0,window.visualViewport?.offsetTop??0,toolbar?parseFloat(getComputedStyle(toolbar).top)||0:0)
      const bottom=Math.min(box.bottom,(window.visualViewport?.offsetTop??0)+(window.visualViewport?.height??innerHeight))
      const ring=el.querySelector('.ring-core')!.getBoundingClientRect()
      const legs=el.querySelector('#walking-legs')!.getBoundingClientRect()
      const track=toolbar?.querySelector('.study-stage-track')?.getBoundingClientRect()
      const intersects=(a:DOMRect,b:DOMRect)=>a.left<b.right-.5&&a.right>b.left+.5&&a.top<b.bottom-.5&&a.bottom>b.top+.5
      // The actor deliberately rests above its own stationary dock
      // action. All other toolbar controls must remain unobscured.
      const overlaps=Array.from(toolbar?.querySelectorAll('button,a')??[]).filter(control=>!control.classList.contains('living-enso-dock-action')).some(control=>{
        const rect=control.getBoundingClientRect()
        return [ring,legs].some(bound=>intersects(bound,rect))
      })
      return {ringTop:ring.top,ringBottom:ring.bottom,legsTop:legs.top,legsBottom:legs.bottom,top,bottom,trackTop:track?.top??bottom,overlaps}
    })
    expect(geometry.ringTop).toBeGreaterThanOrEqual(geometry.top-.5)
    expect(geometry.legsTop).toBeGreaterThanOrEqual(geometry.top-.5)
    expect(geometry.ringBottom).toBeLessThanOrEqual(Math.min(geometry.bottom,geometry.trackTop)+.5)
    expect(geometry.legsBottom).toBeLessThanOrEqual(Math.min(geometry.bottom,geometry.trackTop)+.5)
    expect(geometry.overlaps).toBe(false)
  }
  const buttons = page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button')
  await expect(buttons).toHaveCount(4)
  await expect(page.locator('.tabs [data-enso-dock]')).toHaveCount(0)
  await expect(page.locator('[data-enso-dock]')).toHaveCount(1)
  expect(await buttons.evaluateAll(els=>{
    const widths=els.map(el=>el.getBoundingClientRect().width)
    return Math.max(...widths)-Math.min(...widths)<=1 && els.every(el=>{
    const r=el.getBoundingClientRect()
    const label=el.querySelector('.bmux-nav-label')?.getBoundingClientRect()
    return r.width>=44 && r.height>=44 && !!label && label.left>=r.left-1 && label.right<=r.right+1 &&
      el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
  })})).toBe(true)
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
    for(const [name,route,heading] of [
      ['today','#/','Сегодня'],['journal','#/journal','Журнал'],['lab','#/lab','Лаборатория'],['recipes','#/recipes','Рецепты'],
      ['beans','#/beans','Зерно 🫘'],['bean','#/beans/'+bean.id,bean.name],['editor','#/brew/'+recipe.id+'/edit','Редактирование рецепта'],
      ['water','#/lab/water','Вода'],['grinder','#/grinder','Моя кофемолка'],['grind','#/grind','Помощь с помолом'],
      ['cupping','#/cupping','Каппинг'],['settings','#/settings','Настройки'],['cup','#/journal/'+log.id,log.title],
      ['ready','#/brew/'+recipe.id,''],
    ]){
      await page.evaluate(hash=>{location.hash=hash},route)
      await expect.poll(()=>page.evaluate(()=>location.hash)).toBe(route)
      // A URL change alone does not establish that the real route mounted.
      if(heading) await expect(page.getByRole('heading',{level:1,name:heading,exact:true})).toBeVisible()
      if(name==='cup') {
        await expect(page.locator('.log-view')).toBeVisible()
        await expect(page.getByRole('heading',{name:'Как получилась чашка?'})).toBeVisible()
      }
      if(name==='ready') {
        await expect(page.locator('.brew-clock')).toBeVisible()
        await expect(page.getByRole('timer')).toBeVisible()
        await expect(page.getByRole('button',{name:'Старт',exact:true})).toBeVisible()
      }
      await page.evaluate(()=>window.scrollTo(0,0))
      await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeLessThanOrEqual(1)
      await verifyActor(page)
      await expect(actor(page)).toHaveAttribute('data-qa-identity','original')
      await page.screenshot({path:info.outputPath(name+'-'+width+'.png')})
      const scrollable=await page.evaluate(()=>document.documentElement.scrollHeight-document.documentElement.clientHeight>1)
      if(scrollable){
        await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
        await expect.poll(()=>page.evaluate(()=>Math.abs(document.documentElement.scrollHeight-document.documentElement.clientHeight-window.scrollY))).toBeLessThanOrEqual(1)
        await verifyActor(page)
        await expect(actor(page)).toHaveAttribute('data-qa-identity','original')
        await page.screenshot({path:info.outputPath(name+'-'+width+'-scroll.png')})
      }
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

test('parked original Enso fits the sticky header on 320×520',async({page},info)=>{
  test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Production Recipe32')
  await page.setViewportSize({width:320,height:520})
  await page.addInitScript(({bean,log})=>{
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
    localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]))
  },{bean,log})
  await page.goto('/#/journal/'+log.id)
  await expect(page.getByRole('heading',{name:log.title,exact:true})).toBeVisible()
  await page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
  await expect.poll(()=>page.evaluate(()=>window.scrollY)).toBeGreaterThan(0)
  await expect(actor(page)).toHaveAttribute('data-enso-placement','dock')
  await verifyActor(page)
  await page.screenshot({path:info.outputPath('parked-short-320.png')})
})

for (const width of [320,390]) {
  test('dark Enso gestures retain visible connecting limbs and do not capture controls · '+width,async({page},info)=>{
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Production Recipe32')
    await page.setViewportSize({width,height:width===320?568:844})
    await page.addInitScript(({recipe,bean,log})=>{
      localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]))
    },{recipe,bean,log})
    for(const [route,surface,action] of [
      ['#/brew/'+recipe.id,'.guided-clock [data-enso-cue]','Старт'],
      ['#/journal/'+log.id,'.study-cup-question','Нет'],
    ]){
      await page.goto('/'+route)
      const guide=actor(page)
      await expect(guide).toHaveCount(1)
      await expect(guide).toHaveAttribute('aria-hidden','true')
      await expect(guide).toHaveCSS('pointer-events','none')
      await expect(guide).toHaveAttribute('data-on-dark','')
      const pointer=guide.locator('#held-pointer')
      await expect(pointer).toBeVisible()
      await expect.poll(()=>pointer.evaluate(el=>Number(getComputedStyle(el).opacity))).toBeGreaterThan(.9)
      const contrast=await page.locator(surface).evaluate(card=>{
        const color=(css:string)=>css.match(/[\d.]+/g)!.slice(0,3).map(Number)
        const lum=(rgb:number[])=>rgb.map(c=>c/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
          .reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0)
        const bg=lum(color(getComputedStyle(card).backgroundColor))
        return ['#pointer-arm','#pointer-brace'].map(selector=>{
          const fg=lum(color(getComputedStyle(document.querySelector(selector)!).stroke))
          return (Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)
        })
      })
      expect(contrast.every(ratio=>ratio>=3),String(contrast)).toBe(true)
      await page.screenshot({path:info.outputPath(action+'-gesture.png')})
      const button=page.getByRole('button',{name:action,exact:true})
      await button.click()
      if(action==='Старт') await expect(page.getByRole('button',{name:'Пауза',exact:true})).toBeVisible()
      else await expect(guide).toHaveAttribute('data-enso-placement','dock')
      await expect(guide).toHaveCount(1)
    }
  })
}

test.describe('stationary contextual dock',()=>{
  test.use({hasTouch:true})
  const dockAction=(page:Page)=>page.getByRole('button',{name:'Enso: перейти к текущей подсказке',exact:true})
  const scrollAway=(page:Page)=>page.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight))
  const raw=(page:Page)=>page.evaluate(()=>JSON.stringify(Object.entries(localStorage)))
  for(const width of [320,390]) {
    test('only live context is focusable without changing timer or cup · '+width,async({page},info)=>{
      test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Production Recipe32')
      await page.setViewportSize({width,height:width===320?568:844})
      await page.addInitScript(({recipe,bean,log})=>{
        localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
        localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
        localStorage.setItem('brewmate.logs.v1',JSON.stringify([log]))
      },{recipe,bean,log})
      await page.goto('/#/brew/'+recipe.id+'/edit')
      await expect(page.getByRole('heading',{name:'Редактирование рецепта',exact:true})).toBeVisible()
      await expect(dockAction(page)).toHaveCount(0) // saved editor has no live cue or hint
      await page.goto('/#/brew/'+recipe.id)
      await expect(actor(page).locator('#held-pointer')).toBeVisible()
      await expect(dockAction(page)).toHaveCount(0) // no moving hit target
      await scrollAway(page)
      await expect(dockAction(page)).toBeVisible({timeout:8000})
      await expect(actor(page)).toHaveAttribute('data-enso-placement','dock')
      expect(await dockAction(page).evaluate(el=>{
        const r=el.getBoundingClientRect()
        return r.width>=44&&r.height>=44&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
      })).toBe(true)
      const before=await raw(page)
      const time=await page.getByRole('timer').innerText()
      if(width===320) { await dockAction(page).tap() }
      else {
        await page.getByRole('button',{name:/Изменить рецепт/}).focus()
        await page.keyboard.press('Tab')
        await expect(dockAction(page)).toBeFocused()
        await page.keyboard.press('Enter')
      }
      await expect(page.locator('.guided-clock [data-enso-target]')).toBeFocused()
      await expect(page.locator('.guided-clock [data-enso-target]')).toBeInViewport({ratio:1})
      await expect(page.getByRole('timer')).toHaveText(time)
      expect(await raw(page)).toBe(before)
      await expect(actor(page)).toHaveCount(1)
      await expect(actor(page)).toHaveAttribute('aria-hidden','true')
      await page.screenshot({path:info.outputPath('timer-context-focused.png')})
      await page.getByRole('button',{name:'Старт',exact:true}).click()
      await page.getByRole('button',{name:'Пауза',exact:true}).click()
      await expect(dockAction(page)).toHaveCount(0)
      await page.goto('/#/journal/'+log.id)
      await expect(page.getByRole('heading',{name:'Хочешь улучшить?'})).toBeVisible()
      // The tall phone can show the entire compact receipt. Expand actual
      // stored brew details before scrolling away from the question.
      await page.getByText('Детали заваривания',{exact:true}).click()
      await scrollAway(page)
      await expect(dockAction(page)).toBeVisible()
      const cupBefore=await raw(page)
      if(width===390) await dockAction(page).tap()
      else {
        await page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Рецепты'}).focus()
        await page.keyboard.press('Tab')
        await expect(dockAction(page)).toBeFocused()
        await page.keyboard.press('Space')
      }
      await expect(page.getByRole('heading',{name:'Хочешь улучшить?'})).toBeFocused()
      await expect(page.getByRole('heading',{name:'Хочешь улучшить?'})).toBeInViewport({ratio:1})
      expect(await raw(page)).toBe(cupBefore)
      await expect(page.getByRole('button',{name:'Да',exact:true})).toHaveAttribute('aria-pressed','false')
      await expect(page.getByRole('button',{name:'Нет',exact:true})).toHaveAttribute('aria-pressed','false')
      await page.screenshot({path:info.outputPath('cup-context-focused.png')})
      await page.getByRole('button',{name:'Да',exact:true}).click()
      await page.getByRole('button',{name:'Меньше крепости',exact:true}).click()
      // This legacy fixture's timer provenance is unknown. The real flow
      // question owns Enso until the operator explicitly answers it.
      await expect(page.getByRole('heading',{name:'Как шёл слив после последнего вливания?'})).toHaveAttribute('data-enso-target','')
      await page.getByRole('group',{name:'Что было на самом деле'}).getByRole('button',{name:'Равномерно'}).click()
      const proposal=page.locator('.study-proposal-heading [data-enso-target]')
      await expect(proposal).toHaveText('Уменьши дозу')
      await scrollAway(page)
      await expect(dockAction(page)).toBeVisible()
      const proposalBefore=await raw(page)
      await dockAction(page).tap()
      await expect(proposal).toBeFocused()
      await expect(proposal).toBeInViewport({ratio:1})
      expect(await raw(page)).toBe(proposalBefore)
      await page.screenshot({path:info.outputPath('proposal-context-focused.png')})
      await page.getByRole('button',{name:'Не сейчас',exact:true}).click()
      await expect(dockAction(page)).toHaveCount(0)
      await expect(actor(page)).toHaveCount(1)
    })
  }
  test('a navigation gap cannot activate a stale dock target',async({page})=>{
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Production Recipe32')
    await page.setViewportSize({width:320,height:568})
    await page.emulateMedia({reducedMotion:'reduce'})
    await page.addInitScript(recipe=>localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe])),recipe)
    await page.goto('/#/brew/'+recipe.id)
    await expect(dockAction(page)).toBeVisible({timeout:8000})
    const before=await raw(page)
    const result=await dockAction(page).evaluate(el=>{
      // The URL can change before the hashchange handler accepts it. This
      // synchronous race intentionally keeps the previous DOM mounted.
      history.pushState(history.state,'','#/recipes')
      ;(el as HTMLButtonElement).click()
      return document.activeElement?.hasAttribute('data-enso-target')??false
    })
    expect(result).toBe(false)
    expect(await raw(page)).toBe(before)
    await page.evaluate(()=>window.dispatchEvent(new HashChangeEvent('hashchange')))
    await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible()
    await expect(dockAction(page)).toHaveCount(0)
  })
  test('bean-derived editor can focus its real unsaved-plan hint without saving',async({page},info)=>{
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Production Recipe32')
    await page.setViewportSize({width:320,height:568})
    await page.addInitScript(({bean,recipe})=>{
      localStorage.setItem('brewmate.beans.v1',JSON.stringify([bean]))
      localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe]))
    },{bean,recipe})
    await page.goto('/#/beans/'+bean.id)
    const button=(name:string)=>page.getByRole('button',{name,exact:true})
    await page.getByRole('combobox',{name:'Метод заваривания',exact:true}).selectOption('v60')
    await page.getByRole('textbox',{name:'Своя доза, г'}).fill('15')
    await button('Создать рецепт').click()
    await expect(page.getByRole('heading',{name:'Новый рецепт',exact:true})).toBeVisible()
    const hint=page.getByRole('complementary',{name:'Подсказка Enso'})
    await expect(hint).toContainText('Исходный несохранённый план')
    const before=await raw(page)
    await dockAction(page).tap()
    await expect(hint).toBeFocused()
    await expect(hint).toBeInViewport({ratio:.8})
    expect(await raw(page)).toBe(before)
    await page.screenshot({path:info.outputPath('editor-unsaved-hint-focused.png')})
    await hint.getByRole('button',{name:'Скрыть подсказку Enso'}).click()
    await expect(dockAction(page)).toHaveCount(0)
  })
  test('confirmed rendered hint is the only fallback and dismissal removes it',async({page})=>{
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Production Recipe32')
    await page.setViewportSize({width:320,height:568})
    await page.addInitScript(log=>{
      // No complete repeat plan. Existing route-specific water observation
      // still has a confirmed, visible Enso guidance aside.
      localStorage.setItem('brewmate.logs.v1',JSON.stringify([{...log,steps:[],waterTdsBand:'low'}]))
    },log)
    await page.goto('/#/journal/'+log.id)
    const hint=page.getByRole('complementary',{name:'Подсказка Enso'})
    await expect(dockAction(page)).toHaveCount(0) // hint is inside closed native disclosure
    await page.getByText('Измерения TDS и EY',{exact:true}).click()
    await expect(hint).toBeVisible()
    await expect(hint).toContainText('Низкий TDS')
    await expect(dockAction(page)).toBeVisible()
    const before=await raw(page)
    await dockAction(page).focus()
    await dockAction(page).press('Enter')
    await expect(hint).toBeFocused()
    await expect(hint).toBeInViewport({ratio:.8})
    expect(await raw(page)).toBe(before)
    await hint.getByRole('button',{name:'Скрыть подсказку Enso'}).click()
    await expect(hint).toHaveCount(0)
    await expect(dockAction(page)).toHaveCount(0)
    await expect(actor(page)).toHaveCount(1)
  })
})
