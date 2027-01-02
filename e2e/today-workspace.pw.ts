import { expect, test, type Page, type Locator } from '@playwright/test'
import { brewPlanWitness } from '../src/brewlog/activeSession'
import type { Recipe } from '../src/types'

test.use({serviceWorkers:'block'})
const bean={id:'today-qa-bean',name:'Руанда QA',createdAt:1}
const v60:Recipe={id:'today-qa-v60',title:'Руанда · V60',method:'v60',beanId:bean.id,doseG:15,waterG:250,tempC:93,
  steps:[{duration:45,pourTo:45,note:'Предсмачивание'},{duration:45,pourTo:150,note:'Пролив'},{duration:90,pourTo:250,note:'Последний пролив'}],createdAt:1}
const sw:Recipe={...v60,id:'today-qa-switch',title:'Руанда · Switch',method:'hario-switch',
  steps:[{duration:80,pourTo:150,valve:'closed'},{duration:130,pourTo:250,valve:'open'}]}
const mm:Recipe={...v60,id:'today-qa-moccamaster',title:'Руанда · Moccamaster',method:'moccamaster',doseG:75,waterG:1250,tempC:94,
  steps:[{duration:20,pourTo:0,note:'Подготовь фильтр и кофе'},{duration:280,pourTo:1250,note:'Налей воду в резервуар'}]}
