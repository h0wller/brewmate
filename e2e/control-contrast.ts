import { expect, type Locator } from '@playwright/test'

export async function expectControlContrast(field: Locator) {
  const ratio=await field.evaluate(el=>{
    const rgb=(s:string)=>(s.match(/[\d.]+/g)??[]).slice(0,3).map(Number)
    const y=(v:number[])=>v.map(n=>n/255).map(n=>n<=.04045?n/12.92:((n+.055)/1.055)**2.4).reduce((a,b,i)=>a+b*[.2126,.7152,.0722][i],0)
    const style=getComputedStyle(el),a=y(rgb(style.color)),b=y(rgb(style.backgroundColor))
    return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
  })
  expect(ratio).toBeGreaterThanOrEqual(4.5)
}
