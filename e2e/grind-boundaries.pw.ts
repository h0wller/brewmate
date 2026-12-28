import { expectControlContrast } from './control-contrast'
import { expect,test } from '@playwright/test'

const recipe = {id:'existing',title:'V60',method:'v60',doseG:15,waterG:240,tempC:92,steps:[{duration:30,pourTo:240}],createdAt:1,updatedAt:2}
const known = {setting:'48 кликов',grinder:{id:'timemore-c3-esp',label:'My grinder',profileId:'01234567-89ab-4cde-8f01-23456789abcd'}}
const future = {...known,grinder:{...known.grinder,futureCalibration:{zero:3}}}
const futureLabel = {...known,grinder:{...known.grinder,label:{name:'My grinder',locale:'ru'}}}
const journal = {...recipe,id:'cup',title:'Сохранённая чашка',recipeId:recipe.id,startedAt:1,durationS:120,grind:future}
const keys = ['brewmate.recipes.v1','brewmate.logs.v1','brewmate.deleted.v1']
test.use({serviceWorkers:'block'})
for(const width of [320,390]){
  test(`incompatible grind refuses repeat and import without writes at ${width}px`, async({page,context})=>{
    await page.setViewportSize({width,height:844})
    await page.addInitScript(({recipe,journal})=>{
      if(localStorage.getItem('qa137'))return
      localStorage.setItem('qa137','yes');localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe],null,2));localStorage.setItem('brewmate.logs.v1',JSON.stringify([journal],null,2));localStorage.setItem('brewmate.deleted.v1','{}')
    },{recipe,journal})
    await page.goto('/#/journal/cup')
    await expect(page.getByRole('heading',{name:journal.title})).toBeVisible()
    const snapshot=()=>page.evaluate(keys=>keys.map(k=>localStorage.getItem(k)),keys)
    const before=await snapshot()
    await context.setOffline(true)
    await expect(page.getByText('План записи неполный или повреждён — повтор недоступен.')).toBeVisible()
    await expect(page.getByRole('button',{name:'Создать рецепт',exact:true})).toHaveCount(0)
    expect(await snapshot()).toEqual(before)
    await context.setOffline(false)
    await page.goto('/#/settings')
    const section=page.getByRole('region',{name:'Резервная копия'});await expect(section).toBeVisible()
    const notesBefore=await snapshot()
    await page.evaluate(keys=>{
      const writes:string[]=[];Object.assign(window,{qaGrindWrites:writes});const set=Storage.prototype.setItem,remove=Storage.prototype.removeItem
      Storage.prototype.setItem=function(k,v){if(keys.includes(k))writes.push(k);return set.call(this,k,v)}
      Storage.prototype.removeItem=function(k){if(keys.includes(k))writes.push(k);return remove.call(this,k)}
    },keys)
    const upload=async(raw:unknown)=>{
      const [chooser]=await Promise.all([page.waitForEvent('filechooser'),section.getByRole('button',{name:'Загрузить из файла'}).click()])
      await chooser.setFiles({name:'qa137.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(raw))})
    }
    await upload({app:'brewmate',version:1,recipes:[{...recipe,id:'future-recipe',grind:future}]})
    await expect(section.getByRole('status')).toContainText('несовместимые данные помола')
    expect(await snapshot()).toEqual(notesBefore)
    expect(await page.evaluate(()=>(window as unknown as {qaGrindWrites:string[]}).qaGrindWrites)).toEqual([])
    await upload({recipes:[{...recipe,id:'future-label',grind:futureLabel}]})
    await expect(section.getByRole('status')).toContainText('несовместимые данные помола')
    expect(await snapshot()).toEqual(notesBefore)
    expect(await page.evaluate(()=>(window as unknown as {qaGrindWrites:string[]}).qaGrindWrites)).toEqual([])
    await upload({recipes:[{...recipe,id:'legacy-recipe',grind:'48 кликов'}]})
    await expect(section.getByRole('status')).toContainText('Импорт завершён')
    const after=await snapshot()
    expect(JSON.parse(after[0]!)).toEqual(expect.arrayContaining([recipe,expect.objectContaining({id:'legacy-recipe',grind:{setting:'48 кликов'}})]))
    expect(JSON.parse(after[0]!).map((row: {id:string}) => row.id).sort()).toEqual(['existing','legacy-recipe'])
    expect(JSON.parse(after[1]!)).toEqual([journal])
  })
}

