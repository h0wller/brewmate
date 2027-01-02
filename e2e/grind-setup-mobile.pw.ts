import { calibrationField, openSection } from './grinder-helpers'
import { expect, test } from '@playwright/test'

for (const width of [320, 390]) {
  test(`grind photo and sieve use compact controls and keep the typed setting at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    await page.emulateMedia({ colorScheme: width === 320 ? 'light' : 'dark' })
    await page.goto('/#/grind')
    const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await prompt.isVisible()) await prompt.click()
    const size = page.getByLabel('Целевая крупность')
    await expect(size.locator('option')).toHaveCount(7)
    const setting = page.getByRole('textbox', { name: 'Настройка кофемолки', exact: true })
    await setting.fill('5,5')
    await size.selectOption('coarse')
    await expect(setting).toHaveValue(/5[.,]5/)
    const optional = page.getByRole('button', { name: 'Кисло', exact: true })
    await expect(optional).toBeHidden()
    const photo = page.getByRole('button', { name: 'Сфотографировать помол' })
    await expect(photo).toBeInViewport({ ratio: 1 })
    await testInfo.attach(`Помол · ${width} px`, { body: await page.screenshot(), contentType: 'image/png' })
    await page.getByText('Вкус и подсказки', { exact: true }).press('Enter')
    await optional.click()
    await expect(optional).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'По ситам' }).click()
    const fraction = page.getByLabel('Фракция после сит')
    await expect(fraction.locator('option')).toHaveCount(4)
    await fraction.selectOption('900-1400')
    await expect(setting).toHaveValue(/5[.,]5/)
    const sievePhoto = page.getByRole('button', { name: 'Сфотографировать фракцию' })
    await expect(sievePhoto).toBeInViewport({ ratio: 1 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await testInfo.attach(`Сита · ${width} px`, { body: await page.screenshot(), contentType: 'image/png' })
    const chooser = page.waitForEvent('filechooser')
    await sievePhoto.click()
    expect(await (await chooser).element().getAttribute('capture')).toBe('environment')
    await page.getByRole('button', { name: 'По фото' }).click()
    await expect(size).toHaveValue('coarse')
  })
}

for (const width of [320, 390]) {
  test(`GrindHelp actual setting rejects references and unsupported dials at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
    const profileKey = 'brewmate.grinder.v1', logsKey = 'brewmate.logs.v1'
    const grinder = { id: 'comandante-c40', label: 'Comandante C40', profileId: '01234567-1234-4321-8123-456789abcdef' }
    const inputs = ['  ~ 46', ' ≈ 45', '1-4-5', '24,5']
    const mklog = (setting: string, i: number) => ({
      id: 'cup-' + i, title: 'Synthetic cup', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
      steps: [{ duration: 90, pourTo: 250 }], startedAt: 1, createdAt: 10, durationS: 90,
      grind: { grinder, size: 'medium', setting },
    })
    await context.addInitScript(({ profileKey, logsKey, grinder, logs }) => {
      if (!localStorage.getItem(profileKey)) localStorage.setItem(profileKey, JSON.stringify({ grinder, calibration: { medium: '  ~ 26 кл.' } }))
      if (!localStorage.getItem(logsKey)) localStorage.setItem(logsKey, JSON.stringify(logs))
    }, { profileKey, logsKey, grinder, logs: inputs.map(mklog) })
    await page.goto('/#/grind')
    const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await prompt.isVisible()) await prompt.click()
    const raw = () => page.evaluate(([profileKey, logsKey]) => [localStorage.getItem(profileKey), localStorage.getItem(logsKey)], [profileKey, logsKey])
    const before = await raw()
    const setting = page.getByRole('textbox', { name: 'Настройка кофемолки', exact: true })
    await expect(setting).toHaveValue('')
    for (let i = 0; i < inputs.length; i++) {
      await page.goto('/#/grind/cup-' + i)
      await expect(setting).toHaveValue('') // C40 logs lack the historical RedClix mode
    }
    expect(await raw()).toEqual(before)
    const supported = { ...grinder, id: '1zpresso-zp6', label: 'Дом ZP6' }
    await page.evaluate(({ profileKey, logsKey, supported }) => {
      localStorage.setItem(profileKey, JSON.stringify({ grinder: supported, calibration: { medium: '1-4-5' } }))
      const logs = JSON.parse(localStorage.getItem(logsKey)!)
      logs[2].grind.grinder = supported
      localStorage.setItem(logsKey, JSON.stringify(logs))
    }, { profileKey, logsKey, supported })
    await page.goto('/#/grind')
    await page.reload()
    await expect(setting).toHaveValue('135')
    const rawSupported = await raw()
    await page.goto('/#/grind/cup-2')
    await expect(setting).toHaveValue('135')
    expect(await raw()).toEqual(rawSupported)
  })
}

