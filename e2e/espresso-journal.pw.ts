import {expect,test} from '@playwright/test'

const key='brewmate.espresso-shots.v1'
const context={version:1,lot:{id:'lot',name:'Тест',createdAt:1,roastDate:'2025-02-01'},
  water:{id:'water',name:'Вода',gh:70},machine:'M',basket:'B',temperatureC:92,pressureBar:9,
  grind:{grinder:{id:'eureka-drogheria',label:'Моя',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'5.1'}}
const source={id:'first',recordedAt:100,source:'user_reported',doseG:18,beverageG:36,seconds:28,tdsPercent:9,context}
const child={...source,id:'trial',recordedAt:200,beverageG:37,seconds:null,tdsPercent:null,
  trialOf:{contract:'espresso-output-v1',shotId:source.id,recordedAt:100,expectedOutputG:37.8}}
const pair=JSON.stringify({version:2,shots:[source,child]})

for(const width of [320,390])test('espresso journal · finish a linked trial after reopening '+width,async({page})=>{
  await page.setViewportSize({width,height:740})
  await page.goto('/#/journal')
  const notice=page.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  const replace=(value:string)=>page.evaluate(({key,value})=>localStorage.setItem(key,value),{key,value})
  const snapshot=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
  await replace(pair)
  await page.reload()
  const row=page.locator('.espresso-journal details').filter({hasText:'Проба исходной чашки'})
  await row.locator('summary').click()
  await expect(row).toContainText('Нет данных')
  const before=await snapshot()
  const open=row.getByRole('button',{name:'Оценить сохранённую пробу'})
  await expect(open).toBeVisible()
  await open.click()
  const save=row.getByRole('button',{name:'Сохранить результат сравнения'})
  await row.getByRole('combobox',{name:'Резкость'}).selectOption('unknown')
  await row.getByRole('combobox',{name:'Приятные свойства'}).selectOption('preserved')
  for(const name of [/Хотел уменьшить/,/Подготовка одинаковая/,/Изменил только выход/])await row.getByLabel(name).check()
  await expect(save).toBeDisabled()
  await row.getByRole('button',{name:'Пропустить'}).click()
  expect(await snapshot()).toEqual(before)
  await open.click()
  await row.getByRole('combobox',{name:'Резкость'}).selectOption(width===320?'less':'same')
  await row.getByRole('combobox',{name:'Приятные свойства'}).selectOption('preserved')
  await row.getByLabel(/Хотел уменьшить/).check()
  await row.getByLabel(/Подготовка/).check()
  await expect(save).toBeDisabled()
  await row.getByLabel(/Изменил только выход/).check()
  expect(await snapshot()).toEqual(before)
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true)
  await save.click()
  const effect=width===320?'Резкость уменьшилась':'Резкость не изменилась'
  await expect(row).toContainText(effect)
  const after=await snapshot()
  expect(after).toEqual({...before,[key]:after[key]})
  const journal=JSON.parse(after[key])
  expect(journal.shots).toEqual([source,child])
  expect(journal).toMatchObject({version:3,outcomes:[{childId:'trial',goal:'sharp',sharpness:width===320?'less':'same',pleasant:'preserved'}]})
  await page.reload()
  await row.locator('summary').click()
  await expect(row).toContainText(effect)
  await expect(open).toHaveCount(0)
  expect((await snapshot())[key]).toBe(after[key])
})

test('espresso journal · changed context or replaced anchor cannot inherit answers',async({page})=>{
  await page.goto('/#/journal')
  const replace=(value:string)=>page.evaluate(({key,value})=>localStorage.setItem(key,value),{key,value})
  const open=page.getByRole('button',{name:'Оценить сохранённую пробу'})
  const show=async(value:string)=>{
    await replace(value)
    await page.reload()
    const notice=page.getByRole('button',{name:'Понятно',exact:true})
    if(await notice.isVisible())await notice.click()
    await page.locator('.espresso-journal details').filter({hasText:'Проба исходной чашки'}).locator('summary').click()
  }
  await show(JSON.stringify({version:2,shots:[source,{...child,context:{...context,water:{...context.water,gh:80}}}]}))
  await expect(open).toHaveCount(0)
  await show(pair)
  await open.click()
  await page.getByRole('combobox',{name:'Резкость'}).selectOption('less')
  await page.getByRole('combobox',{name:'Приятные свойства'}).selectOption('preserved')
  for(const name of [/Хотел уменьшить/,/Подготовка одинаковая/,/Изменил только выход/])await page.getByLabel(name).check()
  // Simulate storage replacement without a notification before the write lock.
  const stale=JSON.stringify({version:2,shots:[{...source,seconds:27},child]})
  await replace(stale)
  await page.getByRole('button',{name:'Сохранить результат сравнения'}).click()
  await expect(page.getByText(/не соответствует сохранённым чашкам/)).toBeVisible()
  expect(await page.evaluate(key=>localStorage.getItem(key),key)).toBe(stale)
})
