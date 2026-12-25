import { expect,test,type Page } from '@playwright/test'
const RKEY='brewmate.recipes.v1', DKEY='brewmate.deleted.v1'
const plan={method:'v60',doseG:15,waterG:250,tempC:93,steps:[{duration:180,pourTo:250}],createdAt:100,updatedAt:100}
const a={...plan,id:'a',title:'План A'}, b={...plan,id:'b',title:'План B'}
async function read(page:Page){return JSON.parse((await page.evaluate(key=>localStorage.getItem(key),RKEY))!)}
const save=(page:Page)=>page.getByRole('button',{name:'Сохранить',exact:true})
const title=(page:Page)=>page.getByLabel('Название',{exact:true})
test.beforeEach(async({request,context,page})=>{expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true);await context.addInitScript(({key,a,b})=>{if(!localStorage.getItem('qa-recipes')){localStorage.setItem(key,JSON.stringify([a,b]));localStorage.setItem('qa-recipes','1')}},{key:RKEY,a,b});await page.goto('/#/brew/a/edit')})

test('editor refusal preserves input and retries after write failure',async({page})=>{
  await title(page).fill('Моя новая настройка')
  await page.evaluate(key=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k===key && (globalThis as any).qaFail)throw new DOMException('quota','QuotaExceededError');return original.call(this,k,v)};(globalThis as any).qaFail=true},RKEY)
  await save(page).click();await expect(page.getByText('Не удалось сохранить рецепт. Проверьте хранилище; правки остались в форме.')).toBeVisible();await expect(title(page)).toHaveValue('Моя новая настройка');expect(await read(page)).toEqual([a,b])
  await page.evaluate(()=>{(globalThis as any).qaFail=false});await save(page).click();await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible();expect((await read(page)).find((r:any)=>r.id==='a').title).toBe('Моя новая настройка')
})

test('editor unrelated update rebases only by explicit click',async({page,context})=>{
  await title(page).fill('Моя правка A');const other=await context.newPage();await other.goto('/#/recipes')
  await other.evaluate(({key,a,b})=>localStorage.setItem(key,JSON.stringify([a,{...b,title:'Чужая правка B',updatedAt:200}])),{key:RKEY,a,b})
  await save(page).click();await expect(page.getByRole('button',{name:'Обновить список и сохранить'})).toBeVisible();expect((await read(page))[0].title).toBe('План A')
  await page.getByRole('button',{name:'Обновить список и сохранить'}).click();await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible();expect((await read(page)).map((r:any)=>r.title)).toEqual(['Моя правка A','Чужая правка B'])
})

test('editor same-ID conflict copies explicitly without overwriting fresh original',async({page,context})=>{
  await title(page).fill('Мой черновик');const other=await context.newPage();await other.goto('/#/recipes');const fresh={...a,title:'Свежий A',updatedAt:200}
  await other.evaluate(({key,fresh,b})=>localStorage.setItem(key,JSON.stringify([fresh,b])),{key:RKEY,fresh,b})
  await save(page).click();await expect(page.getByRole('button',{name:'Сохранить как новый'})).toBeVisible();await expect(title(page)).toHaveValue('Мой черновик');expect(await read(page)).toEqual([fresh,b])
  await page.getByRole('button',{name:'Сохранить как новый'}).click();await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible();const records=await read(page);expect(records).toHaveLength(3);expect(records.find((r:any)=>r.id==='a')).toEqual(fresh);expect(records.find((r:any)=>r.title==='Мой черновик').id).not.toBe('a')
})

test('editor deleted ID never resurrects and draft can be copied',async({page,context})=>{
  await title(page).fill('Мой новый план');const other=await context.newPage();await other.goto('/#/recipes');await other.evaluate(({key,del,b})=>{localStorage.setItem(del,JSON.stringify({a:200}));localStorage.setItem(key,JSON.stringify([b]))},{key:RKEY,del:DKEY,b})
  await save(page).click();await expect(page.getByText('Рецепт удалён в другой вкладке. Ваши правки остались в форме.')).toBeVisible();expect(await read(page)).toEqual([b]);await page.getByRole('button',{name:'Сохранить как новый'}).click();await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible();expect((await read(page)).some((r:any)=>r.id==='a')).toBe(false);expect(await page.evaluate(k=>localStorage.getItem(k),DKEY)).toBe('{"a":200}')
})