for (const width of [320, 390]) {
  test(`GrindHelp rejects model digits and ambiguous actual setting at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 320 ? 640 : 844 })
    const grinder = { id: 'comandante-c40', label: 'Дом', profileId: '01234567-1234-4321-8123-456789abcdef' }
    const settings = ['Comandante C40 24 клика', '1Zpresso JX-Pro 72', 'Comandante C40', '24 клика 25 кликов']
    const logs = settings.map((setting, i) => ({
      id: 'model-cup-' + i, title: 'Synthetic cup', method: 'v60', doseG: 15, waterG: 250, tempC: 93,
      steps: [{ duration: 90, pourTo: 250 }], startedAt: 1, createdAt: 10, durationS: 90,
      grind: { grinder, size: 'medium', setting },
    }))
    const profile = JSON.stringify({ grinder, calibration: { medium: '1Zpresso JX-Pro 72' } })
    const rawLogs = JSON.stringify(logs)
    await context.addInitScript(({ profile, rawLogs }) => {
      if (!localStorage.getItem('brewmate.grinder.v1')) localStorage.setItem('brewmate.grinder.v1', profile)
      if (!localStorage.getItem('brewmate.logs.v1')) localStorage.setItem('brewmate.logs.v1', rawLogs)
    }, { profile, rawLogs })
    await page.goto('/#/grind')
    const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await prompt.isVisible()) await prompt.click()
    const setting = page.getByRole('textbox', { name: 'Настройка кофемолки', exact: true })
    await expect(setting).toHaveValue('')
    for (let i = 0; i < settings.length; i++) {
      await page.goto('/#/grind/model-cup-' + i)
      await expect(setting).toHaveValue('') // C40 log mode unknown even when named and parsed
    }
    expect(await page.evaluate(() => [localStorage.getItem('brewmate.grinder.v1'), localStorage.getItem('brewmate.logs.v1')])).toEqual([profile, rawLogs])
  })
}

const physicalA = { id: 'comandante-c40', label: 'Дом A', profileId: '01234567-1234-4321-8123-456789abcdef', redClix: false }
const physicalB = { ...physicalA, label: 'Дом B', profileId: '12345678-1234-4321-8123-456789abcdef' }
const other = { ...physicalA, id: 'timemore-c3', label: 'Timemore дом' }
const grindKey = 'brewmate.grindchecks.v1'
const profileKey = 'brewmate.grinder.v1'
const check = (id: string, patch: Record<string, unknown> = {}) => ({
  id, at: 100, createdAt: 100, updatedAt: 100, grinderId: physicalA.id, setting: 20, size: 'medium',
  d10: 420, d50: 740, d90: 980, n: 260, source: 'photo', flags: [], calibrationFactor: 1, ...patch,
})
const legacy = [
  check('legacy-photo', { setting: 10 }),
  check('legacy-sieve', { source: 'sieve', sieveBracket: '600-900', rawD50: 805, d50: 735, calibrationFactor: .91 }),
  check('old-photo-a', { grinderProfile: physicalA, setting: 15, d50: 600 }),
  check('old-photo-b', { grinderProfile: physicalA, setting: 25, d50: 900 }),
  check('old-sieve', { grinderProfile: physicalA, source: 'sieve', sieveBracket: '600-900', rawD50: 810, d50: 735, calibrationFactor: .9 }),
  check('other-sieve', { grinderId: other.id, grinderProfile: other, source: 'sieve', sieveBracket: '600-900', rawD50: 700, d50: 735, calibrationFactor: 1.05 }),
]
const seed = async (page: import('@playwright/test').Page, current: typeof physicalB, checks = legacy) => {
  const { redClix, ...grinder } = current
  const rawProfile = JSON.stringify({ grinder, redClix, calibration: { medium: '24 клика' } }, null, 2)
  const rawChecks = JSON.stringify(checks, null, 2)
  await page.addInitScript(({ profileKey, grindKey, rawProfile, rawChecks }) => {
    if (!localStorage.getItem(profileKey)) localStorage.setItem(profileKey, rawProfile)
    if (!localStorage.getItem(grindKey)) localStorage.setItem(grindKey, rawChecks)
  }, { profileKey, grindKey, rawProfile, rawChecks })
  return { rawProfile, rawChecks }
}
for (const width of [320,390]) {
  test(`reset grinder never supplies unbound old clicks at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height:844 })
    const {rawChecks} = await seed(page, physicalB)
    await page.goto('/#/grinder')
    const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await prompt.isVisible()) await prompt.click()
    await openSection(page, 'catalog')
    page.once('dialog', d => d.accept())
    await page.getByRole('button', { name: 'Сбросить кофемолку' }).click()
    await openSection(page, 'tools')
    await page.getByText(/Проверить помол по фото/).click()
    const field = page.getByRole('textbox', { name: 'Настройка кофемолки', exact: true })
    await expect(field).toHaveValue('')
    await page.getByLabel('Целевая крупность').selectOption('fine')
    await page.getByLabel('Целевая крупность').selectOption('medium')
    await expect(field).toHaveValue('')
    expect(await page.evaluate(key => localStorage.getItem(key), grindKey)).toBe(rawChecks)
    const profile = await page.evaluate(key => JSON.parse(localStorage.getItem(key)!), profileKey)
    expect(profile.grinder).toBeUndefined()
    expect(profile.calibration.medium).toBe('24 клика')
  })
  test(`new same-model physical profile never inherits legacy or another profile's optics at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height:844 })
    const {rawProfile,rawChecks} = await seed(page, physicalB)
    await page.goto('/#/grind')
    await expect(page.getByRole('textbox', { name: 'Настройка кофемолки', exact: true })).toHaveValue('24')
    await page.getByText('Вкус и подсказки', { exact: true }).click()
    await expect(page.getByText(/Применяется условная поправка по ситам/)).toHaveCount(0)
    await expect(page.getByText(/Для совета по настройке используются прошлые замеры/)).toHaveCount(0)
    const history = page.getByRole('region',{name:'История замеров'})
    await expect(history.locator('[data-check-id="legacy-sieve"]')).toContainText(/справочно/i)
    await expect(history.locator('[data-check-id="old-sieve"]')).toContainText(/другой профиль/)
    await expect(history.locator('[data-check-id]')).toHaveCount(legacy.length)
    expect(await page.evaluate(([a,b])=>[localStorage.getItem(a),localStorage.getItem(b)],[profileKey,grindKey])).toEqual([rawProfile,rawChecks])
  })
  test(`mixed correction photos remain visible but cannot form a personal curve at ${width}px`, async ({ page }) => {
    await page.setViewportSize({width,height:844})
    const mixed = [
      check('correction-old-a',{grinderProfile:physicalB,setting:10,d50:500,calibrationFactor:.7}),
      check('correction-old-b',{grinderProfile:physicalB,setting:20,d50:700,calibrationFactor:1}),
      check('correction-current',{grinderProfile:physicalB,setting:30,d50:980,calibrationFactor:1.3}),
      check('correction-sieve',{grinderProfile:physicalB,source:'sieve',sieveBracket:'600-900',rawD50:565.38,d50:735,calibrationFactor:1.3}),
    ]
    const {rawChecks} = await seed(page,physicalB,mixed)
    await page.goto('/#/grind')
    await page.getByText('Вкус и подсказки', {exact:true}).click()
    await expect(page.getByText(/Применяется условная поправка по ситам/)).toContainText('×1.30')
    await expect(page.getByText(/Для совета по настройке используются прошлые замеры/)).toHaveCount(0)
    const history=page.getByRole('region',{name:'История замеров'})
    await expect(history.locator('[data-check-id]')).toHaveCount(mixed.length)
    expect(await page.evaluate(key=>localStorage.getItem(key),grindKey)).toBe(rawChecks)
  })
  test(`a second-tab physical profile change hides a displayed numeric photo suggestion at ${width}px`, async ({page,context},info) => {
    await page.setViewportSize({width,height:844})
    const checks=[
      check('curve-1',{grinderProfile:physicalB,setting:12,d50:500}),
      check('curve-2',{grinderProfile:physicalB,setting:18,d50:750}),
      check('curve-3',{grinderProfile:physicalB,setting:24,d50:1125}),
    ]
    const {rawChecks}=await seed(page,physicalB,checks)
    await page.goto('/#/grind')
    const notice=page.getByRole('button',{name:'Понятно',exact:true})
    if(await notice.isVisible())await notice.click()
    const png=await page.evaluate(()=>{
      const c=document.createElement('canvas');c.width=900;c.height=1200
      const g=c.getContext('2d')!;g.fillStyle='#f5f5f5';g.fillRect(0,0,900,1200)
      g.fillStyle='#707070';g.beginPath();g.arc(648,264,150,0,Math.PI*2);g.fill()
      g.fillStyle='#483c39';for(let y=0;y<17;y++)for(let x=0;x<23;x++){g.beginPath();g.arc(94+x*31,566+y*31,7,0,Math.PI*2);g.fill()}
      return c.toDataURL('image/png').split(',')[1]
    })
    const chooser=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:'Сфотографировать помол'}).click()
    await (await chooser).setFiles({name:'synthetic-curve.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
    await page.getByRole('button',{name:'Измерить помол'}).click()
    const suggestion=page.getByText(/Пробная настройка по твоим замерам/)
    await expect(suggestion).toBeVisible()
    await suggestion.scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('current-suggestion.png')})
    // Record a genuine storage event in the old tab, without interacting
    // with its result. The second tab changes only the physical profile.
    await page.evaluate(key=>window.addEventListener('storage',event=>{
      if(event.key===key)document.documentElement.dataset.qaProfileEvent='seen'
    }),profileKey)
    const writer=await context.newPage()
    await writer.goto('/#/grinder')
    const changedRaw=JSON.stringify({grinder:physicalA,redClix:false,calibration:{medium:'24 клика'}})
    await writer.evaluate(({key,value})=>localStorage.setItem(key,value),{key:profileKey,value:changedRaw})
    await expect(page.locator('html')).toHaveAttribute('data-qa-profile-event','seen')
    await expect(suggestion).toHaveCount(0)
    const stale=page.getByText('Профиль кофемолки изменился. Открой помощь с помолом заново.',{exact:true})
    await expect(stale).toBeVisible()
    await stale.scrollIntoViewIfNeeded()
    await page.screenshot({path:info.outputPath('stale-suggestion-hidden.png')})
    expect(await page.evaluate(key=>localStorage.getItem(key),grindKey)).toBe(rawChecks)
    await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
    await expect(page.getByText('Профиль кофемолки изменился. Вернись к настройке и пересними.',{exact:true})).toBeVisible()
    expect(await page.evaluate(([a,b])=>[localStorage.getItem(a),localStorage.getItem(b)],[profileKey,grindKey])).toEqual([changedRaw,rawChecks])
    await writer.close()
  })
  test(`only matching confirmed physical profile and RedClix contribute optics at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height:844 })
    const matching = [
      check('current-photo-a',{grinderProfile:physicalB,setting:12,d50:500,calibrationFactor:.875}),
      check('current-photo-b',{grinderProfile:physicalB,setting:22,d50:810,calibrationFactor:.875}),
      check('current-sieve',{grinderProfile:physicalB,source:'sieve',sieveBracket:'600-900',rawD50:840,d50:735,calibrationFactor:.875}),
      check('different-axle',{grinderProfile:{...physicalB,redClix:true},source:'sieve',sieveBracket:'600-900',rawD50:600,d50:735,calibrationFactor:1.225}),
    ]
    const all = [...legacy,...matching]
    const {rawChecks} = await seed(page,physicalB,all)
    await page.goto('/#/grind')
    await page.getByText('Вкус и подсказки', {exact:true}).click()
    await expect(page.getByText(/Применяется условная поправка по ситам/)).toContainText('×0.88')
    await expect(page.getByText(/Для совета по настройке используются прошлые замеры на этом физическом профиле/)).toBeVisible()
    // Real browser synthetic optical sample; no physical calibration is claimed.
    const png = await page.evaluate(() => {
      const c=document.createElement('canvas');c.width=900;c.height=1200
      const g=c.getContext('2d')!;g.fillStyle='#f5f5f5';g.fillRect(0,0,900,1200)
      g.fillStyle='#707070';g.beginPath();g.arc(648,264,150,0,Math.PI*2);g.fill()
      g.fillStyle='#483c39';for(let y=0;y<17;y++)for(let x=0;x<23;x++){g.beginPath();g.arc(94+x*31,566+y*31,6+y%3*.8,0,Math.PI*2);g.fill()}
      return c.toDataURL('image/png').split(',')[1]
    })
    const chooser=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:'Сфотографировать помол'}).click()
    await (await chooser).setFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
    await page.getByRole('button',{name:'Измерить помол'}).click()
    const save=page.getByRole('button',{name:'Сохранить замер',exact:true})
    await expect(save).toBeVisible({timeout:10000})
    expect(await page.evaluate(key=>localStorage.getItem(key),grindKey)).toBe(rawChecks)
    await save.click()
    await expect(page.getByRole('button',{name:'Замер сохранён'})).toBeDisabled()
    const stored=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),grindKey)
    const added=stored.find((r:{id:string})=>!all.some(x=>x.id===r.id))
    expect(added.grinderProfile).toEqual(physicalB)
    expect(added.calibrationFactor).toBe(.875)
    for(const old of all) expect(stored.find((r:{id:string})=>r.id===old.id)).toMatchObject(old)
    await page.reload()
    await expect(page.getByRole('region',{name:'История замеров'}).locator(`[data-check-id="${added.id}"]`)).toContainText(physicalB.label)
    await page.getByRole('button',{name:'По ситам',exact:true}).click()
    const sieveChooser=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:'Сфотографировать фракцию'}).click()
    await (await sieveChooser).setFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
    await page.getByRole('button',{name:'Измерить помол'}).click()
    await page.getByRole('button',{name:'✅ Сохранить как ситовой референс'}).click()
    await expect(page.getByRole('button',{name:'Ситовой референс сохранён'})).toBeDisabled()
    const afterSieve=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),grindKey)
    const boundSieve=afterSieve.find((r:{id:string})=>!stored.some((old:{id:string})=>old.id===r.id))
    expect(boundSieve).toMatchObject({source:'sieve',grinderProfile:physicalB})
    expect(boundSieve.rawD50).toBeGreaterThan(0)
    await page.getByRole('button',{name:'Назад к настройке / переснять'}).click()
    await page.getByRole('button',{name:'По фото',exact:true}).click()
    const staleChooser=page.waitForEvent('filechooser')
    await page.getByRole('button',{name:'Сфотографировать помол'}).click()
    await (await staleChooser).setFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
    await page.getByRole('button',{name:'Измерить помол'}).waitFor()
    await page.evaluate(({profileKey,physicalA})=>localStorage.setItem(profileKey,JSON.stringify({grinder:physicalA,redClix:false,calibration:{}})),{profileKey,physicalA})
    await page.getByRole('button',{name:'Измерить помол'}).click()
    await expect(page.getByText(/Профиль кофемолки изменился/)).toBeVisible()
    expect(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),grindKey)).toEqual(afterSieve)
  })
}

