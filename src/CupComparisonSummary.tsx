import {useRef} from 'react'
import type {BrewLog} from './types'
import {compareCups} from './brewlog/compare'
import {fmt} from './useBrewTimer'
import {LivingEnsoCue} from './companion/LivingEnsoCue'

/** Actual saved facts on the same scale, as in the 24 Dec Recipe32 reference.
 * A difference in timer duration is not a diagnosis of extraction. */
export function CupComparisonSummary({first,second,comparison,active=true}:{
  first:BrewLog; second:BrewLog; comparison:ReturnType<typeof compareCups>; active?:boolean
}) {
  const cue = useRef<HTMLElement>(null)
  const recorded = comparison.rows.find(row=>row.label==='Длительность по таймеру')
  const a = recorded?.first !== undefined && Number.isFinite(first.durationS) ? first.durationS : undefined
  const b = recorded?.second !== undefined && Number.isFinite(second.durationS) ? second.durationS : undefined
  const planned = comparison.rows.find(row=>row.label==='Шаги по плану (длительность / вода накопительно)')
  const planA = planned?.first !== undefined ? first.steps.reduce((sum,step)=>sum+step.duration,0) : undefined
  const planB = planned?.second !== undefined ? second.steps.reduce((sum,step)=>sum+step.duration,0) : undefined
  const scale = Math.max(1,a??0,b??0,planA??0,planB??0)
  const delta = a !== undefined && b !== undefined ? b-a : undefined
  // One observation per pair: a measured time difference, otherwise a single
  // documented plan difference. An unknown time is not a zero or a diagnosis.
  const timeCue = active && delta !== undefined && delta !== 0
  const planCue = active && !timeCue && first.method === second.method && comparison.keyChanges.length === 1
  const change = planCue ? comparison.keyChanges[0] : undefined
  const scene = timeCue || change ? JSON.stringify([first.id,first.createdAt,second.id,second.createdAt, timeCue ? ['time',a,b] : ['plan',change?.label,change?.first,change?.second]]) : ''
  // Differing unverified physical grinder settings may be read, but must not
  // be treated as an established comparable grind change (see compareCups).
  const manualGrind = comparison.rows.find(row=>row.label==='Помол по плану'&&row.differs)
  const unconfirmedGrind = manualGrind && !comparison.keyChanges.some(row=>row.label===manualGrind.label)
  const sharedPlan = ['Доза по плану','Вода по плану','Температура по плану'].map(label =>
    comparison.rows.find(row=>row.label===label && !row.differs && row.first!==undefined && row.first===row.second)?.first)
  const knownOtherPlan = sharedPlan.filter((value): value is string => typeof value === 'string')
  const compactSetting = unconfirmedGrind && typeof first.grind?.setting==='string' && typeof second.grind?.setting==='string'
  const otherPlan = knownOtherPlan.length>0 ? <p className="study-other-plan"><span>Без изменений по плану</span><strong>{knownOtherPlan.join(' · ')}</strong></p> : null
  return <>
    <section className="study-time-pair" aria-label="Длительность по таймеру" ref={timeCue ? cue : undefined} data-enso-cue={timeCue ? '' : undefined}>
      <h3>Время чашек</h3>
      <div className="study-paired-readings">
        {([a,b] as const).map((value,index)=><div key={index}>
          <span>Чашка {index===0?'А':'Б'}</span>
          <strong data-extended-time={value!==undefined&&fmt(value).length>5?'':undefined}>{value===undefined?'—':fmt(value)}</strong>
          <small>{value===undefined?'Нет данных':'По таймеру'}</small>
        </div>)}
      </div>
      {(planA!==undefined||planB!==undefined)&&<p className="study-pair-plan">{planA!==undefined&&planA===planB?'План обеих · '+fmt(planA):'План · А '+(planA===undefined?'—':fmt(planA))+' · Б '+(planB===undefined?'—':fmt(planB))}</p>}
      {([a,b] as const).some(value=>value!==undefined)&&<div className="study-pair-bars" aria-hidden="true">
        {([a,b] as const).map((value,index)=>{
          const plan=index===0?planA:planB
          return <div key={index}><b>{index===0?'А':'Б'}</b><span><i style={{width:value===undefined?'0%':value/scale*100+'%'}}/>{plan!==undefined&&<em style={{left:plan/scale*100+'%'}}/>}</span></div>
        })}
      </div>}
      {delta!==undefined&&<div className="study-time-delta"><strong data-enso-target={timeCue ? '' : undefined}>{delta===0?'0':Math.abs(delta)} с</strong>
        <span>{delta===0?'Одинаковое время':delta>0?'Чашка Б дольше':'Чашка А дольше'}</span>
      </div>}
    </section>
    {comparison.keyChanges.length>0&&<section className="study-plan-change" aria-label="Что изменилось в плане" ref={planCue ? cue : undefined} data-enso-cue={planCue ? '' : undefined}>
      <h3>Что изменилось в плане</h3>
      <ul aria-label="Что изменилось в плане">{comparison.keyChanges.map(row=><li key={row.label}>
        <strong data-enso-target={planCue ? '' : undefined}>{row.label}: </strong><span className="study-compare-values"><span>{row.first}</span>{' '}<b aria-hidden="true">→</b>{' '}<span>{row.second}</span></span>
      </li>)}</ul>
      {otherPlan}
    </section>}
    {unconfirmedGrind&&manualGrind&&<section className="study-plan-change" aria-label="Записанные настройки помола">
      <h3>Записанные настройки помола</h3>
      <div className="study-compare-values"><span>{compactSetting?first.grind?.setting:manualGrind.first}</span><b aria-hidden="true">→</b><span>{compactSetting?second.grind?.setting:manualGrind.second}</span></div>
      {compactSetting && <p className="small">{manualGrind.first} → {manualGrind.second}</p>}
      {otherPlan}
      <p className="small">Физический профиль не подтверждён: это записи, а не сопоставимые шкалы.</p>
    </section>}
    <LivingEnsoCue anchor={cue} scene={scene} enabled={!!scene}/>
  </>
}