test('editor rebase refuses if target changes before the explicit click',async({page,context})=>{
  await title(page).fill('Мой черновик');const other=await context.newPage();await other.goto('/#/recipes')
  const changedB={...b,title:'Новый B',updatedAt:200};await other.evaluate(({key,a,changedB})=>localStorage.setItem(key,JSON.stringify([a,changedB])),{key:RKEY,a,changedB})
  await save(page).click();await expect(page.getByRole('button',{name:'Обновить список и сохранить'})).toBeVisible()
  const changedA={...a,title:'Новый A',updatedAt:300};await other.evaluate(({key,changedA,changedB})=>localStorage.setItem(key,JSON.stringify([changedA,changedB])),{key:RKEY,changedA,changedB})
  await page.getByRole('button',{name:'Обновить список и сохранить'}).click();await expect(page.getByRole('button',{name:'Сохранить как новый'})).toBeVisible();await expect(title(page)).toHaveValue('Мой черновик');expect(await read(page)).toEqual([changedA,changedB])
})

test('editor delete and favorites report failed writes without publishing changes',async({page})=>{
  await page.evaluate(key=>{const original=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k===key)throw new DOMException('quota','QuotaExceededError');return original.call(this,k,v)}},RKEY)
  await page.getByRole('button',{name:'Удалить рецепт',exact:true}).click();await expect(page.getByText('Не удалось удалить рецепт. Запись не изменена.')).toBeVisible();expect(await read(page)).toEqual([a,b]);expect(await page.evaluate(k=>localStorage.getItem(k),DKEY)).toBeNull()
  await page.evaluate(()=>location.hash='/recipes');const favorite=page.locator('.recipe-card').filter({hasText:'План A'}).getByRole('button',{name:'В избранное',exact:true})
  await favorite.click();await expect(page.getByText('Не удалось изменить избранное. Рецепт не изменён.')).toBeVisible();await expect(favorite).toHaveAttribute('aria-pressed','false');expect(await read(page)).toEqual([a,b])
})

// New junction: a previous conflict offer is not permission to save newly
// invalid masses. Both retry paths must keep their original witness.
for (const kind of ['copy','rebase'] as const) test(`editor ${kind} refuses invalid mass entered after conflict offer`,async({page,context})=>{
  await title(page).fill('Мой исправляемый черновик')
  const other=await context.newPage();await other.goto('/#/recipes')
  const changed=kind==='copy' ? [{...a,title:'Свежий A',updatedAt:200},b] : [a,{...b,title:'Свежий B',updatedAt:200}]
  await other.evaluate(({key,changed})=>localStorage.setItem(key,JSON.stringify(changed)),{key:RKEY,changed})
  await save(page).click()
  const retry=page.getByRole('button',{name:kind==='copy'?'Сохранить как новый':'Обновить список и сохранить',exact:true})
  await expect(retry).toBeVisible()
  const mass=page.getByRole('textbox',{name:'Вода, г',exact:true})
  await mass.fill('')
  await retry.press('Enter')
  await expect(mass).toBeFocused()
  await expect(mass).toHaveAttribute('aria-invalid','true')
  expect(await read(page)).toEqual(changed)
  await expect(title(page)).toHaveValue('Мой исправляемый черновик')
  await mass.fill('250')
  await retry.click()
  await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible()
  const saved=await read(page)
  expect(saved.find((r:{title:string})=>r.title==='Мой исправляемый черновик')).toMatchObject({doseG:15,waterG:250})
  if(kind==='copy') {
    expect(saved).toHaveLength(3)
    expect(saved.find((r:{id:string})=>r.id==='a')).toEqual(changed[0])
  } else {
    expect(saved).toHaveLength(2)
    expect(saved.find((r:{id:string})=>r.id==='b')).toEqual(changed[1])
  }
  await other.close()
})