for (const width of [320,390]) {
  // Old journal setting must not become a measurement on a different physical grinder.
  // C40 logs also lack a snapshot of RedClix, even when UUID/model/name match.
  for (const scenario of ['same-model-other-uuid','different-model','unknown-legacy','c40-unknown-mode','confirmed-non-c40'] as const) {
    test(`journal physical binding ${scenario} at ${width}px`, async ({ page }) => {
      await page.setViewportSize({width,height:844})
      const confirmed = scenario === 'confirmed-non-c40'
      const current = confirmed ? other : {...physicalB,redClix:true}
      const {redClix,...grinder}=current
      const old = scenario==='same-model-other-uuid' ? physicalA : scenario==='different-model' || confirmed ? other :
        scenario==='c40-unknown-mode' ? physicalB : undefined
      const oldGrinder=old ? {id:old.id,label:old.label,profileId:old.profileId} : undefined
      const logsKey='brewmate.logs.v1'
      const rawLogs=JSON.stringify([{id:'old-cup',title:'Old cup',method:'v60',doseG:15,waterG:250,tempC:93,
        steps:[{duration:90,pourTo:250}],startedAt:1,createdAt:10,durationS:90,taste:'sour',
        provenance:{version:1,fields:{taste:{kind:'user_reported',capturedAtMs:1}}},
        grind:{...(oldGrinder?{grinder:oldGrinder}:{}),size:'medium',setting:'15 кликов'}}],null,2)
      const rawProfile=JSON.stringify({grinder,redClix,calibration:{medium:'24 клика',fine:'12 кликов'}},null,2)
      await page.addInitScript(({profileKey,logsKey,rawProfile,rawLogs})=>{
        if(!localStorage.getItem(profileKey)) localStorage.setItem(profileKey,rawProfile)
        if(!localStorage.getItem(logsKey)) localStorage.setItem(logsKey,rawLogs)
      },{profileKey,logsKey,rawProfile,rawLogs})
      await page.goto('/#/grind/old-cup')
      const setting=page.getByRole('textbox',{name:'Настройка кофемолки',exact:true})
      if (confirmed) {
        await expect(setting).toHaveValue('15')
      } else {
        await expect(setting).toHaveValue('')
        await expect(page.getByText(/Настройка из журнала: 15 кликов.*справочно/i)).toBeVisible()
        await expect(page.getByRole('button',{name:'Сфотографировать помол'})).toBeDisabled()
        await page.getByRole('button',{name:'По ситам',exact:true}).click()
        await expect(page.getByRole('button',{name:'Сфотографировать фракцию'})).toBeDisabled()
        await page.getByRole('button',{name:'По фото',exact:true}).click()
        await page.getByLabel('Целевая крупность').selectOption('fine')
        await expect(setting).toHaveValue('')
        await page.getByLabel('Целевая крупность').selectOption('medium')
        await expect(setting).toHaveValue('')
        await setting.fill('27')
      }
      const png=await page.evaluate(()=>{
        const c=document.createElement('canvas');c.width=900;c.height=1200
        const g=c.getContext('2d')!;g.fillStyle='#f5f5f5';g.fillRect(0,0,900,1200)
        g.fillStyle='#707070';g.beginPath();g.arc(648,264,150,0,Math.PI*2);g.fill()
        g.fillStyle='#483c39';for(let y=0;y<17;y++)for(let x=0;x<23;x++){g.beginPath();g.arc(94+x*31,566+y*31,6+y%3*.8,0,Math.PI*2);g.fill()}
        return c.toDataURL('image/png').split(',')[1]
      })
      const savePhoto=async()=>{
        const chooser=page.waitForEvent('filechooser')
        await page.getByRole('button',{name:'Сфотографировать помол'}).click()
        await (await chooser).setFiles({name:'synthetic.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')})
        await page.getByRole('button',{name:'Измерить помол'}).click()
        await page.getByRole('button',{name:'Сохранить замер',exact:true}).click()
        await expect(page.getByRole('button',{name:'Замер сохранён'})).toBeDisabled()
      }
      await savePhoto()
      const stored=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!),grindKey)
      const added=stored.at(-1)
      expect(added).toMatchObject({setting:confirmed?15:27,grinderProfile:current})
      if(confirmed) {
        expect(added).toMatchObject({logId:'old-cup',taste:'sour'})
        await page.getByRole('button',{name:'Переснять',exact:true}).click()
        await setting.fill('28')
        await savePhoto()
        const changed=await page.evaluate(key=>JSON.parse(localStorage.getItem(key)!).at(-1),grindKey)
        expect(changed).toMatchObject({setting:28,grinderProfile:current})
        expect(changed.logId).toBeUndefined()
        expect(changed.taste).toBeUndefined()
      } else {
        expect(added.logId).toBeUndefined()
        expect(added.taste).toBeUndefined()
      }
      expect(await page.evaluate(([a,b])=>[localStorage.getItem(a),localStorage.getItem(b)],[profileKey,logsKey])).toEqual([rawProfile,rawLogs])
    })
  }
}

