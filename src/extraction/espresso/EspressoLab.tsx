import {ShotFields} from './ShotFields'
import {useId,useState} from 'react'
import {reviewEspresso,type EspressoInput,type EspressoReview,type EspressoGoal,type StrengthChoice} from './review'
import {evidenceForContextClaim} from '../../../experiments/enso-knowledge/knowledgeCore'
import {EspressoTrialComparisonForm} from './EspressoTrialComparison'
import {useEspressoShotSave} from './useEspressoShotSave'
import './espresso.css'

const format=(n:number,digits=1)=>n.toFixed(digits).replace('.',',')
const fields=[['dose','Фактическая доза, г'],['beverage','Масса напитка, г'],['seconds','Время пролива, с'],['tds','TDS рефрактометра, %']] as const
const goals:ReadonlyArray<{value:EspressoGoal;label:string}>=[
  {value:'unknown',label:'Выбрать цель'},
  {value:'sharp',label:'Меньше неприятной резкости'},
  {value:'bitter',label:'Меньше горечи'},
  {value:'both',label:'Меньше горько-кислой резкости'},
  {value:'sweetness',label:'Больше сладости'},
  {value:'pleasant',label:'Сохранить приятную кислотность'},
  {value:'keep',label:'Вкус устраивает'},
]
const strengthChoices:ReadonlyArray<{value:StrengthChoice;label:string}>=[
  {value:'unknown',label:'Не знаю'},{value:'preserve',label:'Сохранить крепость'},{value:'allow',label:'Допустимо изменение'},
]
const evidence=evidenceForContextClaim('EC-ESPRESSO-01','espresso')

export function EspressoLab({onBack,onOpenJournal}:{onBack:()=>void;onOpenJournal:()=>void}){
  const id=useId()
  const [values,setValues]=useState<Omit<EspressoInput,'now'>>({dose:'',beverage:'',seconds:'',tds:'',goal:'unknown',conditions:false,strength:'unknown'})
  const [result,setResult]=useState<EspressoReview|null>(null)
  const shot=useEspressoShotSave(values)
  function change<K extends keyof typeof values>(key:K,value:typeof values[K]){
    setValues(previous=>({...previous,[key]:value,...(key==='conditions'||key==='strength'?{}:{conditions:false,strength:'unknown' as const})}));setResult(null)
  }
  return <div className="espresso-lab">
    <button type="button" className="link" onClick={onBack}>← Лаборатория</button>
    <h1>Эспрессо</h1>
    <p className="small">Разбор фактической чашки. Сохраняй реальные измерения явно; результат сравнения сохраняется отдельно.</p>
    <form className="card espresso-form" aria-labelledby={id+'-input'} onSubmit={event=>{event.preventDefault();if(shot.fields.invalid)return;setResult(reviewEspresso({...values,now:Date.now()}))}}>
      <h2 id={id+'-input'}>Что получилось</h2>
      <p className="small">Введи реальные массы, не плановую воду. Время и TDS можно оставить пустыми.</p>
      <ShotFields onEdit={()=>change('conditions',false)} fields={shot.fields} disabled={shot.busy||!!shot.saved}/>
      {fields.map(([key,label])=><div key={key} className="espresso-field">
        <label htmlFor={id+key}>{label}</label>
        <input id={id+key} className="input" type="text" inputMode="decimal" name={key} autoComplete="off" value={values[key]} onChange={event=>change(key,event.target.value)}/>
      </div>)}
      <div className="espresso-field">
        <label htmlFor={id+'-goal'}>Цель</label>
        <select id={id+'-goal'} name="goal" className="select" value={values.goal} onChange={event=>change('goal',event.target.value as EspressoGoal)}>
          {goals.map(goal=><option key={goal.value} value={goal.value}>{goal.label}</option>)}
        </select>
      </div>
      {values.goal==='sharp'&&<>
        <div className="espresso-field">
          <label htmlFor={id+'-strength'}>Изменение крепости</label>
          <select id={id+'-strength'} name="strength" className="select" value={values.strength} onChange={event=>change('strength',event.target.value as StrengthChoice)}>
            {strengthChoices.map(choice=><option key={choice.value} value={choice.value}>{choice.label}</option>)}
          </select>
        </div>
        <label className="espresso-check" htmlFor={id+'-conditions'}>
          <input id={id+'-conditions'} name="conditions" type="checkbox" checked={values.conditions} onChange={event=>change('conditions',event.target.checked)}/>
          Могу повторить те же условия
        </label>
        <p className="small">То же зерно, вода, дозировка, помол, корзина, давление, температура и подготовка таблетки.</p>
      </>}
      <button className="btn" type="submit" disabled={shot.fields.invalid}>Разобрать чашку</button>
    </form>
    <div role="status" className={result?'card espresso-result':undefined}>
      {result&&<>
        <h2>Enso · следующая чашка</h2>
        {(result.ratio!==null||result.ey!==null)&&
          <dl className="espresso-facts">
            {result.ratio!==null&&<><dt>Пропорция по выходу</dt><dd>1 : {format(result.ratio,2)}</dd></>}
            {result.ey!==null&&<><dt>Расчётный EY</dt><dd>{format(result.ey)} %</dd></>}
          </dl>}
        {result.ey!==null&&<p className="small">EY не показывает причину вкуса или равномерность пролива.</p>}
        <p>{result.message}</p>
        {result.kind==='trial'&&<>
          <p>Выход <strong>{format(result.baselineG)} г</strong> → <strong>{format(result.targetG)} г</strong></p>
          <p>Доза {format(result.doseG)} г, помол и остальные условия без изменений. Время — результат пробы, а не второй целевой параметр.</p>
          <p className="small">Сравни неприятную резкость и приятные свойства обеих чашек при похожей температуре. Если резкость не уменьшилась или приятный вкус пропал, гипотеза не подтверждена.</p>
        </>}
        {(result.kind==='trial'||result.kind==='control')&&evidence&&<details><summary>Почему так?</summary>
          <p className="small">{evidence.claim.finding} {evidence.claim.scope} {evidence.claim.limits} {result.kind==='trial'&&'Выход в этой пробе — небольшой эксперимент BrewMate, а не рекомендованное авторами число.'}</p>
          {Object.values(evidence.sources).map(source=><p key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.authors} · {source.title}</a></p>)}
        </details>}
      </>}
    </div>
    {result&&result.ratio!==null&&shot.canSave&&<section className="card espresso-result" aria-label="Сохранение исходной чашки">
      {!shot.saved?<button type="button" className="btn secondary" disabled={shot.busy} onClick={()=>void shot.save()}>{shot.busy?'Сохраняю…':'Сохранить исходную чашку'}</button>:
        <><p role="status">Исходная чашка сохранена.</p><button type="button" className="btn secondary" onClick={onOpenJournal}>Открыть журнал</button></>}
      {shot.error&&<p role="status">{shot.error}</p>}
    </section>}
    {result?.kind==='trial'&&<EspressoTrialComparisonForm baseline={result} sourceContext={shot.fields.context} sourceShot={shot.saved} onOpenJournal={onOpenJournal}/>}
  </div>
}
