import {GrindRepeat} from './GrindRepeatPanel'
import {grindRepeats} from './grindRepeat'
import {BagEntry} from '../../BagEntry'
import {formatReported as format,formatTrialTarget} from './format'
import {ShotRepeat} from './ShotRepeat'
import {grinderLabel} from '../../grinders/grind'
import {useId,useState} from 'react'
import {downloadText} from '../../download'
import {ESPRESSO_SHOTS_KEY} from './shotJournalStorage'
import {pairWitness,trialCheck,type ShotOutcome} from './shotOutcome'
import {SweetnessComparison} from './SweetnessComparison'
import {CoolingComparison} from './CoolingComparison'
import {GoalComparison} from './GoalComparison'
import {GrindComparison} from './GrindComparison'
import {goalObservationKey,type GoalObservation} from './goalObservation'
import {grindObservationKey,type GrindObservation} from './grindObservation'
import {goalRepeatIndex} from './goalRepeat'
import {pairGoals,preserveLabels} from './goalPair'
import {JournalTrial} from './JournalTrial'
import {shotStats,type EspressoShotV1} from './shotJournal'
import type {EspressoJournalState} from './useEspressoJournal'
import './espresso.css'

const derived=(n:number,digits=1)=>n>0&&n<10**-digits?'<' + (10**-digits).toFixed(digits).replace('.',','):n.toFixed(digits).replace('.',',')
const timestamp=(n:number)=>new Date(n).toLocaleString('ru-RU')
const shotLabel=(shot:EspressoShotV1,index:number)=>
  `№${index+1} · ${format(shot.doseG)} → ${format(shot.beverageG)} г · ${timestamp(shot.recordedAt)}`
export function EspressoJournal({state}:{state:EspressoJournalState}){
  const id=useId(),[error,setError]=useState<string|null>(null)
  if(!state.unreadable&&!state.shots.length)return null
  const ordered=state.shots.slice().sort((a,b)=>b.recordedAt-a.recordedAt)
  const grindIndex=grindRepeats(state,state.checkedAt)
  const goalRepeats=goalRepeatIndex(state,state.checkedAt)
  return <section className="espresso-journal" aria-labelledby={id+'-heading'}>
    <h2 id={id+'-heading'}>Эспрессо</h2>
    <p className="small">Ручные измерения. Локальные записи включаются в полную резервную копию. Результат сравнения сохраняется отдельно по подтверждению.</p>
    {state.unreadable?<div className="card espresso-result">
      <p role="status">Журнал эспрессо не удалось прочитать. Не перезаписываем данные.</p>
      <button type="button" className="btn secondary" onClick={()=>{try{
        const raw=localStorage.getItem(ESPRESSO_SHOTS_KEY)
        if(raw===null)throw Error('Исходные данные недоступны.')
        downloadText('brewmate-espresso-recovery.json',raw);setError(null)
      }catch{setError('Не удалось скачать исходные данные.')}}}>Скачать исходные данные</button>
      {error&&<p role="status">{error}</p>}
    </div>:ordered.map((shot,index)=>{
      const verdict=state.outcomes.find(o=>o.childId===shot.id)
      const c=shot.context
      const stats=shotStats(shot),source=shot.trialOf&&state.shots.find(s=>s.id===shot.trialOf?.shotId)
      const pair=source&&pairWitness(source,shot)
      return <details key={shot.id} className="card espresso-result">
        <summary>{shotLabel(shot,index)}</summary>
        <dl className="espresso-facts">
          <dt>Доза кофе</dt><dd>{format(shot.doseG)} г</dd>
          <dt>Выход напитка</dt><dd>{format(shot.beverageG)} г</dd>
          <dt>Пропорция по выходу</dt><dd>1 : {derived(stats.ratio,2)}</dd>
          <dt>Время</dt><dd>{shot.seconds===null?'Не указано':format(shot.seconds)+' с'}</dd>
          <dt>TDS</dt><dd>{shot.tdsPercent===null?'Не указано':format(shot.tdsPercent,2)+' %'}</dd>
          <dt>Расчётный EY</dt><dd>{stats.ey===null?'Нет данных':derived(stats.ey)+' %'}</dd>
        </dl>
        {c&&<div className="small">
          <div>Лот · {c.lot?.name??'не указан'} {c.lot?.roastDate}</div>
          <div>Вода · {c.water?.name??'не указана'}</div>
          <div>Помол · {grinderLabel(c.grind)??'не указан'} {c.grind?.setting}</div>
          <div>Машина · {c.machine??'—'} · Корзина · {c.basket??'—'}</div>
          <div>Температура · {c.temperatureC?c.temperatureC+' °C':'—'} · Давление · {c.pressureBar?c.pressureBar+' бар':'—'}</div>
        </div>}
        {c?.lot&&<ShotBag key={JSON.stringify(shot)} shot={shot} beanName={c.lot.name}/>}
        {!shot.trialOf&&<SweetnessComparison current={shot} shots={ordered} label={shotLabel}/>}
        <SavedGoalObservations entries={state.goalObservations.filter(o=>o.childId===shot.id)} shots={ordered} repeats={goalRepeats}/>
        <SavedGrindObservations repeats={grindIndex} entries={state.grindObservations.filter(o=>o.childId===shot.id)} shots={ordered}/>
        <GoalComparison current={shot} shots={ordered} label={shotLabel} refresh={state.refresh}/>
        <GrindComparison refresh={state.refresh} current={shot} shots={ordered} label={shotLabel}/>
        <CoolingComparison/>
        {verdict&&<p>Цель — меньше резкости. Резкость {{less:'уменьшилась',same:'не изменилась',more:'усилилась'}[verdict.sharpness]}, приятные свойства {verdict.pleasant==='preserved'?'сохранились':'стали хуже'}.</p>}
        {source&&<p className="small">Проба исходной чашки {format(source.doseG)} → {format(source.beverageG)} г от {timestamp(source.recordedAt)}. Предложенный выход {formatTrialTarget(shot.trialOf!.expectedOutputG)} г. Связь не подтверждает одинаковые условия.</p>}
        {verdict&&source&&pair&&<TrialCheck key={JSON.stringify(verdict)} verdict={verdict} from={source.beverageG} to={shot.beverageG}/>}
        {pair&&verdict?.sharpness==='less'&&verdict.pleasant==='preserved'&&<ShotRepeat key={pair} shot={shot} pair={pair}/>}
        {source&&!pair&&<p className="small">Для сравнения нужны точная настройка помола, полные одинаковые условия и выход в пределах пробы.</p>}
        {!verdict&&pair&&source&&<JournalTrial key={pair} pair={pair} childId={shot.id} refresh={state.refresh}/>}
        <p className="small">Введено пользователем · время записи, не время заваривания.</p>
      </details>
    })}
  </section>
}