for(const width of [320,390]) test(`grinder calibration controls have honest labels and retain the physical profile at ${width}px`,async({page,context,baseURL})=>{
  const key='brewmate.grinder.v1',logKey='brewmate.logs.v1'
  const raw=JSON.stringify({grinder:{id:'comandante-c40',label:'Домашняя C40',profileId:'01234567-1234-4321-8123-456789abcdef'},calibration:{medium:'24 клика',medium_fine:'≈ 20 кликов'}},null,2)
  await page.setViewportSize({width,height:width===320?568:844})
  await context.route('**/*',route=>{const url=new URL(route.request().url());return url.origin===new URL(baseURL!).origin&&!url.pathname.startsWith('/api/')?route.continue():route.abort()})
  await page.addInitScript(({key,raw,logKey})=>{
    if(!localStorage.getItem(key))localStorage.setItem(key,raw)
    if(!localStorage.getItem(logKey))localStorage.setItem(logKey,'[]')
  },{key,raw,logKey})
  await page.goto('/#/grinder')
  const notice=page.getByRole('button',{name:'Понятно'})
  if(await notice.isVisible())await notice.click()
  const study=await page.locator('html').getAttribute('data-recipe-study')==='recipe32'
  if(study){
    const summary=page.locator('.grinder-settings details.grinder-rename > summary')
    await expect(summary).toHaveCSS('list-style-type','none')
    const closedMark=await summary.evaluate(el=>getComputedStyle(el,'::after').backgroundImage)
    expect(closedMark).toContain('linear-gradient')
    await summary.focus()
    await page.keyboard.press('Enter')
    await expect(summary.locator('..')).toHaveAttribute('open','')
    expect(await summary.evaluate(el=>getComputedStyle(el,'::after').backgroundImage)).not.toBe(closedMark)
    await page.keyboard.press('Enter')
    await expect(summary.locator('..')).not.toHaveAttribute('open','')
  }
  const name=page.getByLabel('Имя профиля кофемолки')
  await expect(name).toHaveValue('Домашняя C40')
  await expect(page.getByRole('heading',{name:'Домашняя C40'})).toBeVisible()
  const select=page.getByLabel('Что настраиваем')
  const value=page.locator('.grinder-dial input')
  for(const [size,label] of [['extra_fine','очень мелкий'],['fine','мелкий'],['medium_fine','средне-мелкий'],['medium','средний'],['medium_coarse','средне-крупный'],['coarse','крупный'],['extra_coarse','очень крупный']]){
    await select.selectOption(size)
    await expect(page.getByLabel(label,{exact:true})).toHaveCount(1)
    if(study)expect((await value.boundingBox())!.height).toBeGreaterThanOrEqual(44)
  }
  await select.selectOption('medium')
  await expect(value).toHaveValue('24 клика')
  await page.locator('.grinder-dial .lbl').click()
  await expect(value).toBeFocused()
  await select.selectOption('medium_fine')
  await expect(value).toHaveValue('≈ 20 кликов')
  await expect(page.getByText(/ориентир без замеров: в рецепт не подставляется/)).toBeVisible()
  // A saved row is the shortcut back to its range.
  await page.getByRole('button',{name:/24 клика/}).click()
  await expect(value).toBeFocused()
  await expect(value).toHaveValue('24 клика')
  const search=page.getByLabel('Найти в каталоге',{exact:true})
  await expect(search).toBeHidden()
  await openSection(page,'catalog')
  await search.fill('Timemore')
  await page.locator('.grinder-catalog > summary').click()
  await expect(search).toBeHidden()
  await openSection(page,'catalog')
  await expect(search).toHaveValue('Timemore')
  await openSection(page,'rename')
  if(study){
    // The actual control colors must contrast, not merely the surrounding card.
    for(const field of [name,value,select]){
      const ratio=await field.evaluate(el=>{
        const rgb=(s:string)=>(s.match(/[\d.]+/g)??[]).slice(0,3).map(Number)
        const y=(v:number[])=>v.map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4).reduce((a,b,i)=>a+b*[.2126,.7152,.0722][i],0)
        const style=getComputedStyle(el),a=y(rgb(style.color)),b=y(rgb(style.backgroundColor))
        return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
      })
      expect(ratio).toBeGreaterThanOrEqual(4.5)
    }
  }
  await openSection(page,'tools')
  await page.getByRole('button',{name:/Red Clix/}).click()
  await expect(page.getByRole('alert')).toContainText('Смена режима недоступна')
  await expect(value).toHaveValue('24 клика')
  await expect(page.getByText(/Размер по фото — ориентир без калибровки/)).toBeVisible()
  expect(await page.evaluate(([a,b])=>[localStorage.getItem(a),localStorage.getItem(b)],[key,logKey])).toEqual([raw,'[]'])
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
})

