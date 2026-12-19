import { writeFile } from 'node:fs/promises'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const names = ['Аромат сухого кофе', 'Аромат напитка', 'Вкус', 'Послевкусие', 'Кислотность', 'Сладость', 'Тактильность']
const sections = [[0, 1], [2, 3], [4], [5], [6]]
const intensities = [0, 2, 4, 6, 8, 10, 15]
const descriptions = ['Смородина', 'Жасмин', 'Чай', 'Шоколад', 'Яблочная', 'Мёд', 'Шелковистая']
const tags = [['Ягоды'], ['Какао'], ['Кислый', 'Сладкий'], ['Гладкая']]
const storageKey = 'brewmate.cva.103-104.v1'

for (const width of [320, 390]) {
  for (const theme of ['light', 'dark']) {
    test(`CVA-103 touch, accessibility and visual evidence at ${width}px / ${theme}`, async ({ page, context, request }, testInfo) => {
      test.setTimeout(90_000)
      await page.setViewportSize({ width, height: 844 })
      expect(testInfo.project.use.hasTouch).toBe(true)
      const response = await request.post('/__e2e/switch', { data: { version: 'v1' } })
      expect(response.ok()).toBe(true)
      await page.goto('/#/cupping')
      // Verify a real touch event on the loaded page, not a browser capability
      // value from about:blank (WebKit may report zero there).
      const entry = page.getByRole('region', { name: 'Начать каппинг' })
      await entry.getByRole('radio', { name: /SCA-103/ }).check()
      const newCupping = entry.getByRole('button', { name: 'Самостоятельно', exact: true })
      await newCupping.evaluate(button => {
        button.addEventListener('touchstart', event => {
          if (event.isTrusted && event.touches.length > 0) document.documentElement.dataset.cvaQaTouch = 'received'
        }, { once: true, passive: true })
      })
      await newCupping.tap()
      await expect(page.locator('html')).toHaveAttribute('data-cva-qa-touch', 'received')
      const applyTheme = async () => {
        await page.locator('html[data-bmux]').evaluate((root, mode) => root.setAttribute('data-theme', mode), theme)
        expect(await page.locator('html').evaluate(root => getComputedStyle(root).getPropertyValue('--bmux-bg').trim().toUpperCase())).toBe(theme === 'light' ? '#F7F6F2' : '#141B17')
      }
      await applyTheme()
      const form = page.getByRole('group', { name: 'Редактор пробы CVA' })
      const title = form.getByRole('textbox', { name: 'Название пробы', exact: true })
      await title.fill('Синтетическая CVA QA')
      await form.getByRole('textbox', { name: 'Степень обжарки', exact: true }).fill('Светлая')
      const panels = form.locator('.cva-descriptive > details')
      await expect(panels).toHaveCount(5)
      await expect(panels.locator('.cva-intensity-summary')).toHaveCount(0)
      // Fresh browser context: record and dismiss the existing global PWA notice
      // through its public UI, not by hiding it with test CSS.
      const notice = page.locator('.pwa-update').filter({ hasText: 'BrewMate готов работать офлайн' })
      await expect(notice).toBeVisible({ timeout: 15_000 })
      await page.screenshot({ path: testInfo.outputPath('00-offline-ready.png') })
      await notice.getByRole('button', { name: 'Понятно', exact: true }).tap()
      await expect(notice).toHaveCount(0)
      await title.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('01-form-entry.png') })
      await context.setOffline(true)
      for (let i = 0; i < sections.length; i++) {
        const panel = panels.nth(i)
        const summary = panel.locator(':scope > summary')
        await summary.tap()
        await expect(panel).toHaveAttribute('open', '')
        expect((await summary.boundingBox())?.height).toBeGreaterThanOrEqual(44)
        for (const index of sections[i]) {
          const scale = panel.getByRole('combobox', { name: 'Интенсивность: ' + names[index], exact: true })
          const control = await scale.evaluate(el => {
            const style = getComputedStyle(el)
            return { tag: el.tagName, image: style.backgroundImage, padding: parseFloat(style.paddingInlineEnd) }
          })
          expect(control.tag).toBe('SELECT')
          expect.soft(control.image, `Visible indicator for ${names[index]}`).not.toBe('none')
          expect.soft(control.padding).toBeGreaterThanOrEqual(36)
          await scale.focus()
          await expect(scale).toBeFocused()
          await scale.press('Tab')
          await expect(scale).not.toBeFocused()
          await scale.selectOption(String(intensities[index]))
          expect((await scale.boundingBox())?.height).toBeGreaterThanOrEqual(44)
          // Bring the whole control into the unobstructed reading area using
          // ordinary scrolling. Keep the companion and navigation visible.
          await scale.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }))
          await expect.poll(() => scale.evaluate(el => {
            const rect = el.getBoundingClientRect()
            const y = rect.top + rect.height / 2
            return [rect.left + 12, rect.left + rect.width / 2, rect.right - 16]
              .every(x => el.contains(document.elementFromPoint(x, y)))
          }), { message: 'Scale and its indicator must be reachable after scrolling' }).toBe(true)
          // Native WebKit select can paint a different background than computed CSS.
          // Sample the rendered control's blank center, away from text and arrow.
          const png = await scale.screenshot({ path: testInfo.outputPath(`scale-${index}-render.png`), scale: 'css' })
          const rendered = await page.evaluate(async ({ data, foreground }) => {
            const img = new Image()
            img.src = 'data:image/png;base64,' + data
            await img.decode()
            const canvas = document.createElement('canvas')
            canvas.width = img.width
            canvas.height = img.height
            const ctx = canvas.getContext('2d')
            if (!ctx) throw new Error('Canvas unavailable for rendered select check')
            ctx.drawImage(img, 0, 0)
            const pixel = Array.from(ctx.getImageData(Math.floor(img.width * .6), Math.floor(img.height * .5), 1, 1).data).slice(0, 3)
            // Look for painted foreground pixels inside the arrow area, not the border.
            const arrow = ctx.getImageData(img.width - 24, Math.floor(img.height / 2) - 7, 19, 15).data
            let foregroundPixels = 0
            for (let offset = 0; offset < arrow.length; offset += 4) {
              if (foreground.every((channel, index) => Math.abs(arrow[offset + index] - channel) <= 24)) foregroundPixels++
            }
            return { pixel, foregroundPixels }
          }, { data: png.toString('base64'), foreground: theme === 'light' ? [32, 43, 37] : [237, 242, 234] })
          const expected = theme === 'light' ? [228, 234, 224] : [38, 56, 45]
          const delta = Math.max(...rendered.pixel.map((channel, index) => Math.abs(channel - expected[index])))
          expect.soft(delta, `Rendered ${names[index]} background: ${rendered.pixel.join(',')} vs ${expected.join(',')}`).toBeLessThanOrEqual(12)
          expect.soft(rendered.foregroundPixels, `Rendered ${names[index]} indicator pixels`).toBeGreaterThanOrEqual(10)
        }
        if ([0, 1, 4].includes(i)) {
          const selections = i === 0 ? [[0, 'Ароматические дескрипторы']] as const
            : i === 1 ? [[1, 'Ароматические дескрипторы'], [2, 'Основные вкусы']] as const
              : [[3, 'Дескрипторы текстуры']] as const
          for (const [groupIndex, legend] of selections) {
            const group = panel.getByRole('group', { name: legend, exact: true })
            // Exercise every card once, then leave only the fixture selections.
            if (width === 320 && theme === 'dark') {
              const choices = group.getByRole('checkbox')
              await expect(choices).toHaveCount([20, 20, 5, 5][groupIndex])
              for (const choice of await choices.all()) {
                const card = choice.locator('..')
                await card.tap()
                await expect(choice).toBeChecked()
                await expect(summary).toContainText('1/' + (groupIndex < 2 ? 5 : 2))
                await card.tap()
                await expect(choice).not.toBeChecked()
              }
            }
            for (const tag of tags[groupIndex]) {
              const checkbox = group.getByRole('checkbox', { name: tag, exact: true })
              const label = checkbox.locator('..')
              expect((await label.boundingBox())?.height).toBeGreaterThanOrEqual(44)
              await label.tap()
              await expect(checkbox).toBeChecked()
            }
          }
          await panel.locator('.cva-specific-notes > summary').tap()
        } else {
          await expect(panel.getByRole('checkbox')).toHaveCount(0)
        }
        for (const index of sections[i]) {
          await panel.getByRole('textbox', { name: 'Дескрипторы: ' + names[index], exact: true }).fill(descriptions[index])
        }
        await summary.scrollIntoViewIfNeeded()
        await page.screenshot({ path: testInfo.outputPath(`section-${i + 1}-controls.png`) })
        for (const [j, group] of (await panel.locator('.cva-descriptor-fieldset').all()).entries()) {
          await group.locator('legend').scrollIntoViewIfNeeded()
          await page.screenshot({ path: testInfo.outputPath(`section-${i + 1}-choices-${j + 1}.png`) })
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      }
      await form.getByRole('textbox', { name: 'Заметки к описанию', exact: true }).fill('Синтетические данные')
      const save = form.getByRole('button', { name: 'Сохранить пробу CVA', exact: true })
      await save.scrollIntoViewIfNeeded()
      await page.screenshot({ path: testInfo.outputPath('02-save.png') })
      // All five sections and their optional notes are open for the scan.
      // Scope excludes unrelated historical debt elsewhere in the app.
      const axe = await new AxeBuilder({ page }).include('.cva-editor')
        .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze()
      const report = testInfo.outputPath('axe-cva.json')
      await writeFile(report, JSON.stringify(axe, null, 2))
      await testInfo.attach('axe-cva', { path: report, contentType: 'application/json' })
      expect.soft(axe.violations.map(({ id, impact, nodes }) => ({
        id, impact, targets: nodes.map(({ target }) => target),
      }))).toEqual([])
      expect(await page.evaluate(key => localStorage.getItem(key), storageKey)).toBeNull()
      await save.tap()
      await expect(form.getByRole('status')).toContainText('Проба сохранена в этом браузере.')
      const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), storageKey)
      expect(stored).toHaveLength(1)
      expect(stored[0]).toMatchObject({
        name: 'Синтетическая CVA QA', roast: 'Светлая', intensity: intensities, descriptors: descriptions,
        tags, descriptiveNotes: 'Синтетические данные',
      })
      await context.setOffline(false)
      await page.reload()
      await page.getByRole('button', { name: 'Синтетическая CVA QA', exact: true }).tap()
      await expect(form.getByRole('textbox', { name: 'Название пробы', exact: true })).toHaveValue('Синтетическая CVA QA')
      await applyTheme()
      for (const [i, indices] of sections.entries()) {
        const readings = panels.nth(i).locator('.cva-intensity-summary')
        await expect(readings).toHaveText(indices.map(index =>
          (indices.length === 1 ? 'Интенсивность' : names[index]) + ' ' + intensities[index] + ' из 15'))
        for (const reading of await readings.all()) await expect(reading).toBeVisible()
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width)
      await panels.nth(2).evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      await page.screenshot({ path: testInfo.outputPath('03-closed.png'), scale: 'css' })
      await expect(panels.nth(0).locator(':scope > summary')).toContainText('1/5')
      await expect(panels.nth(1).locator(':scope > summary')).toContainText('1/5 · 2/2')
      await expect(panels.nth(4).locator(':scope > summary')).toContainText('1/2')
      const aroma = panels.first()
      const toggle = aroma.locator(':scope > summary')
      await toggle.tap()
      await expect(aroma.locator('.cva-intensity-summary:visible')).toHaveCount(0)
      await aroma.getByRole('combobox').last().selectOption('')
      await toggle.tap()
      await expect(aroma.locator('.cva-intensity-summary')).toHaveText(['Аромат сухого кофе 0 из 15'])
      await toggle.tap()
      await aroma.getByRole('combobox').first().selectOption('')
      await toggle.tap()
      await expect(aroma.locator('.cva-intensity-summary')).toHaveCount(0)
      await expect(form.getByRole('button', { name: 'Скачать пробу CVA (JSON)' })).toBeDisabled()
      expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? '[]'), storageKey)).toEqual(stored)
    })
  }
}