function TrialCheck({verdict,from,to}:{verdict:ShotOutcome;from:number;to:number}){
  const [open,setOpen]=useState(false)
  const id=useId()
  return <>
    <button type="button" className="btn secondary" aria-expanded={open} aria-controls={id}
      onClick={()=>setOpen(!open)}>Как проверить результат?</button>
    <p id={id} role="status" hidden={!open}>{open&&<>Enso · Фактический выход {format(from)} → {format(to)} г. {trialCheck(verdict)}</>}</p>
  </>
}

function ShotBag({shot,beanName}:{shot:EspressoShotV1;beanName:string}){
  const [open,setOpen]=useState(false)
  return <>
    <button type="button" className="btn secondary" aria-expanded={open} onClick={()=>setOpen(!open)}>Пачка кофе</button>
    {open&&<BagEntry shot={shot} beanName={beanName}/>}
  </>
}

function SavedGrindObservations({entries,shots,repeats}:{repeats:Set<string>;entries:GrindObservation[];shots:EspressoShotV1[]}){
  if(!entries.length)return null
  return <section aria-label="Сохранённые наблюдения по помолу" className="small">
    <h3>Сохранённые наблюдения по помолу</h3>
    <ul>{entries.map(entry=>{
      const source=shots.find(shot=>shot.id===entry.sourceId)!
      const child=shots.find(shot=>shot.id===entry.childId)!
      const goal=pairGoals.find(([value])=>value===entry.goal)![1]
      const verdict={better:'Лучше',same:'Так же',worse:'Хуже',unknown:'Не знаю'}[entry.verdict]
      const preserved=entry.preserved===null?null:entry.preserved==='unknown'?'Не знаю':entry.preserve==='strength'
        ?entry.preserved==='preserved'?'Сохранилась':'Изменилась'
        :entry.preserved==='preserved'?'Сохранилось':'Ухудшилось'
      return <li key={grindObservationKey(entry)}>Исходная: {format(source.doseG)} → {format(source.beverageG)} г от {timestamp(source.recordedAt)}. Изменён только помол: {source.context?.grind?.setting} → {child.context?.grind?.setting}. {goal}: {verdict}.{preserved&&<> {preserveLabels[entry.preserve]}: {preserved}.</>}
        {repeats.has(grindObservationKey(entry))
          ?<GrindRepeat key={entry.pair} entry={entry} source={source} child={child}/>
          :<p>Нет однозначного улучшения. Повтори контрольную чашку без изменения помола и сравни вкус.</p>}
      </li>
    })}</ul>
    <p>Это наблюдение по ручной паре, не доказательство причины и не новый рецепт.</p>
  </section>
}

function SavedGoalObservations({entries,shots,repeats}:{entries:GoalObservation[];shots:EspressoShotV1[];repeats:ReturnType<typeof goalRepeatIndex>}){
  if(!entries.length)return null
  return <section aria-label="Сохранённые оценки пары" className="small">
    <h3>Сохранённые оценки пары</h3>
    <ul>{entries.map(entry=>{
      const source=shots.find(shot=>shot.id===entry.sourceId)!
      const goal=pairGoals.find(([value])=>value===entry.goal)![1]
      const verdict={better:'Лучше',same:'Так же',worse:'Хуже',unknown:'Не знаю'}[entry.verdict]
      const preserved=entry.preserved===null?null:entry.preserved==='unknown'?'Не знаю':entry.preserve==='strength'
        ?entry.preserved==='preserved'?'Сохранилась':'Изменилась'
        :entry.preserved==='preserved'?'Сохранилось':'Ухудшилось'
      const repeat=repeats.get(goalObservationKey(entry))
      return <li key={goalObservationKey(entry)}>Исходная: {format(source.doseG)} → {format(source.beverageG)} г от {timestamp(source.recordedAt)}. {goal}: {verdict}.{preserved&&<> {preserveLabels[entry.preserve]}: {preserved}.</>}
        {repeat?.kind==='blocked'&&<p>Enso · {repeat.message}</p>}
      </li>
    })}</ul>
    {entries.map(entry=>{
      const repeat=repeats.get(goalObservationKey(entry))
      return repeat?.kind==='ready'?<div key={goalObservationKey(entry)}>
        <p>Enso · Можно проверить эту удачную чашку повтором в тех же условиях.</p>
        <ShotRepeat shot={repeat.shot} pair={entry.pair} observation={entry}/>
      </div>:null
    })}
    <p>Это оценка пользователя, не доказательство причины и не новый рецепт.</p>
  </section>
}