test('remote incompatible grind never reaches POST or PATCH',async({page})=>{
  await page.addInitScript(recipe=>{
    if(localStorage.getItem('qa137-sync'))return
    localStorage.setItem('qa137-sync','yes');localStorage.setItem('brewmate.recipes.v1',JSON.stringify([recipe],null,2));localStorage.setItem('brewmate.sync.v1',JSON.stringify({url:'https://sync.example',anonKey:'synthetic-key',code:'BM-TEST-TEST-TEST'}))
  },recipe)
  const writes:string[]=[];let reads=0
  await page.route('**/rest/v1/sync*',route=>{
    const method=route.request().method();const headers={'access-control-allow-origin':'*','access-control-allow-methods':'GET,POST,PATCH,OPTIONS','access-control-allow-headers':route.request().headers()['access-control-request-headers']??'*'}
    if(method==='OPTIONS')return route.fulfill({status:204,headers})
    if(method==='GET'){reads++;return route.fulfill({json:[{data:{recipes:[{...recipe,id:'remote',grind:futureLabel}]},updated_at:'2026-01-01T00:00:00.000Z'}],headers})}
    writes.push(method);return route.fulfill({json:[{id:'BM-TEST-TEST-TEST'}],headers})
  })
  await page.goto('/#/settings')
  const snapshot=()=>page.evaluate(keys=>keys.map(k=>localStorage.getItem(k)),keys)
  const before=await snapshot()
  await page.getByRole('button',{name:'Обновить журнал'}).click()
  await expect(page.getByText(/На сервере есть несовместимые данные помола/)).toBeVisible()
  expect(reads).toBe(1);expect(writes).toEqual([]);expect(await snapshot()).toEqual(before)
})

for (const width of [320,390]) test('Drogheria manual reading without inferred clicks at '+width, async ({page},info)=>{
  await page.setViewportSize({width,height:width===320?568:844})
  await page.goto('/#/grinder')
  await page.getByPlaceholder(/Comandante, Timemore/).fill('EDR85023')
  await page.getByRole('button',{name:'Eureka Drogheria MCD4',exact:true}).click()
  const manual=page.locator('.grinder-dial input')
  await expect(page.getByText('Шкала: деления')).toBeVisible()
  await expect(manual).toHaveValue('')
  await manual.fill('5,8')
  await page.reload()
  await expect(manual).toHaveValue('5,8')
  await expectControlContrast(manual)
  await page.getByRole('button',{name:'Перенести настройку'}).click()
  const source=page.getByLabel('Исходная настройка')
  await expect(source).toHaveValue('')
  await source.fill('24')
  await expectControlContrast(source)
  const note=page.getByText(/Для Drogheria нет проверенного перевода/)
  await expect(note).toBeVisible()
  await expect(page.getByText(/3[.,]8 дел/)).toHaveCount(0)
  await note.evaluate(el=>el.scrollIntoView({block:'center'}))
  await page.screenshot({path:info.outputPath('dial.png')})
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width)
  await page.getByRole('button',{name:'Моя настройка'}).click()
  await expect(manual).toHaveValue('5,8')
})

test('transfer shows an estimate or «нет данных» and never writes the profile', async ({page})=>{
  await page.setViewportSize({width:320,height:568})
  await page.goto('/#/grinder')
  await page.getByPlaceholder(/Comandante, Timemore/).fill('Timemore C3')
  await page.getByRole('button',{name:'Timemore C3',exact:true}).click()
  const saved=()=>page.evaluate(()=>localStorage.getItem('brewmate.grinder.v1'))
  const before=await saved()
  await page.getByRole('button',{name:'Перенести настройку'}).click()
  const source=page.getByLabel('Исходная настройка')
  await source.fill('24')
  await expect(page.locator('.grinder-transfer')).toContainText('≈ 15 кл.')
  await expect(page.locator('.grinder-transfer')).toContainText('ориентир, не измерение')
  for(const odd of ['500','1-4-5','как обычно']){
    await source.fill(odd)
    await expect(page.locator('.grinder-nodata')).toHaveText('нет данных')
    await expect(page.locator('.grinder-transfer')).not.toContainText('≈')
  }
  expect(await saved()).toBe(before)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
})