const draftKey=(r:Recipe)=>'brewmate.active-brew.v1:'+r.id
const actor=(page:Page)=>page.locator('[data-living-enso]')
async function verifyShell(page:Page) {
  await expect(actor(page)).toHaveCount(1)
  await expect(actor(page)).toBeInViewport({ratio:.7})
  await expect(page.locator('[data-enso-dock]')).toHaveCount(1)
  const nav=page.getByRole('navigation',{name:'Основная навигация'})
  await expect(nav.getByRole('button')).toHaveCount(4)
  await expect(nav.locator('[data-enso-dock]')).toHaveCount(0)
  expect(await nav.getByRole('button').evaluateAll(els=>{
    const widths=els.map(el=>el.getBoundingClientRect().width)
    return Math.max(...widths)-Math.min(...widths)<=1 && els.every(el=>{
      const r=el.getBoundingClientRect()
      const label=el.querySelector('.bmux-nav-label')?.getBoundingClientRect()
      return r.width>=44&&r.height>=44&&!!label&&label.left>=r.left-1&&label.right<=r.right+1&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))
    })
  })).toBe(true)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(()=>innerWidth))
}
async function hit(page:Page,control:Locator) {
  await expect(control).toBeInViewport({ratio:1})
  expect(await control.evaluate(el=>{
    const r=el.getBoundingClientRect(),nav=document.querySelector('.tabs')?.getBoundingClientRect()
    return r.height>=44&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2))&&(!nav||r.bottom<=nav.top-2)
  })).toBe(true)
  await verifyShell(page)
}
async function seed(page:Page,recipes:Recipe[],beans:typeof bean[],draft:{key:string;raw:string}|null=null) {
  await page.addInitScript(({recipes,beans,draft})=>{
    if(sessionStorage.getItem('today-qa-seeded'))return
    sessionStorage.setItem('today-qa-seeded','1')
    localStorage.setItem('brewmate.recipes.v1',JSON.stringify(recipes))
    localStorage.setItem('brewmate.beans.v1',JSON.stringify(beans))
    localStorage.setItem('brewmate.logs.v1','[]')
    if(draft)localStorage.setItem(draft.key,draft.raw)
  },{recipes,beans,draft})
}
for(const width of [320,390]) {
  test.describe('Today workspace '+width,()=>{
    test.use({viewport:{width,height:width===320?568:844}})
    test.skip(process.env.VITE_BM_RECIPE_STUDY!=='1','Recipe32 only')
    test('empty first cup, explicit alternative and direct cupping',async({page},info)=>{
      await seed(page,[],[])
      await page.goto('/#/')
      await expect(page.getByRole('heading',{name:'Сегодня',exact:true})).toBeVisible()
      await expect(page.locator('.today-focus')).toContainText('Время для кофе')
      await expect(page.locator('.wordmark')).toHaveCount(1)
      await expect(page.locator('.today-title').getByText('БЕТА',{exact:true})).toHaveCount(0)
      await hit(page,page.getByRole('button',{name:'Настройки',exact:true}))
      await expect(actor(page)).toHaveAttribute('data-enso-placement','anchor')
      const bag=page.getByRole('region',{name:'Новая пачка кофе'})
      const begin=page.getByRole('button',{name:'Заварить кофе',exact:true})
      const manual=bag.getByRole('button',{name:'Ввести вручную',exact:true})
      await hit(page,begin)
      await hit(page,manual)
      const addPhoto=bag.getByRole('button',{name:'Добавить фото пачки',exact:true})
      await hit(page,addPhoto)
      await expect(bag.getByRole('button',{name:'Камера',exact:true})).toHaveCount(0)
      await expect(bag.getByRole('button',{name:'Галерея',exact:true})).toHaveCount(0)
      const [chooser]=await Promise.all([page.waitForEvent('filechooser'),addPhoto.click()])
      expect(await chooser.element().getAttribute('capture')).toBeNull()
      expect(await chooser.element().getAttribute('accept')).toBe('image/*')
      await chooser.setFiles([])
      await expect(bag.getByRole('form')).toHaveCount(0)
      expect((await begin.boundingBox())!.y).toBeLessThan((await manual.boundingBox())!.y)
      expect(await begin.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe(await manual.evaluate(el=>getComputedStyle(el).backgroundColor))
      await hit(page,page.getByRole('button',{name:'Каппинг с друзьями',exact:true}))
      await hit(page,page.getByRole('button',{name:'История чашек',exact:true}))
      await page.screenshot({path:info.outputPath('01-empty.png')})
      await begin.click()
      await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible()
      await expect(page.getByRole('button',{name:'Создать свой рецепт',exact:true})).toBeVisible()
      expect(await page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))).toBe('[]')
      expect(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('brewmate.active-brew.v1:')))).toEqual([])
      await page.getByRole('button',{name:'Сегодня',exact:true}).click()
      await page.getByRole('button',{name:'Каппинг с друзьями',exact:true}).click()
      await expect(page.getByRole('heading',{name:'Каппинг',exact:true})).toBeVisible()
      await page.getByRole('button',{name:'Сегодня',exact:true}).click()
      await bag.getByRole('button',{name:'Ввести вручную',exact:true}).click()
      await bag.getByLabel('Название зерна').fill('Новая Руанда')
      await bag.getByRole('button',{name:'Подтвердить зерно',exact:true}).click()
      await expect(page.getByRole('heading',{name:'Новая Руанда',exact:true})).toBeVisible()
      expect(await page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))).toBe('[]')
    })
    for(const recipe of [v60,sw,mm]) test('returning '+recipe.method+' → correct idle plan and running',async({page},info)=>{
      await seed(page,[recipe],[bean])
      await page.goto('/#/')
      await expect(page.locator('.today-focus')).toBeVisible()
      await expect(actor(page)).toHaveAttribute('data-enso-placement','anchor')
      const cta=page.getByRole('button',{name:recipe.method==='v60'?'Открыть план':'Выбрать рецепт',exact:true})
      await hit(page,cta)
      await page.screenshot({path:info.outputPath('01-returning.png')})
      await cta.click()
      if(recipe.method!=='v60'){
        await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible()
        await page.locator('.library-record-primary').filter({hasText:recipe.title}).click()
      }
      await expect(page.getByRole('heading',{name:recipe.title,exact:true})).toBeVisible()
      await expect(page.getByRole('timer')).toBeVisible()
      const start=page.getByRole('button',{name:'Старт',exact:true})
      await hit(page,start)
      expect(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('brewmate.active-brew.v1:')))).toEqual([])
      await page.screenshot({path:info.outputPath('02-ready.png')})
      await start.click()
      await expect(page.getByRole('button',{name:'Пауза',exact:true})).toBeVisible()
      await verifyShell(page)
      await page.screenshot({path:info.outputPath('03-running.png')})
      await page.getByRole('button',{name:'Пауза',exact:true}).click()
      await verifyShell(page)
    })
    test('mixed library explicitly selects own method',async({page},info)=>{
      await seed(page,[v60,sw,mm],[bean])
      await page.goto('/#/')
      await expect(page.getByRole('button',{name:'Открыть план',exact:true})).toHaveCount(0)
      await expect(page.locator('.today-focus')).toContainText('Выбери рецепт')
      const choose=page.getByRole('button',{name:'Выбрать рецепт',exact:true})
      await hit(page,choose)
      await page.screenshot({path:info.outputPath('01-mixed-library.png')})
      await choose.click()
      await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible()
      await page.locator('.library-record-primary').filter({hasText:mm.title}).click()
      await expect(page.getByRole('heading',{name:mm.title,exact:true})).toBeVisible()
      await hit(page,page.getByRole('button',{name:'Старт',exact:true}))
      expect(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('brewmate.active-brew.v1:')))).toEqual([])
    })
    for(const mode of ['pause','done','opaque'] as const) test('existing '+mode+' keeps priority',async({page},info)=>{
      const raw=mode==='opaque'?'{"version":99,"raw":"opaque"}':JSON.stringify({version:1,recipeId:v60.id,status:mode,elapsed:mode==='done'?180:60,savedAt:10,samples:[],planWitness:brewPlanWitness(v60)})
      await seed(page,[v60],[bean],{key:draftKey(v60),raw})
      await page.goto('/#/')
      await expect(page.getByRole('button',{name:'Открыть план',exact:true})).toHaveCount(0)
      const action=page.getByRole('button',{name:mode==='opaque'?'Выбрать рецепт':(mode==='done'?'Записать в журнал':'Продолжить')+' · '+v60.title,exact:true})
      if(mode==='opaque') await expect(page.getByRole('status').filter({hasText:'Незавершённое заваривание'})).toBeVisible()
      await hit(page,action)
      await page.screenshot({path:info.outputPath('01-'+mode+'.png')})
      expect(await page.evaluate(k=>localStorage.getItem(k),draftKey(v60))).toBe(raw)
      await action.click()
      if(mode==='opaque'){
        await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible()
        expect(await page.evaluate(k=>localStorage.getItem(k),draftKey(v60))).toBe(raw)
      }else await expect(page.getByRole('heading',{name:v60.title,exact:true})).toBeVisible()
    })
  })
}
