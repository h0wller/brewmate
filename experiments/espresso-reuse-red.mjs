// RED only. BM_CHROMIUM_PATH=/usr/bin/chromium node experiments/espresso-reuse-red.mjs http://127.0.0.1:5231
// Only one unambiguous, still valid sharp/less/preserved pair may qualify.
// Re-read both immutable anchors + trialOf and the verdict witness. Require a
// distinct later shot, same goal, dose and complete exact context including
// personal grinder UUID and setting. Missing/changed facts, unknown, negative
// or conflicting evidence cannot count as success. Recheck after edits/reopen.
// Before reuse ask again about preparation and tasting temperature. Skip writes
// nothing. At source output offer only the tested actual yield after confirmation;
// at that yield hold it. No universal explanation or promise of improvement.
import assert from 'node:assert/strict'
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
  const grinder={id:'eureka-drogheria',label:'Моя Drogheria',profileId:'01234567-1234-4321-8123-456789abcdef'}
  const lot={id:'lot',name:'Кения',createdAt:1,roastDate:'2026-10-10'}
  const water={id:'w',name:'Вода A',gh:60,alkalinity:30,tds:100}
  await page.goto('/')
  await page.evaluate(({lot,water,grinder})=>{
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
  async function record(output,tds){
    await conditions(source)
    await source.getByLabel('Фактическая доза, г').fill('15,5')
    await source.getByLabel('Масса напитка, г').fill(output)
    await source.getByLabel('Время пролива, с').fill('25')
    await source.getByLabel('TDS рефрактометра, %').fill(tds)
    await source.getByLabel('Цель').selectOption('sharp')
    await source.getByLabel('Могу повторить те же условия').check()
    await source.getByLabel('Изменение крепости').selectOption('allow')
    await button('Разобрать чашку').click()
    await button('Сохранить исходную чашку').click()
    await page.getByText('Исходная чашка сохранена.').waitFor()
  }
  await record('33,8','9,76')
  await page.getByText('Сравнить пробную чашку').click()
  const trial=form('Пробная чашка')
  await conditions(trial)
  await trial.getByLabel('Доза второй чашки, г').fill('15,5')
  await trial.getByLabel('Выход второй чашки, г').fill('35,5')
  await trial.getByLabel('Время второй чашки, с').fill('25')
  await trial.getByLabel('TDS второй чашки, %').fill('9,2')
  await trial.getByLabel('Условия сопоставимы').check()
  await trial.getByLabel('Сохранились').check()
  await trial.getByLabel('Меньше',{exact:true}).check()
  await button('Оценить пробу').click()
  await page.getByText(/В этой пробе резкость уменьшилась/).waitFor()
  await button('Сохранить пробную чашку').click()
  await page.getByText('Пробная чашка сохранена.').waitFor()
  const save=button('Сохранить результат сравнения')
  assert.equal(await save.count(),1,'Missing explicit espresso verdict save action')
  assert(await save.isDisabled())
  await page.getByLabel(/В исходной чашке/).check()
  await page.getByLabel(/Подготовка одинакова/).check()
  assert(await save.isDisabled())
  await page.getByLabel(/Изменил только выход/).check()
  await save.click()
  await page.getByText('Результат сравнения сохранён.').waitFor()
  const raw=(await bytes())[key]
  const journal=JSON.parse(raw)
  assert.equal(journal.version,3)
  assert.equal(journal.outcomes.length,1)
  assert.equal(journal.outcomes[0].sharpness,'less')
  assert.equal(journal.outcomes[0].pleasant,'preserved')
  const [a,b]=journal.shots
  assert.equal(b.trialOf.shotId,a.id)
  assert.equal(b.trialOf.recordedAt,a.recordedAt)
  assert.deepEqual(a.context,{version:1,lot,water,grind:{grinder,setting:'6.1'},machine:'M',basket:'B',temperatureC:93,pressureBar:9})
  assert.deepEqual(b.context,a.context)
  assert.equal(b.beverageG,35.5)
  await page.reload()
  assert.equal((await bytes())[key],raw)
  await record('35,5','9,2')
  const after=await bytes()
  const {shots,outcomes}=JSON.parse(after[key])
  assert.equal(shots.length,3)
  assert.deepEqual(shots.slice(0,2),journal.shots)
  assert.deepEqual(outcomes,journal.outcomes)
  const c=shots[2]
  assert(!c.trialOf&&c.id!==a.id&&c.id!==b.id&&c.recordedAt>b.recordedAt)
  assert.deepEqual(c.context,b.context)
  assert.deepEqual([c.doseG,c.beverageG],[a.doseG,b.beverageG])
  const panel=page.getByRole('status').filter({hasText:'Enso · следующая чашка'})
  const cue=page.getByRole('region',{name:'Предыдущая сопоставимая проба эспрессо'})
  const advice=await panel.innerText()
  console.log('Reopened V3, saved independent third shot, verdict unchanged. Cues:',await cue.count(),advice)
  for(const [,target] of advice.matchAll(/→\s*(\d+(?:[.,]\d+)?) г/g))
    assert.equal(Number(target.replace(',','.')),b.beverageG,'Already at tested yield; do not escalate')
  assert.equal(await cue.count(),1)
  await cue.getByText(/подготовк.*температур.*дегустац/i).waitFor()
  assert.deepEqual(await bytes(),after)
  await cue.getByRole('button',{name:'Да, сопоставимы'}).click()
  await cue.getByText(/резкость уменьшилась.*приятные свойства сохранились/i).waitFor()
  await cue.getByText(/оставить выход 35,5 г/i).waitFor()
  assert.deepEqual(await bytes(),after)
}finally{await browser.close()}
