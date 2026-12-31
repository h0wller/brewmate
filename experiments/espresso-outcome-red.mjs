// Standalone expected RED. BM_CHROMIUM_PATH=/usr/bin/chromium node experiments/espresso-outcome-red.mjs <local-origin>
// Future gate: explicitly reconfirm the original unpleasant sharpness and goal,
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
  await page.getByText(/Оценка вкуса временная/).waitFor()
  console.log('Current controls:',await page.locator('.espresso-compare button:visible').allTextContents())
  assert.equal(await button('Сохранить результат сравнения').count(),1,'RED: no explicit espresso verdict save action')
}finally{await browser.close()}
