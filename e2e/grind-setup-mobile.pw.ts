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
    await page.getByRole('button', { name: 'Сбросить кофемолку' }).click()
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
    await expect(page.getByText(/Применяется калибровка по ситам/)).toHaveCount(0)
    await expect(page.getByText(/Для совета по настройке используются прошлые замеры/)).toHaveCount(0)
    const history = page.getByRole('region',{name:'История замеров'})
    await expect(history.locator('[data-check-id="legacy-sieve"]')).toContainText(/справочно/i)
    await expect(history.locator('[data-check-id="old-sieve"]')).toContainText(/другой профиль/)
    await expect(history.locator('[data-check-id]')).toHaveCount(legacy.length)
    expect(await page.evaluate(([a,b])=>[localStorage.getItem(a),localStorage.getItem(b)],[profileKey,grindKey])).toEqual([rawProfile,rawChecks])
  })
  test(`only matching confirmed physical profile and RedClix contribute optics at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height:844 })
    const matching = [
      check('current-photo-a',{grinderProfile:physicalB,setting:12,d50:500}),
      check('current-photo-b',{grinderProfile:physicalB,setting:22,d50:810}),
      check('current-sieve',{grinderProfile:physicalB,source:'sieve',sieveBracket:'600-900',rawD50:840,d50:735,calibrationFactor:.875}),
      check('different-axle',{grinderProfile:{...physicalB,redClix:true},source:'sieve',sieveBracket:'600-900',rawD50:600,d50:735,calibrationFactor:1.225}),
    ]
    const all = [...legacy,...matching]
    const {rawChecks} = await seed(page,physicalB,all)
    await page.goto('/#/grind')
    await page.getByText('Вкус и подсказки', {exact:true}).click()
    await expect(page.getByText(/Применяется калибровка по ситам/)).toContainText('×0.88')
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