for(const width of [320,390]) test(`grinder owner journey: profile, one range, recipe, cancelled change and reset at ${width}px`,async({page})=>{
  await page.setViewportSize({width,height:width===320?568:844})
  const old=JSON.stringify([{id:'old-cup',title:'Старая чашка',method:'v60',doseG:15,waterG:250,tempC:93,steps:[{duration:90,pourTo:250}],durationS:90,startedAt:5,createdAt:5,grind:{setting:'21 клик'}}],null,2)
  await page.addInitScript(old=>{ if(!localStorage.getItem('brewmate.logs.v1'))localStorage.setItem('brewmate.logs.v1',old) },old)
  await page.goto('/#/grinder')
  const notice=page.getByRole('button',{name:'Понятно'})
  if(await notice.isVisible())await notice.click()
  const stored=()=>page.evaluate(()=>localStorage.getItem('brewmate.grinder.v1'))
  const noOverflow=async()=>expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
  await expect(page.getByRole('heading',{name:'Выбери модель'})).toBeVisible()
  await expect(page.getByLabel('Что настраиваем')).toHaveCount(0)
  await page.getByLabel('Найти в каталоге',{exact:true}).fill('Comandante C40')
  await page.getByRole('button',{name:'Comandante C40',exact:true}).click()
  await expect(page.getByRole('heading',{name:'Comandante C40'})).toBeFocused()
  const name=page.getByLabel('Имя профиля кофемолки')
  const create=page.getByRole('button',{name:'Создать профиль',exact:true})
  await expect(create).toBeDisabled()
  await name.fill('comandante c40')
  await expect(page.getByText(/Это название модели/)).toBeVisible()
  await expect(create).toBeDisabled()
  await name.fill('Кухня')
  await noOverflow()
  await create.click()
  await expect(page.getByRole('heading',{name:'Кухня'})).toBeFocused()
  const value=await calibrationField(page,'medium')
  await value.fill('23 клика')
  const saved=await stored()
  expect(JSON.parse(saved!).grinder.profileId).toBeTruthy()
  await noOverflow()

  await page.goto('/#/brew/new')
  await page.getByRole('combobox',{name:'Метод',exact:true}).selectOption('hario-switch')
  await expect(page.locator('.recipe-offer')).toContainText('23 клика')
  await page.getByRole('button',{name:'Взять настройки',exact:true}).click()
  await expect(page.getByLabel('Настройка',{exact:true})).toHaveValue('23 клика')
  await page.getByLabel('Название',{exact:true}).fill('Switch из профиля')
  await page.getByRole('button',{name:'Сохранить',exact:true}).click()
  await expect.poll(()=>page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))).toContain('23 клика')
  const recipes=await page.evaluate(()=>localStorage.getItem('brewmate.recipes.v1'))
  await page.goto('/#/grinder')
  await calibrationField(page,'medium')
  await expect(value).toHaveValue('23 клика')

  // Cancelled model change, custom grinder and reset leave the exact bytes.
  page.on('dialog',d=>d.dismiss())
  await openSection(page,'catalog')
  await page.getByLabel('Найти в каталоге',{exact:true}).fill('Timemore')
  await page.locator('.grinder-catalog .chip').first().click()
  await page.getByRole('button',{name:'Сбросить кофемолку'}).click()
  expect(await stored()).toBe(saved)

  // Confirmed reset keeps the values reachable; the next choice asks before dropping them.
  page.removeAllListeners('dialog')
  page.once('dialog',d=>d.accept())
  await page.getByRole('button',{name:'Сбросить кофемолку'}).click()
  await expect(page.getByRole('heading',{name:'Выбери модель'})).toBeVisible()
  await expect(value).toHaveValue('23 клика')
  const orphan=await stored()
  page.once('dialog',d=>d.dismiss())
  await page.getByRole('button',{name:'1Zpresso JX',exact:true}).click()
  expect(await stored()).toBe(orphan)
  page.once('dialog',d=>d.accept())
  await page.getByRole('button',{name:'1Zpresso JX',exact:true}).click()
  expect(JSON.parse((await stored())!).calibration).toEqual({})

  // A second custom grinder never inherits the first one's numbers.
  const custom=async(label:string)=>{
    await openSection(page,'catalog')
    await page.getByLabel('Нет в списке? Своя кофемолка').fill(label)
    await page.getByRole('button',{name:'Добавить',exact:true}).click()
  }
  await custom('Ручная А')
  await (await calibrationField(page,'medium')).fill('5 делений')
  page.once('dialog',d=>d.accept())
  await custom('Ручная Б')
  expect(JSON.parse((await stored())!)).toMatchObject({grinder:{id:'custom',label:'Ручная Б'},calibration:{}})
  expect(await page.evaluate(()=>[localStorage.getItem('brewmate.recipes.v1'),localStorage.getItem('brewmate.logs.v1')])).toEqual([recipes,old])
  await noOverflow()
})

