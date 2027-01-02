import {RepeatNavigation} from './repeatPlan'
import {pairGoals,preserveLabels} from './goalPair'
import {grinderLabel} from '../../grinders/grind'
import {formatReported,formatTrialTarget} from './format'
import {ShotFields} from './ShotFields'
import {ShotStopwatch} from './ShotStopwatch'
import {useShotStopwatch} from './useShotStopwatch'
import {useContext,useEffect,useId,useRef,useState} from 'react'
import {espressoGoalLabels,reviewEspresso,type EspressoInput,type EspressoReview,type EspressoGoal,type StrengthChoice,type SharpTiming} from './review'
import {keepRepeatCue} from './keepRepeat'
import {excludedTdsNotice} from './tdsExclusion'
import {evidenceForContextClaim} from '../../../experiments/enso-knowledge/knowledgeCore'
import {EspressoTrialComparisonForm} from './EspressoTrialComparison'
import {useEspressoShotSave} from './useEspressoShotSave'
import {useShotReuse} from './useShotReuse'
import './espresso.css'

const format=(n:number,digits=1)=>n.toFixed(digits).replace('.',',')
const exactOutput=(n:number)=>String(n).replace('.',',')
const fields=[['dose','Фактическая доза, г'],['beverage','Масса напитка, г'],['seconds','Время пролива, с'],['tds','TDS рефрактометра, %']] as const
const goals=Object.entries(espressoGoalLabels) as ReadonlyArray<[EspressoGoal,string]>
const strengthChoices:ReadonlyArray<{value:StrengthChoice;label:string}>=[
  {value:'unknown',label:'Не знаю'},{value:'preserve',label:'Сохранить крепость'},{value:'allow',label:'Допустимо изменение'},
]
const evidence=evidenceForContextClaim('EC-ESPRESSO-01','espresso')
const coolingEvidence=evidenceForContextClaim('EC-SENSORY-02','espresso')

