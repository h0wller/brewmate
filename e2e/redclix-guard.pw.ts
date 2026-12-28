import { calibrationField, openSection } from './grinder-helpers'
import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

const profileKey='brewmate.grinder.v1', recipesKey='brewmate.recipes.v1', logsKey='brewmate.logs.v1'
const grinder={id:'comandante-c40',label:'Моя C40',profileId:'01234567-1234-4321-8123-456789abcdef'}
for(const width of [320,390]) {
  for(const redClix of [false,true]){
    test(`manual calibration blocks unsafe C40 mode change ${redClix?'red→standard':'standard→red'} at ${width}px`,async({page})=>{
      await page.setViewportSize({width,height:844})
      const n=redClix?48:24
      const calibration={medium:n+' клика',medium_fine:'≈ 20 кл.'}
      const profile=JSON.stringify({grinder,redClix,calibration},null,2)
      const recipe={id:'old-recipe',title:'Старый план',method:'v60',doseG:15,waterG:250,tempC:93,steps:[{duration:90,pourTo:250}],createdAt:1,
        grind:{grinder,size:'medium',setting:n+' клика'}}
      const recipes=JSON.stringify([recipe],null,2)
      const logs=JSON.stringify([{...recipe,id:'old-cup',durationS:90,startedAt:5}],null,2)
      await page.addInitScript(({profileKey,recipesKey,logsKey,profile,recipes,logs})=>{
        if(!localStorage.getItem(profileKey))localStorage.setItem(profileKey,profile)
        if(!localStorage.getItem(recipesKey))localStorage.setItem(recipesKey,recipes)
        if(!localStorage.getItem(logsKey))localStorage.setItem(logsKey,logs)
      },{profileKey,recipesKey,logsKey,profile,recipes,logs})
      await page.goto('/#/grinder')
      const button=page.getByRole('button',{name:/Red Clix/})
      const value=page.getByPlaceholder('как на шкале')
      const medium=()=>calibrationField(page,'medium')
      const name=page.getByLabel('Имя профиля кофемолки')
      const raw=()=>page.evaluate(([a,b,c])=>[localStorage.getItem(a),localStorage.getItem(b),localStorage.getItem(c)],[profileKey,recipesKey,logsKey])
      const openHistoricalTimer = async () => {
        const before = await raw()
        const editor = page.url()
        const leave = async (discard: boolean) => {
          const opened = page.waitForEvent('dialog')
          const navigation = page.goto('/#/brew/old-recipe')
          const dialog = await opened
          expect(dialog.type()).toBe('confirm')
          expect(dialog.message()).toBe('Есть несохранённые изменения рецепта. Выйти без сохранения?')
          if (discard) await dialog.accept()
          else await dialog.dismiss()
          await navigation
        }
        await leave(false)
        await expect(page).toHaveURL(editor)
        await expect(page.getByRole('combobox',{name:'Метод',exact:true})).toHaveValue('hario-switch')
        expect(await raw()).toEqual(before)
        await leave(true)
        await expect(page).toHaveURL(/#\/brew\/old-recipe$/)
        expect(await raw()).toEqual(before)
      }
      await medium()
      await expect(value).toHaveValue(n+' клика')
      await openSection(page,'tools')
      await button.click()
      // A real refusal, no destructive write, no changed mode or profile id.
      expect(await raw()).toEqual([profile,recipes,logs])
      await expect(page.getByRole('alert')).toContainText('Смена режима недоступна')
      await expect(page.getByRole('alert')).toContainText('Настройки → Копия файлом → Скачать копию')
      await page.goto('/#/settings')
      await expect(page.getByRole('heading',{name:'Настройки',exact:true})).toBeVisible()
      await expect(page.getByRole('region',{name:'Резервная копия'}).getByRole('heading',{name:'Копия файлом',exact:true})).toBeVisible()
      const downloadPromise=page.waitForEvent('download')
      await page.getByRole('button',{name:'Скачать копию',exact:true}).click()
      const download=await downloadPromise
      const backup=JSON.parse(await readFile(await download.path(),'utf8'))
      expect(backup.grinderProfile).toEqual(JSON.parse(profile))
      expect(await raw()).toEqual([profile,recipes,logs])
      await page.goto('/#/grinder')
      await expect(name).toHaveValue(grinder.label)
      await page.reload()
      await medium()
      await expect(value).toHaveValue(n+' клика')
      await expect(name).toHaveValue(grinder.label)
      await page.goto('/#/grind')
      await expect(page.getByRole('textbox',{name:'Настройка кофемолки',exact:true})).toHaveValue(String(n))
      await page.goto('/#/brew/new')
      await page.getByRole('combobox',{name:'Метод',exact:true}).selectOption('hario-switch')
      await expect(page.locator('.recipe-offer')).toContainText(n+' клика')
      await openHistoricalTimer()
      await expect(page.locator('.timer-summary')).toContainText('Настройка сохранена в плане.')
      await expect(page.locator('.timer-summary')).toContainText(n+' клика')
      expect(await raw()).toEqual([profile,recipes,logs])
      await page.goto('/#/grinder')
      // Explicit clearing of the two current fields, not an automatic reset.
      await (await calibrationField(page,'medium_fine')).fill('')
      await (await medium()).fill('')
      await openSection(page,'tools')
      await button.click()
      let switched=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)!),profileKey)
      expect(switched.redClix).toBe(!redClix)
      expect(switched.calibration).toEqual({})
      expect(switched.grinder.profileId).toBeUndefined()
      expect((await raw()).slice(1)).toEqual([recipes,logs])
      await page.reload()
      await expect(name).toHaveValue('Comandante C40')
      await page.goto('/#/grind')
      await expect(page.getByRole('textbox',{name:'Настройка кофемолки',exact:true})).toHaveValue('')
      await page.goto('/#/brew/new')
      await page.getByRole('combobox',{name:'Метод',exact:true}).selectOption('hario-switch')
      await expect(page.locator('.recipe-offer')).not.toContainText(n+' клика')
      await openHistoricalTimer()
      await expect(page.locator('.timer-summary')).toContainText(n+' клика')
      await expect(page.locator('.timer-summary')).toContainText('Кофемолка не подтверждена. Сверьте настройку перед стартом.')
      await page.goto('/#/grinder')
      await name.fill('Новый режим')
      await page.getByRole('button',{name:'Создать профиль',exact:true}).click()
      await (await medium()).fill('37 кликов')
      await page.reload()
      switched=await page.evaluate(k=>JSON.parse(localStorage.getItem(k)!),profileKey)
      expect(switched.grinder.profileId).toBeTruthy()
      expect(switched.grinder.profileId).not.toBe(grinder.profileId)
      expect(switched.calibration).toEqual({medium:'37 кликов'})
      expect(switched.redClix).toBe(!redClix)
      await page.goto('/#/grind')
      await expect(page.getByRole('textbox',{name:'Настройка кофемолки',exact:true})).toHaveValue('37')
      await page.goto('/#/brew/new')
      await page.getByRole('combobox',{name:'Метод',exact:true}).selectOption('hario-switch')
      await expect(page.locator('.recipe-offer')).toContainText('37 кликов')
      expect((await raw()).slice(1)).toEqual([recipes,logs])
    })
  }
}