test('a stored name without a profileId creates a profile as it stands; a reset says values are unused',async({page})=>{
  await page.addInitScript(()=>{if(!localStorage.getItem('brewmate.grinder.v1'))localStorage.setItem('brewmate.grinder.v1',JSON.stringify({grinder:{id:'comandante-c40',label:'Домашняя'},calibration:{}}))})
  await page.goto('/#/grinder')
  const notice=page.getByRole('button',{name:'Понятно'})
  if(await notice.isVisible())await notice.click()
  await page.getByRole('button',{name:'Создать профиль',exact:true}).click()
  expect(await page.evaluate(()=>JSON.parse(localStorage.getItem('brewmate.grinder.v1')!).grinder.profileId)).toBeTruthy()
  await (await calibrationField(page,'medium')).fill('23 клика')
  await openSection(page,'catalog')
  page.once('dialog',d=>d.accept())
  await page.getByRole('button',{name:'Сбросить кофемолку'}).click()
  await expect(page.getByText(/в рецепты не подставляются/)).toBeVisible()
})

for (const [width, id, label, setting, unit] of [
  [320, 'eureka-drogheria', 'Дом Eureka', '6.1', 'дел.'],
  [390, 'timemore-c3-esp', 'Дом Timemore', '62', 'кл.'],
] as const) {
  test(`measured sieve fraction does not corrupt optical checks (${width}px)`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 })
    const profileKey = 'brewmate.grinder.v1', checksKey = 'brewmate.grindchecks.v1'
    const raw = JSON.stringify({ grinder: { id, label, profileId: '01234567-1234-4321-8123-456789abcdef' }, calibration: { medium: setting } })
    await page.addInitScript(({ profileKey, checksKey, raw }) => {
      if (!localStorage.getItem(profileKey)) localStorage.setItem(profileKey, raw)
      if (!localStorage.getItem(checksKey)) localStorage.setItem(checksKey, '[]')
    }, { profileKey, checksKey, raw })
    await page.goto('/#/grind')
    const prompt = page.getByRole('button', { name: 'Понятно', exact: true })
    if (await prompt.isVisible()) await prompt.click()
    const baseline = () => page.evaluate(([profileKey, checksKey]) => [localStorage.getItem(profileKey), localStorage.getItem(checksKey)], [profileKey, checksKey])
    const before = await baseline()
    await page.getByRole('button', { name: 'По массе', exact: true }).click()
    await expect(page.getByLabel(`Фактическая настройка, ${unit}`)).toHaveValue(setting)
    await page.getByLabel('Ячейка сита, мкм').fill('350')
    await page.getByLabel('Исходная масса, г').fill('20')
    await page.getByLabel('Прошло через сито, г').fill('2,4')
    await page.getByLabel('Осталось на сите, г').fill('17,5')
    const calc = page.getByRole('button', { name: 'Рассчитать долю' })
    await calc.click()
    await expect(page.getByRole('alert')).toContainText('возвращено 19,9 г, разница −0,1 г')
    await expect(page.getByLabel('Запись для копирования')).toHaveCount(0)
    await page.getByLabel('Осталось на сите, г').fill('17,6')
    await calc.click()
    await expect(page.getByLabel('Запись для копирования')).toHaveValue(/Сито 350 мкм: исходная 20 г; прошло 2,4 г; осталось 17,6 г.\nДоля прошедшей массы ≈ 12%. Не D50\./)
    await page.getByRole('button', { name: 'Запомнить для сравнения' }).click()
    await page.getByLabel('Прошло через сито, г').fill('3')
    await page.getByLabel('Осталось на сите, г').fill('17')
    await calc.click()
    await expect(page.getByText(/Разница: 3 п. п./)).toBeVisible()
    const contrast = await page.locator('.grind-sieve-mass input, .grind-sieve-mass textarea').evaluateAll(elements => elements.map(el => {
      const style = getComputedStyle(el)
      const luminance = (color: string) => {
        const rgb = color.match(/\d+(?:\.\d+)?/g)!.slice(0, 3).map(v => Number(v) / 255)
        const linear = rgb.map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
        return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
      }
      const colors = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a)
      return (colors[0] + 0.05) / (colors[1] + 0.05)
    }))
    expect(contrast).toHaveLength(6)
    expect(Math.min(...contrast)).toBeGreaterThanOrEqual(4.5)
    await testInfo.attach(`Массовая фракция ${width}px`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' })
    await page.getByLabel('Ячейка сита, мкм').fill('351')
    await calc.click()
    await expect(page.getByText(/Для сравнения нужна та же ячейка/)).toBeVisible()
    await expect(page.getByText(/Разница: 3 п. п./)).toHaveCount(0)
    expect(await baseline()).toEqual(before)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)
    await page.getByRole('button', { name: 'По ситам', exact: true }).click()
    await page.getByText('Как подготовить фракцию', { exact: true }).click()
    await expect(page.getByText(/Условный ориентир D50 \(не измерение\)/)).toBeVisible()
    await expect(page.getByLabel('Фракция после сит').locator('option')).toHaveCount(4)
    expect(await baseline()).toEqual(before)
  })
}
