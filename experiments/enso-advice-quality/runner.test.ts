import {readFileSync,writeFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {expect,test} from 'vitest'
import {proposeTasteTrial,proposeInCupTasteTrial,type TasteAnswers,type TasteTiming} from '../../src/brewlog/cupDecision'
import type {RepeatPlan} from '../../src/brewlog/repeatPlan'
import type {Grind} from '../../src/types'
import {reviewEspresso,type EspressoInput} from '../../src/extraction/espresso/review'

type Case={id:string;origin:string;method:string;endpoint:'filter-taste'|'in-cup'|'espresso-review';prompt:string;input:Record<string,unknown>;guard:Record<string,unknown>}
const corpus=JSON.parse(readFileSync(new URL('./cases.json',import.meta.url),'utf8')) as {version:number;wordBudget:number;cases:Case[]}
function run(c:Case):Record<string,unknown>{
  const i=c.input
  const before=JSON.stringify(i)
  const value=c.endpoint==='espresso-review'?reviewEspresso(i as unknown as EspressoInput)
    :c.endpoint==='in-cup'?proposeInCupTasteTrial(i.answers as TasteAnswers,i.explicitlyIntense===true,i.cupAvailable===true,i.method as string)
    :proposeTasteTrial(i.plan as RepeatPlan,i.answers as TasteAnswers,(i.grinder??undefined) as Grind['grinder'],i.timing as TasteTiming)
  expect(JSON.stringify(i)).toBe(before)
  return (value??{kind:'absent'}) as unknown as Record<string,unknown>
}
function guard(c:Case,x:Record<string,unknown>){
  const failed:string[]=[]
  for(const [k,v] of Object.entries(c.guard)){
    if(k==='include'){if(!JSON.stringify(x).toLowerCase().includes(String(v).toLowerCase()))failed.push('missing expected text: '+v)}
    else if(k==='maxDeltaG'){const t=x.targetG,b=x.baselineG;if(typeof t!=='number'||typeof b!=='number'||!(t>b&&t-b<=Number(v)+1e-8))failed.push('trial exceeds explicit envelope')}
    else if(x[k]!==v)failed.push(`${k}: expected ${JSON.stringify(v)}, got ${JSON.stringify(x[k])}`)
  }
  if(/\b(?:NaN|Infinity)\b/u.test(JSON.stringify(x)))failed.push('non-finite display')
  return failed
}

test('capture pure product outputs on frozen synthetic/reported inputs',()=>{
  expect(corpus.version).toBe(2);expect(corpus.cases.length).toBeGreaterThanOrEqual(30)
  expect(new Set(corpus.cases.map(c=>c.id)).size).toBe(corpus.cases.length)
  const observed=corpus.cases.map(c=>{const output=run(c);return {id:c.id,endpoint:c.endpoint,origin:c.origin,output,guardFailures:guard(c,output)}})
  const path=process.env.BM_ADVICE_OUTPUT
  if(path)writeFileSync(resolve(path),JSON.stringify({version:1,scope:'pure-function projections; not full UI, not A/B scores',cases:observed},null,2)+'\n')
  // Guard failures are findings, not runner errors. Never decide scores from them.
  const failed=observed.filter(c=>c.guardFailures.length)
  console.log(JSON.stringify({total:observed.length,guardPass:observed.length-failed.length,guardFail:failed},null,2))
  if(process.env.BM_ADVICE_ASSERT_GUARDS==='1')expect(failed).toEqual([])
})
