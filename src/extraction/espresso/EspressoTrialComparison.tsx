import {formatReported,formatTrialTarget} from './format'
import {outcomeDraft} from './shotOutcome'
import {saveOutcome} from './shotJournalStorage'
import {contextConflict,type ShotContext} from './shotContext'
import {ShotFields} from './ShotFields'
import {ShotStopwatch} from './ShotStopwatch'
import {useShotStopwatch} from './useShotStopwatch'
import {useId,useState} from 'react'
import {compareEspressoTrial,type EspressoTrial,type EspressoTrialComparison,type EspressoTrialInput} from './comparison'
import {useEspressoShotSave} from './useEspressoShotSave'
import type {EspressoShotV1} from './shotJournal'

const format=(n:number,digits=1)=>n.toFixed(digits).replace('.',',')
const fields=[['dose','Доза второй чашки, г'],['beverage','Выход второй чашки, г'],['seconds','Время второй чашки, с'],['tds','TDS второй чашки, %']] as const
const sharpness=[['less','Меньше'],['same','Так же'],['more','Больше'],['unknown','Не знаю']] as const
const pleasant=[['preserved','Сохранились'],['lost','Стали хуже'],['unknown','Не знаю']] as const

export function EspressoTrialComparisonForm({baseline,sourceShot,sourceContext,onOpenJournal}:{sourceContext?:ShotContext;baseline:EspressoTrial;sourceShot:EspressoShotV1|null;onOpenJournal:()=>void}){
  const id=useId()
  const [values,setValues]=useState<Omit<EspressoTrialInput,'now'>>({dose:'',beverage:'',seconds:'',tds:'',conditions:false,sharpness:null,pleasant:null})
  const [result,setResult]=useState<EspressoTrialComparison|null>(null)
  const shot=useEspressoShotSave(values,sourceShot?{contract:'espresso-output-v1',shotId:sourceShot.id,recordedAt:sourceShot.recordedAt,expectedOutputG:baseline.targetG}:undefined)
  const conflict=shot.fields.invalid||contextConflict(sourceContext,shot.fields.context)
  const draft=sourceShot&&shot.saved&&!conflict&&result&&['supported','not-supported'].includes(result.kind)
    ?outcomeDraft(sourceShot,shot.saved,values):null
  function change<K extends keyof typeof values>(key:K,value:typeof values[K]){
    const facts=key==='dose'||key==='beverage'||key==='seconds'||key==='tds'
    setValues(previous=>({...previous,[key]:value,...(facts?{conditions:false,sharpness:null,pleasant:null}:{})}))
    setResult(null)
  }
  const stopwatch=useShotStopwatch(()=>setResult(null),seconds=>change('seconds',seconds))
  return <details className="card espresso-result espresso-compare" onToggle={event=>{if(!event.currentTarget.open&&stopwatch.running)stopwatch.cancel()}}>
    <summary>Сравнить пробную чашку</summary>
    <form className="espresso-form espresso-compare-form" aria-labelledby={id+'-heading'} onSubmit={event=>{event.preventDefault();if(stopwatch.running)return;setResult(compareEspressoTrial(baseline,{...values,conditions:!conflict&&values.conditions,now:Date.now()}))}}>
      <h2 id={id+'-heading'}>Пробная чашка</h2>
      <p className="small">Исходная: {formatReported(baseline.doseG)} г кофе → {formatReported(baseline.baselineG)} г напитка. Предложенная проба: {formatTrialTarget(baseline.targetG)} г выхода. Введи фактический результат. Для этой пробы выход должен быть больше исходного, не выше предложенного.</p>
      <ShotFields onEdit={()=>{setResult(null);setValues({...values,conditions:false,sharpness:null,pleasant:null})}} fields={shot.fields} disabled={shot.busy||!!shot.saved}/>
      {fields.map(([key,label])=><div className="espresso-field" key={key}>
        <label htmlFor={id+key}>{label}</label>
        <input id={id+key} className="input" type="text" inputMode="decimal" name={key} autoComplete="off" required={key==='dose'||key==='beverage'} value={values[key]} disabled={key==='seconds'&&stopwatch.running} onChange={event=>change(key,event.target.value)}/>
        {key==='seconds'&&<ShotStopwatch timer={stopwatch} disabled={shot.busy}/>}
      </div>)}
      {conflict&&<p role="alert">Проверь условия двух шотов. Сопоставимость не подтверждена.</p>}
      <label className="espresso-check" htmlFor={id+'-conditions'}><input id={id+'-conditions'} type="checkbox" name="conditions" aria-describedby={id+'-conditions-hint'} disabled={conflict} checked={!conflict&&values.conditions} onChange={event=>change('conditions',event.target.checked)}/>Условия сопоставимы</label>
      <p className="small" id={id+'-conditions-hint'}>То же зерно, вода, доза, помол, оборудование, давление, температура и подготовка. Сравнил вкус при похожей температуре чашек.</p>
      <fieldset className="espresso-choices">
        <legend>Неприятная резкость второй чашки</legend>
        {sharpness.map(([value,label])=><label key={value} className="espresso-check"><input type="radio" name={id+'-sharpness'} value={value} checked={values.sharpness===value} onChange={()=>change('sharpness',value)}/>{label}</label>)}
      </fieldset>
      <fieldset className="espresso-choices">
        <legend>Приятные свойства исходной чашки</legend>
        {pleasant.map(([value,label])=><label key={value} className="espresso-check"><input type="radio" name={id+'-pleasant'} value={value} checked={values.pleasant===value} onChange={()=>change('pleasant',value)}/>{label}</label>)}
      </fieldset>
      <button className="btn" type="submit" disabled={stopwatch.running}>Оценить пробу</button>
    </form>
    <div role="status" aria-label="Результат сравнения">
      {result&&<>
        {result.actualOutputG!==null&&<dl className="espresso-facts">
          <dt>Фактический выход</dt><dd>{formatReported(baseline.baselineG)} → {formatReported(result.actualOutputG)} г</dd>
          {baseline.tds!==null&&result.tds!==null&&<><dt>TDS</dt><dd>{formatReported(baseline.tds,2)} → {formatReported(result.tds,2)} %</dd></>}
          {baseline.ey!==null&&result.ey!==null&&<><dt>Расчётный EY</dt><dd>{format(baseline.ey)} → {format(result.ey)} %</dd></>}
          {baseline.seconds!==null&&result.seconds!==null&&<><dt>Время</dt><dd>{formatReported(baseline.seconds)} → {formatReported(result.seconds)} с</dd></>}
        </dl>}
        <p>{result.message}</p>
        {!draft&&<p className="small">Оценка временная. Для записи нужны две сохранённые чашки с полными одинаковыми условиями и обе оценки вкуса.</p>}
      </>}
    </div>
    {result&&result.actualOutputG!==null&&shot.canSave&&<section className="espresso-save" aria-label="Сохранение пробной чашки">
      {!sourceShot?<p className="small">Для связанной пробы сначала сохрани исходную чашку.</p>:shot.saved?
        <><p role="status">Пробная чашка сохранена.</p><button type="button" className="btn secondary" onClick={onOpenJournal}>Открыть журнал</button></>:
        <button type="button" className="btn secondary" disabled={shot.busy} onClick={()=>void shot.save()}>{shot.busy?'Сохраняю…':'Сохранить пробную чашку'}</button>}
      {shot.error&&<p role="status">{shot.error}</p>}
    </section>}
    {draft&&<OutcomeConsent key={JSON.stringify(draft)} draft={draft}/>}
  </details>
}

