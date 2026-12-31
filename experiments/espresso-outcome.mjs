// Standalone regression. BM_CHROMIUM_PATH=/usr/bin/chromium node experiments/espresso-outcome.mjs <local-origin>
// Save gate: explicitly reconfirm the original unpleasant sharpness and goal,
// same preparation and tasting temperature. Re-read both immutable anchors and
// full context before commit. Missing or changed facts cannot qualify the pair.
// A third independent matching shot may test repeatability only. Never advance
// the target again or transfer this verdict to a different setup.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {chromium} from 'playwright'

const origin=new URL(process.argv[2])
assert(['localhost','127.0.0.1'].includes(origin.hostname))
const browser=await chromium.launch({executablePath:process.env.BM_CHROMIUM_PATH})
try{
  const context=await browser.newContext({baseURL:origin.origin,viewport:{width:390,height:844}})
  const page=await context.newPage()
  const button=name=>page.getByRole('button',{name,exact:true})
  const bytes=()=>page.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
  const key='brewmate.espresso-shots.v1'
  const grinder={id:'timemore-c3-esp',label:'Ручная',profileId:'01234567-1234-4321-8123-456789abcdef'}
  const lot={id:'lot',name:'Кения',createdAt:1,roastDate:'2026-10-10'}
  const water={id:'w',name:'Вода A',gh:60,alkalinity:30,tds:100}
  await page.addInitScript(({lot,water,grinder})=>{
    localStorage.setItem('brewmate.beans.v1',JSON.stringify([lot]))
    localStorage.setItem('brewmate.water-profiles.v1',JSON.stringify([water]))
    localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder,calibration:{}}))
  },{lot,water,grinder})
  await page.goto('/#/lab/espresso')
  if(await button('Понятно').isVisible())await button('Понятно').click()
  const form=name=>page.getByRole('form',{name})
  async function conditions(f){
    await f.getByText('Условия шота',{exact:true}).click()
    await f.getByLabel('Лот зерна').selectOption('lot')
    await f.getByLabel('Профиль воды').selectOption('w')
    await f.getByRole('checkbox',{name:/Молол на/}).check()
    for(const [name,value] of Object.entries({'Настройка помола':'6.1','Машина':'M','Корзина':'B','Температура, °C':'93','Давление, бар':'9'}))
      await f.getByLabel(name).fill(value)
  }
  const source=form('Что получилось')
  await conditions(source)
  await source.getByLabel('Фактическая доза, г').fill('15,5')
  await source.getByLabel('Масса напитка, г').fill('33,8')
  await source.getByLabel('Время пролива, с').fill('25')
  await source.getByLabel('TDS рефрактометра, %').fill('9,76')
  await source.getByLabel('Цель').selectOption('sharp')
  await source.getByLabel('Могу повторить те же условия').check()
  await source.getByLabel('Изменение крепости').selectOption('allow')
  await button('Разобрать чашку').click()
  await button('Сохранить исходную чашку').click()
  await page.getByText('Исходная чашка сохранена.').waitFor()
  const first=await bytes()
  await page.getByText('Сравнить пробную чашку').click()
  const trial=form('Пробная чашка')
  await conditions(trial)
  await trial.getByLabel('Доза второй чашки, г').fill('15,5')
  await trial.getByLabel('Выход второй чашки, г').fill('35,5')
  await trial.getByLabel('Время второй чашки, с').fill('25')
  await trial.getByLabel('TDS второй чашки, %').fill('9,2')
  await trial.getByLabel('Условия сопоставимы').check()
  await trial.getByRole('radio',{name:'Не знаю'}).first().check()
  await trial.getByLabel('Сохранились').check()
  await button('Оценить пробу').click()
  await page.getByText(/пока неизвестен/).waitFor()
  assert.deepEqual(await bytes(),first)
  await trial.getByLabel('Меньше',{exact:true}).check()
  await button('Оценить пробу').click()
  await page.getByText(/В этой пробе резкость уменьшилась/).waitFor()
  assert.deepEqual(await bytes(),first)
  await button('Сохранить пробную чашку').click()
  await page.getByText('Пробная чашка сохранена.').waitFor()
  const saved=await bytes()
  await page.getByText('Сравнить пробную чашку').click()
  assert.deepEqual(await bytes(),saved)
  await page.getByText('Сравнить пробную чашку').click()
  const {version,shots}=JSON.parse(saved[key])
  assert.equal(version,2)
  assert.equal(shots.length,2)
  const [a,b]=shots
  assert.deepEqual(a,JSON.parse(first[key]).shots[0])
  assert.notEqual(a.id,b.id)
  assert.deepEqual(b.trialOf,{contract:'espresso-output-v1',shotId:a.id,recordedAt:a.recordedAt,expectedOutputG:35.5})
  assert.deepEqual([a.doseG,b.doseG,a.beverageG,b.beverageG],[15.5,15.5,33.8,35.5])
  assert.deepEqual(a.context,{version:1,lot,water,grind:{grinder,setting:'6.1'},machine:'M',basket:'B',temperatureC:93,pressureBar:9})
  assert.deepEqual(b.context,a.context)
  const settings=await page.context().newPage()
  await settings.goto('/#/settings')
  const notice=settings.getByRole('button',{name:'Понятно',exact:true})
  if(await notice.isVisible())await notice.click()
  const pending=settings.waitForEvent('download')
  await settings.getByRole('button',{name:'Скачать копию',exact:true}).click()
  const file=JSON.parse(await readFile(await (await pending).path(),'utf8'))
  assert.equal(file.version,5)
  assert.equal(file.espressoShots,saved[key])
  assert.deepEqual(await bytes(),saved)
  console.log('PASS unknown + no automatic verdict, linked V2 pair, identical V5 bytes')
  const save=button('Сохранить результат сравнения')
  assert.equal(await save.count(),1,'Missing explicit espresso verdict save action')
  assert(await save.isDisabled())
  await page.getByLabel(/В исходной чашке/).check()
  await page.getByLabel(/Подготовка одинакова/).check()
  assert(await save.isDisabled())
  assert.deepEqual(await bytes(),saved)
  await page.getByLabel(/Изменил только выход/).check()
  // Simulate a replacement after confirmation in the other tab.
  const stale=JSON.stringify({version:2,shots:[{...a,seconds:24},b]})
  const replace=value=>settings.evaluate(({key,value})=>localStorage.setItem(key,value),{key,value})
  await replace(stale)
  await save.click()
  await page.getByText(/не соответствует сохранённым чашкам/).waitFor()
  assert.equal((await bytes())[key],stale)
  await replace(saved[key])
  await save.click()
  await page.getByText('Результат сравнения сохранён.').waitFor()
  const raw=(await bytes())[key]
  const journal=JSON.parse(raw)
  assert.equal(journal.version,3)
  assert.deepEqual(journal.shots,shots)
  assert.equal(journal.outcomes.length,1)
  assert.equal(journal.outcomes[0].sharpness,'less')
  assert.equal(journal.outcomes[0].pleasant,'preserved')
  const next=settings.waitForEvent('download')
  await settings.getByRole('button',{name:'Скачать копию',exact:true}).click()
  const path=await (await next).path()
  const full=JSON.parse(await readFile(path,'utf8'))
  assert.equal(full.version,5)
  assert.equal(full.espressoShots,raw)
  const dest=await browser.newPage({baseURL:origin.origin})
  await dest.goto('/#/settings')
  const region=dest.getByRole('region',{name:'Резервная копия'})
  await region.waitFor()
  await dest.evaluate(({key,a})=>localStorage.setItem(key,JSON.stringify({version:2,shots:[a]})),{key,a})
  for(let i=0;i<2;i++){
    await dest.reload()
    await region.locator('input[type=file]').setInputFiles(path)
    await region.getByRole('status').filter({hasText:'Импорт завершён'}).waitFor()
    assert.deepEqual(JSON.parse((await dest.evaluate(k=>localStorage.getItem(k),key))),journal)
  }
  const conflict=structuredClone(journal)
  conflict.outcomes[0].pleasant='lost'
  const prior=await dest.evaluate(()=>Object.fromEntries(Object.entries(localStorage)))
  const audit=await dest.evaluateHandle(()=>{
    const writes=[]
    for(const method of ['setItem','removeItem','clear']){
      const original=Storage.prototype[method]
      Storage.prototype[method]=function(...args){
        if(this===localStorage)writes.push(method)
        return original.apply(this,args)
      }
    }
    return writes
  })
  await region.locator('input[type=file]').setInputFiles({name:'conflict.json',mimeType:'application/json',
    buffer:Buffer.from(JSON.stringify({...full,espressoShots:JSON.stringify(conflict)}))})
  await region.getByRole('status').filter({hasText:'уже сохранён другой результат'}).waitFor()
  assert.deepEqual(await audit.jsonValue(),[])
  assert.deepEqual(await dest.evaluate(()=>Object.fromEntries(Object.entries(localStorage))),prior)
  console.log('PASS second-tab stale refusal and conflicting V5 zero writes')
  await dest.goto('/#/journal')
  await dest.reload()
  await dest.locator('.espresso-journal summary').filter({hasText:'35,5'}).click()
  await dest.getByText(/Резкость уменьшилась, приятные свойства сохранились/).waitFor()
  console.log('PASS consent, immutable shots, V5 transfer, merge, retry, reload')
}finally{await browser.close()}
