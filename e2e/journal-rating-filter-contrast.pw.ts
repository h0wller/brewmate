import { expect,test } from '@playwright/test'
import { createBrewLogProvenance,updateBrewLogWithProvenance } from '../src/brewlog/provenance'
import type { BrewLog } from '../src/types'

// New focused contrast/keyboard contract. Existing journal rating semantics
// remain in journal-rating-filter.pw.ts without changes. Synthetic cups only.
for(const width of [320,390])test(`Journal rating filter contrast and actual keyboard focus · ${width}`,async({page},info)=>{
  await page.setViewportSize({width,height:844})
  const raw:BrewLog={id:'unrated',title:'Без оценки QA',recipeId:'recipe',method:'v60',doseG:15,waterG:250,tempC:93,
    steps:[{duration:180,pourTo:250}],startedAt:1,createdAt:180001,durationS:180}
  const ratedDraft:BrewLog={...raw,id:'rated',title:'С оценкой QA',startedAt:200001,createdAt:380001}
  const rated=updateBrewLogWithProvenance({...ratedDraft,provenance:createBrewLogProvenance(ratedDraft,ratedDraft.createdAt)},{rating:4,taste:'balanced'},ratedDraft.createdAt+1)
  await page.addInitScript(seed=>{
    if(localStorage.getItem('brewmate.logs.v1')===null)localStorage.setItem('brewmate.logs.v1',seed)
  },JSON.stringify([raw,rated]))
  await page.goto('/#/journal')
  const notice=page.getByRole('button',{name:'Понятно',exact:true});if(await notice.isVisible())await notice.click()
  const filter=page.getByRole('combobox',{name:'Оценка чашки',exact:true})
  const plain=page.getByRole('button',{name:/^Без оценки QA/}),scored=page.getByRole('button',{name:/^С оценкой QA/})
  await expect(filter).toHaveValue('all')
  await expect(plain).toBeVisible();await expect(scored).toBeVisible()
  const before=await page.evaluate(()=>JSON.stringify(Object.entries(localStorage).sort()))
  const search=page.getByRole('searchbox',{name:'Поиск по журналу'})
  await search.focus();await page.keyboard.press('Tab')
  await expect(filter).toBeFocused()
  const samples=await filter.evaluate(select=>{
    type Pixel=[number,number,number,number]
    const canvas=document.createElement('canvas');canvas.width=1;canvas.height=1
    const ctx=canvas.getContext('2d')!
    const pixel=(value:string):Pixel=>{
      ctx.clearRect(0,0,1,1);ctx.fillStyle=value;ctx.fillRect(0,0,1,1)
      const [r,g,b,a]=ctx.getImageData(0,0,1,1).data;return [r,g,b,a/255]
    }
    const over=(top:Pixel,bottom:Pixel):Pixel=>{
      const a=top[3]+bottom[3]*(1-top[3])
      return a===0?[0,0,0,0]:[0,1,2].map(i=>(top[i]*top[3]+bottom[i]*bottom[3]*(1-top[3]))/a).concat(a) as Pixel
    }
    // Author/computed paints only; native system picker is not rendered or
    // asserted here. For a transparent option, resolve through the select.
    const backdrop=(el:Element):Pixel=>over(pixel(getComputedStyle(el).backgroundColor),el.parentElement?backdrop(el.parentElement):[255,255,255,1])
    const luminance=(value:Pixel)=>value.slice(0,3).map(v=>{const s=v/255;return s<=0.04045?s/12.92:((s+0.055)/1.055)**2.4}).reduce((n,c,i)=>n+c*[0.2126,0.7152,0.0722][i],0)
    const contrast=(a:Pixel,b:Pixel)=>{const [hi,lo]=[luminance(a),luminance(b)].sort((x,y)=>y-x);return (hi+0.05)/(lo+0.05)}
    const paint=(el:Element)=>{const css=getComputedStyle(el),bg=backdrop(el);return {text:el.textContent?.trim(),fg:css.color,bg:css.backgroundColor,effectiveBackground:bg,ratio:contrast(over(pixel(css.color),bg),bg)}}
    const css=getComputedStyle(select),r=select.getBoundingClientRect(),at=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)
    return {selected:paint(select),options:Array.from(select.querySelectorAll('option'),paint),
      height:r.height,hit:!!at&&select.contains(at),active:document.activeElement===select,focusVisible:select.matches(':focus-visible'),
      outline:{style:css.outlineStyle,width:css.outlineWidth,color:css.outlineColor,offset:css.outlineOffset},
      study:document.documentElement.getAttribute('data-recipe-study'),scrollWidth:document.documentElement.scrollWidth}
  })
  console.log(JSON.stringify({width,samples}))
  await page.screenshot({path:info.outputPath('rating-filter-focused.png')})
  expect.soft(samples.height).toBeGreaterThanOrEqual(44);expect.soft(samples.hit).toBe(true)
  expect.soft(samples.scrollWidth).toBeLessThanOrEqual(width)
  expect.soft(samples.active).toBe(true);expect.soft(samples.focusVisible).toBe(true)
  expect.soft(samples.outline.style).not.toBe('none');expect.soft(parseFloat(samples.outline.width)).toBeGreaterThan(0)
  expect.soft(samples.selected.ratio,'closed select text contrast').toBeGreaterThanOrEqual(4.5)
  for(const option of samples.options)expect.soft(option.ratio,`computed option paint: ${option.text} (not native picker)`).toBeGreaterThanOrEqual(4.5)
  await filter.press('ArrowDown');await expect(filter).toHaveValue('rated')
  await expect(scored).toBeVisible();await expect(plain).toHaveCount(0)
  await page.screenshot({path:info.outputPath('rating-filter-rated.png')})
  await filter.press('ArrowDown');await expect(filter).toHaveValue('unconfirmed')
  await expect(plain).toBeVisible();await expect(scored).toHaveCount(0)
  await filter.selectOption('all');await expect(plain).toBeVisible();await expect(scored).toBeVisible()
  expect(await page.evaluate(()=>JSON.stringify(Object.entries(localStorage).sort()))).toBe(before)
})