export function EspressoLab({onBack,onOpenJournal}:{onBack:()=>void;onOpenJournal:()=>void}){
  const navigation=useContext(RepeatNavigation)
  const [plan,setPlan]=useState(navigation?.plan)
  const [confirmed,setConfirmed]=useState(false)
  const [stale,setStale]=useState(false)
  const c=plan?.context
  const id=useId()
  const [values,setValues]=useState<Omit<EspressoInput,'now'>>({dose:'',beverage:'',seconds:'',tds:'',goal:plan&&plan.goal!=='dry'?plan.goal:'unknown',conditions:false,strength:'unknown',sharpTiming:''})
  const [result,setResult]=useState<EspressoReview|null>(null)
  const [tdsExcluded,setTdsExcluded]=useState(false)
  const shot=useEspressoShotSave(values)
  const memory=useShotReuse()
  const selection=memory.snapshot?.selection
  const memoryResult=useRef<HTMLParagraphElement>(null)
  const memoryAnswer=memory.snapshot?.answer
  useEffect(()=>{
    // The chosen button disappears after an explicit answer.
    if(memoryAnswer==='confirmed'||memoryAnswer==='skip')memoryResult.current?.focus()
  },[memoryAnswer])
  const ordinaryTrial=result?.kind==='trial'&&selection?.kind==='none'
  const historical=result?.kind==='trial'&&selection?.kind==='candidate'?selection:null
  // Dryness is a comparison goal only. Keep the numerical review neutral.
  const dryPlan=plan?.goal==='dry'?plan:null
  const relevantEvidence=values.goal==='sharp'&&(values.sharpTiming==='cooled-only'||values.sharpTiming==='hot-only')?coolingEvidence:evidence
  const analysisMessage=dryPlan&&result?.kind==='goal'
    ?`По замерам нельзя определить причину сухости. При похожей температуре сравни две чашки. Стало ли меньше сухости?`+(dryPlan.preserve==='none'?'':` Удалось ли ${preserveLabels[dryPlan.preserve].toLowerCase()}?`)
    :result?.kind==='trial'&&!ordinaryTrial
    ?selection?.kind==='blocked'?selection.message:memory.snapshot?.answer==='confirmed'
      ?'Условия отмечены сопоставимыми. Прошлая оценка не доказывает текущий вкус.'
      :memory.snapshot?.answer==='skip'?'Сопоставимость не подтверждена. Пока не меняй выход.':'Сначала проверь сопоставимость с прежней пробой; пока не меняй выход.'
    :result?.message
  const keepCue=result?.kind==='keep'&&(values.goal==='keep'||values.goal==='pleasant')
    ?keepRepeatCue({dose:values.dose,beverage:values.beverage,goal:values.goal,context:shot.fields.context})
    :null
  const tdsNotice=result?excludedTdsNotice({goal:values.goal,kind:result.kind,tds:values.tds,excluded:tdsExcluded,beverage:values.beverage}):null
  const displayedMessage=tdsNotice?.replacesAdvice?tdsNotice.text:analysisMessage
  const stopwatch=useShotStopwatch(()=>{setTdsExcluded(false);setResult(null);memory.clear()},seconds=>change('seconds',seconds))
  function analyze(){
    if(shot.fields.invalid||stopwatch.running)return
    const review=reviewEspresso({...values,now:Date.now()})
    if(review.kind==='trial')memory.analyze(review,shot.fields.context)
    else memory.clear()
    setResult(review)
  }
  function confirmPlan(){
    if(!plan||!c)return
    try{plan.verify()}catch{setStale(true);return}
    shot.fields.set({lot:c.lot!.id,water:c.water!.id,useGrinder:true,setting:c.grind!.setting!,
      machine:c.machine!,basket:c.basket!,temperatureC:String(c.temperatureC),pressureBar:String(c.pressureBar)})
    setConfirmed(true)
    setTdsExcluded(false)
    change('conditions',false)
  }
  async function saveSource(){await shot.save(plan?.verify);memory.refreshCurrent()}
  function excludeDoubtfulTds(){
    if(shot.busy||shot.saved)return
    // This is the same cup, not a change to its preparation or taste.
    // Invalidate derived analysis and memory but retain explicitly entered context.
    setTdsExcluded(true);setValues(previous=>({...previous,tds:''}));setResult(null);memory.clear()
  }
  function change<K extends keyof typeof values>(key:K,value:typeof values[K]){
    if(key==='dose'||key==='beverage'||key==='seconds'||key==='tds')setTdsExcluded(false)
    setValues(previous=>({...previous,[key]:value,...(key==='conditions'||key==='strength'||key==='sharpTiming'?{}:{conditions:false,strength:'unknown' as const}),...(key==='conditions'||key==='strength'||key==='sharpTiming'?{}:{sharpTiming:'' as const})}));setResult(null);memory.clear()
  }
  return <div className="espresso-lab">
    <button type="button" className="link" onClick={onBack}>← Лаборатория</button>
    <h1>Эспрессо</h1>
    <p className="small">Разбор фактической чашки. Сохраняй реальные измерения явно; результат сравнения сохраняется отдельно.</p>
    {plan&&c&&!shot.saved&&<section className="card espresso-save" aria-label="План повтора">
      <h2>План повтора · {plan.dose} г → {plan.output} г</h2>
      <p>{pairGoals.find(([goal])=>goal===plan.goal)?.[1]} · {preserveLabels[plan.preserve]}</p>
      <p>{c.lot?.name} · {c.water?.name} · {grinderLabel(c.grind)} · {c.grind?.setting}</p>
      <p>Машина · {c.machine} · Корзина · {c.basket} · {c.temperatureC} °C · {c.pressureBar} бар</p>
      <p>Внеси новые замеры. Если условия другие, укажи их вручную. Чашка сохранится отдельно.</p>
      {stale?<p role="alert">Оценка или профили изменились. Проверь журнал заново.</p>:
        !confirmed&&<button type="button" className="btn" onClick={confirmPlan}>Использовал эти условия</button>}
      <button type="button" className="btn secondary" disabled={shot.busy} onClick={()=>{
        if(confirmed)shot.fields.set({lot:'',water:'',useGrinder:false,setting:'',machine:'',basket:'',temperatureC:'',pressureBar:''})
        setTdsExcluded(false);setPlan(null);change('goal','unknown')
      }}>Отменить повтор</button>
    </section>}
    <form className="card espresso-form" aria-labelledby={id+'-input'} onSubmit={event=>{event.preventDefault();analyze()}}>
      <h2 id={id+'-input'}>Что получилось</h2>
      <p className="small">Введи реальные массы, не плановую воду. Время и TDS можно оставить пустыми.</p>
      <ShotFields onEdit={()=>{setTdsExcluded(false);setPlan(null);change('conditions',false);change('sharpTiming','')}} fields={shot.fields} disabled={shot.busy||!!shot.saved}/>
      {fields.map(([key,label])=><div key={key} className="espresso-field">
        <label htmlFor={id+key}>{label}</label>
        <input id={id+key} className="input" type="text" inputMode="decimal" name={key} autoComplete="off" value={values[key]} disabled={key==='seconds'&&stopwatch.running} onChange={event=>change(key,event.target.value)}/>
        {key==='tds'&&values.tds.trim()&&!shot.saved&&<>
          <p className="small">Сомневаешься в показании? Проверь калибровку по инструкции прибора и повтори замер. Можно очистить поле и сохранить чашку без TDS и EY.</p>
          <button type="button" className="btn secondary" disabled={shot.busy} onClick={excludeDoubtfulTds}>Исключить TDS из расчёта и записи</button>
        </>}
        {key==='seconds'&&<ShotStopwatch timer={stopwatch} disabled={shot.busy}/>}
      </div>)}
      <div className="espresso-field">
        <label htmlFor={id+'-goal'}>Цель</label>
        <select id={id+'-goal'} name="goal" className="select" value={dryPlan?'dry':values.goal} onChange={event=>{setPlan(null);change('goal',event.target.value as EspressoGoal)}}>
          {dryPlan&&<option disabled value="dry">Меньше сухости</option>}
          {goals.map(([value,label])=><option key={value} value={value}>{label}</option>)}
        </select>
      </div>
      {values.goal==='sharp'&&<>
        <div className="espresso-field">
          <label htmlFor={id+'-sharp-timing'}>Когда заметна резкость? (необязательно)</label>
          <select id={id+'-sharp-timing'} className="select" value={values.sharpTiming??''} onChange={event=>change('sharpTiming',event.target.value as SharpTiming)}>
            <option value="">Не уточнял</option>
            <option value="hot-only">Только в горячей чашке</option>
            <option value="cooled-only">Только после остывания</option>
            <option value="both">И в горячей, и в остывшей</option>
          </select>
        </div>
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
      <button className="btn" type="submit" disabled={shot.fields.invalid||stopwatch.running||!!plan&&!confirmed}>Разобрать чашку</button>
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
        <p>{displayedMessage}</p>
        {tdsNotice&&!tdsNotice.replacesAdvice&&<p className="small">{tdsNotice.text}</p>}
        {keepCue&&<section className="espresso-keep-repeat" aria-label="Следующее сравнение">
          <h3>Следующее сравнение</h3>
          <p>{keepCue.plan}</p>
          {keepCue.missingMassHint&&<p className="small">{keepCue.missingMassHint}</p>}
          <p>{keepCue.criterion}</p>
          <p className="small">{keepCue.unconfirmed}
            {keepCue.missingContext.length>0&&` Не указано: ${keepCue.missingContext.join(', ')}.`}
            {` Сверь при повторе: ${keepCue.toCheck.join(', ')}.`}
          </p>
        </section>}
        {ordinaryTrial&&<>
          <p>Выход <strong>{formatReported(result.baselineG)} г</strong> → <strong>{formatTrialTarget(result.targetG)} г</strong></p>
          <p>Доза {formatReported(result.doseG)} г, помол и остальные условия без изменений. Время — результат пробы, а не второй целевой параметр.</p>
          <p className="small">Сравни неприятную резкость и приятные свойства обеих чашек при похожей температуре. Если резкость не уменьшилась или приятный вкус пропал, гипотеза не подтверждена.</p>
        </>}
        {(ordinaryTrial||result.kind==='control')&&relevantEvidence&&<details><summary>Почему так?</summary>
          <p className="small">{relevantEvidence.claim.finding} {relevantEvidence.claim.scope} {relevantEvidence.claim.limits} {result.kind==='trial'&&'Выход в этой пробе — небольшой эксперимент BrewMate, а не рекомендованное авторами число.'}</p>
          {Object.values(relevantEvidence.sources).map(source=><p key={source.url}><a href={source.url} target="_blank" rel="noopener noreferrer">{source.authors} · {source.title}</a></p>)}
        </details>}
      </>}
    </div>
    {historical&&<section className="card espresso-result" aria-label="Предыдущая сопоставимая проба эспрессо">
      <h2>Личный опыт</h2>
      <p>В журнале есть предыдущая проба для этой цели.</p>
      {memory.snapshot?.answer==='pending'?<>
        <p>Это новая чашка, подготовка та же и температура дегустации сопоставима с предыдущей пробой?</p>
        <button type="button" className="btn" onClick={()=>memory.answer('confirmed')}>Да, сопоставимы</button>
        <button type="button" className="btn secondary" onClick={()=>memory.answer('skip')}>Не знаю</button>
        <button type="button" className="btn secondary" onClick={()=>memory.answer('skip')}>Пропустить</button>
      </>:memory.snapshot?.answer==='confirmed'?<>
        <p ref={memoryResult} tabIndex={-1}>В прошлой пробе резкость уменьшилась, приятные свойства сохранились.</p>
        <p className="small">Фактические выходы прошлой пары: {exactOutput(historical.sourceG)} и {exactOutput(historical.targetG)} г.</p>
        <p>{historical.action==='hold'
          ?<>Можно оставить выход {exactOutput(historical.targetG)} г и заново оценить вкус.</>
          :<>Для следующей чашки попробуй только уже испытанный выход {exactOutput(historical.targetG)} г, если готов изменить крепость.</>}</p>
        <p className="small">Текущий вкус может отличаться. Это твоя прежняя оценка, а не гарантия; остальное не меняй. Сравни резкость и приятные свойства.</p>
      </>:<p ref={memoryResult} tabIndex={-1}>Сопоставимость не подтверждена: пока не меняй выход, повтори контроль.</p>}
    </section>}
    {result&&result.ratio!==null&&shot.canSave&&<section className="card espresso-result" aria-label="Сохранение исходной чашки">
      {!shot.saved?<button type="button" className="btn secondary" disabled={shot.busy} onClick={()=>void saveSource()}>{shot.busy?'Сохраняю…':'Сохранить исходную чашку'}</button>:
        <><p role="status">Исходная чашка сохранена.</p><button type="button" className="btn secondary" onClick={onOpenJournal}>Открыть журнал</button></>}
      {shot.error&&<p role="status">{shot.error}</p>}
    </section>}
    {ordinaryTrial&&<EspressoTrialComparisonForm baseline={result} sourceContext={shot.fields.context} sourceShot={shot.saved} onOpenJournal={onOpenJournal}/>}
  </div>
}