function OutcomeConsent({draft}:{draft:NonNullable<ReturnType<typeof outcomeDraft>>}){
  const [goal,setGoal]=useState(false)
  const [preparation,setPreparation]=useState(false)
  const [output,setOutput]=useState(false)
  const [busy,setBusy]=useState(false)
  const [saved,setSaved]=useState(false)
  const [error,setError]=useState('')
  async function save(){
    if(!goal||!preparation||!output||busy||saved)return
    setBusy(true)
    try{
      await saveOutcome({...draft,version:1,goal:'sharp',preparationAndTastingConfirmed:true,onlyOutputChanged:true})
      setSaved(true)
    }catch(e){setError(e instanceof Error?e.message:'Не удалось сохранить результат.')}
    finally{setBusy(false)}
  }
  if(saved)return <p role="status">Результат сравнения сохранён.</p>
  return <fieldset className="espresso-choices" disabled={busy}>
    <legend>Записать результат этой пары?</legend>
    <label className="espresso-check"><input type="checkbox" checked={goal} onChange={e=>setGoal(e.target.checked)}/>В исходной чашке мешала резкость, хотел её уменьшить</label>
    <label className="espresso-check"><input type="checkbox" checked={preparation} onChange={e=>setPreparation(e.target.checked)}/>Подготовка одинакова, сравнивал при похожей температуре чашек</label>
    <label className="espresso-check"><input type="checkbox" checked={output} onChange={e=>setOutput(e.target.checked)}/>Изменил только выход напитка</label>
    <button type="button" className="btn" disabled={!goal||!preparation||!output} onClick={()=>void save()}>Сохранить результат сравнения</button>
    {error&&<p role="alert">{error}</p>}
  </fieldset>
}
