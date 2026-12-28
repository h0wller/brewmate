import { calibrationField } from './grinder-helpers'
import { expect,test,type Page } from '@playwright/test'
import { openSoloCupping } from '../qa/fixtures/open-solo-cupping'
import { readFile } from 'node:fs/promises'
import { emptyLot } from '../src/cupping/sca'
const CKEY='brewmate.cupping.v1', GKEY='brewmate.grindchecks.v1', PKEY='brewmate.grinder.v1'
test.beforeEach(async({request})=>{expect((await request.post('/__e2e/switch',{data:{version:'v1'}})).ok()).toBe(true)})
const read=async(page:Page,key:string)=>page.evaluate(k=>localStorage.getItem(k),key)
const openCreate=async(page:Page,title:string)=>{
  await openSoloCupping(page,'sca')
  await page.getByRole('textbox',{name:'Название',exact:true}).fill(title)
}
const create=async(page:Page,title:string)=>{
  await openCreate(page,title); await page.getByRole('button',{name:'Создать',exact:true}).click()
  await expect(page.getByRole('heading',{name:new RegExp(title+' · SCA')})).toBeVisible()
}

test('corrupt exact bytes survive StrictMode mount, reload and attempted creation',async({page,context})=>{
  const corrupt='{protected-synthetic-json'
  await context.addInitScript(({keys,corrupt})=>{if(!localStorage.getItem('qa-seeded')){for(const key of keys)localStorage.setItem(key,corrupt);localStorage.setItem('qa-seeded','1')}},{keys:[CKEY,GKEY,PKEY],corrupt})
  await page.goto('/#/cupping')
  await expect(page.getByRole('heading',{level:1,name:/Каппинг/})).toBeVisible()
  for(const key of [CKEY,GKEY,PKEY]) expect(await read(page,key)).toBe(corrupt)
  const [download]=await Promise.all([page.waitForEvent('download'),page.getByRole('button',{name:'Скачать исходные данные раздела'}).click()])
  const path=await download.path();expect(await readFile(path,'utf8')).toBe(corrupt)
  await openCreate(page,'Не потерять ввод')
  await page.getByRole('button',{name:'Создать',exact:true}).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('textbox',{name:'Название',exact:true})).toHaveValue('Не потерять ввод')
  await page.reload()
  for(const key of [CKEY,GKEY,PKEY]) expect(await read(page,key)).toBe(corrupt)
})

test('two real tabs: stale create is visibly refused; fresh session untouched',async({page,context})=>{
  await page.goto('/#/cupping');await openCreate(page,'Старый черновик B')
  const writer=await context.newPage();await writer.goto('/#/cupping');await create(writer,'Свежая A')
  const before=await read(writer,CKEY);expect(JSON.parse(before!)).toHaveLength(1)
  await page.getByRole('button',{name:'Создать',exact:true}).click()
  await expect(page.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('textbox',{name:'Название',exact:true})).toHaveValue('Старый черновик B')
  expect(await read(writer,CKEY)).toBe(before)
  await writer.getByRole('button',{name:'← Каппинги'}).click();await create(writer,'Вторая A')
  await writer.reload();expect(JSON.parse((await read(writer,CKEY))!)).toHaveLength(2)
})

test('import adopts committed baseline; subsequent creation persists after reload',async({page})=>{
  await page.goto('/#/settings')
  const session={id:'imported-session',title:'Импорт A',form:'sca',createdAt:100,updatedAt:100,lots:[emptyLot('Лот 1')]}
  await page.locator('input[type=file]').first().setInputFiles({name:'fixture.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({version:1,sessions:[session],recipes:[],beans:[],logs:[],grindChecks:[],deleted:{},dialInProfiles:[],photoProfiles:[]}))})
  await expect(page.getByText(/^✅ Импорт завершён/)).toBeVisible()
  await page.evaluate(()=>location.hash='/cupping')
  await expect(page.getByText('Импорт A',{exact:true})).toBeVisible()
  await create(page,'После импорта')
  await page.reload()
  const rows=JSON.parse((await read(page,CKEY))!);expect(rows.map((s:{title:string})=>s.title).sort()).toEqual(['Импорт A','После импорта'].sort())
})


test('guarded profile edits persist twice and stale tab cannot overwrite',async({page,context})=>{
  await page.goto('/#/grinder')
  await page.getByRole('button',{name:'1Zpresso JX',exact:true}).click()
  const other=await context.newPage();await other.goto('/#/grinder')
  const field=await calibrationField(page,'medium')
  await field.fill('22 клика');await field.fill('24 клика')
  const raw=await read(page,PKEY);expect(JSON.parse(raw!).calibration.medium).toBe('24 клика')
  await (await calibrationField(other,'medium')).fill('15 кликов')
  await expect(other.getByRole('alert')).toBeVisible()
  expect(await read(page,PKEY)).toBe(raw)
  await page.reload();await calibrationField(page,'medium');await expect(field).toHaveValue('24 клика')
})