for (const width of [320,390]) for (const dirty of [false,true]) {
  test(`failed save Back asks exactly once for ${dirty ? 'dirty' : 'clean'} draft at ${width}px`, async ({page}) => {
    await page.setViewportSize({width,height:780})
    // Start from a same-document application history entry, not a direct URL.
    await page.getByRole('navigation',{name:'Основная навигация'}).getByRole('button',{name:'Рецепты',exact:true}).click()
    await page.locator('.recipe-card').filter({hasText:'План A'}).getByRole('link').click()
    await page.getByRole('button',{name:/Изменить рецепт/}).click()
    const original = await page.evaluate(key=>localStorage.getItem(key),RKEY)
    const expectedTitle = dirty ? 'Моя несохранённая правка' : a.title
    if (dirty) await title(page).fill(expectedTitle)
    await page.evaluate(key=>{
      const native=Storage.prototype.setItem
      Object.assign(window,{qaWriteAttempts:0})
      Storage.prototype.setItem=function(k,v){
        if(k===key){
          const state=window as unknown as {qaWriteAttempts:number}
          state.qaWriteAttempts++
          throw new DOMException('quota','QuotaExceededError')
        }
        return native.call(this,k,v)
      }
    },RKEY)
    await save(page).click()
    await expect(page.getByText('Не удалось сохранить рецепт. Проверьте хранилище; правки остались в форме.')).toBeVisible()
    const attempts = () => page.evaluate(()=> (window as unknown as {qaWriteAttempts:number}).qaWriteAttempts)
    expect(await attempts()).toBe(1)
    const dialogs:string[]=[]
    let discard=false
    page.on('dialog',async d=>{
      dialogs.push(d.message())
      if(discard) await d.accept()
      else await d.dismiss()
    })
    const back=page.getByRole('button',{name:'← Назад',exact:true})
    await back.click()
    await expect.poll(()=>new URL(page.url()).hash).toBe('#/brew/a/edit')
    await expect(title(page)).toHaveValue(expectedTitle)
    expect(dialogs).toHaveLength(1)
    expect(await page.evaluate(key=>localStorage.getItem(key),RKEY)).toBe(original)
    expect(await attempts()).toBe(1)
    discard=true
    await back.click()
    await expect(page.getByRole('heading',{name:'План A',exact:true})).toBeVisible()
    expect(dialogs).toHaveLength(2)
    expect(await page.evaluate(key=>localStorage.getItem(key),RKEY)).toBe(original)
    expect(await attempts()).toBe(1)
  })
}

for (const width of [320,390]) test(`failed save Back protects dirty direct entry from another local document at ${width}px`, async ({page}) => {
  await page.setViewportSize({width,height:780})
  await page.goto('/?qa-back-witness=1#/recipes')
  const previousDocument = await page.evaluate(()=>performance.timeOrigin)
  // Different search parameters force a real document navigation, without an
  // external site. Its Back cannot be intercepted by the editor's hash guard.
  await page.goto('/?qa-back-witness=2#/brew/a/edit')
  expect(await page.evaluate(()=>performance.timeOrigin)).not.toBe(previousDocument)
  await title(page).fill('Черновик после прямого входа')
  const original = await page.evaluate(key=>localStorage.getItem(key),RKEY)
  await page.evaluate(key=>{
    const native=Storage.prototype.setItem
    Storage.prototype.setItem=function(k,v){
      if(k===key) throw new DOMException('quota','QuotaExceededError')
      return native.call(this,k,v)
    }
  },RKEY)
  await save(page).click()
  await expect(page.getByText('Не удалось сохранить рецепт. Проверьте хранилище; правки остались в форме.')).toBeVisible()
  const dialogs:string[]=[]
  let discard=false
  page.on('dialog',async d=>{
    dialogs.push(d.message())
    if(discard) await d.accept()
    else await d.dismiss()
  })
  const back=page.getByRole('button',{name:'← Назад',exact:true})
  await back.click()
  await expect.poll(()=>new URL(page.url()).search).toBe('?qa-back-witness=2')
  await expect(title(page)).toHaveValue('Черновик после прямого входа')
  expect(dialogs).toHaveLength(1)
  expect(await page.evaluate(key=>localStorage.getItem(key),RKEY)).toBe(original)
  discard=true
  await back.click()
  await expect(page.getByRole('heading',{name:'Рецепты',exact:true})).toBeVisible()
  await expect.poll(()=>new URL(page.url()).search).toBe('?qa-back-witness=1')
  expect(dialogs).toHaveLength(2)
  expect(await page.evaluate(key=>localStorage.getItem(key),RKEY)).toBe(original)
})
