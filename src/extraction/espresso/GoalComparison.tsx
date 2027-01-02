import {useState} from 'react'
import {formatReported} from './format'
import {goalObservationDraft} from './goalObservation'
import {saveGoalObservation} from './shotJournalStorage'
import {stableJson} from '../../sync/merge'
import type {EspressoShotV1} from './shotJournal'
import {goalComparisonCheck,pairGoals,preserveChoices,preserveLabels,recordedPairState,
  type GoalVerdict,type PairGoal,type PreserveChoice,type PreservedResult} from './goalPair'

export function GoalComparison({current,shots,label,refresh}:{current:EspressoShotV1;shots:EspressoShotV1[];label:(shot:EspressoShotV1,index:number)=>string;refresh:()=>void}){
  const [open,setOpen]=useState(false)
  return open?<GoalPanel current={current} shots={shots} label={label} skip={()=>setOpen(false)} saved={()=>{refresh();setOpen(false)}}/>:
    <button type="button" className="btn secondary" onClick={()=>setOpen(true)}>Сравнить две чашки по цели</button>
}

function GoalPanel({current,shots,label,skip,saved}:{current:EspressoShotV1;shots:EspressoShotV1[];label:(shot:EspressoShotV1,index:number)=>string;skip:()=>void;saved:()=>void}){
  const [selected,setSelected]=useState('')
  const [busy,setBusy]=useState(false)
  const earlier=shots.flatMap((s,i)=>s.id!==current.id&&s.recordedAt<current.recordedAt?[{shot:s,index:i}]:[])
  const source=earlier.find(item=>item.shot.id===selected)?.shot??null
  return <fieldset className="espresso-choices" disabled={busy}>
    <legend>Сравнение двух чашек по цели</legend>
    <p className="small">Оценка одной ручной пары по выбранной цели. Не меняет рецепт и не даёт числовых поправок. Оценка сохранится только по кнопке.</p>
    <label>Исходная чашка<select className="select" value={selected} onChange={e=>setSelected(e.target.value)}>
      <option value="">Выбери чашку</option>
      {earlier.map(({shot,index})=><option key={shot.id} value={shot.id}>{label(shot,index)}</option>)}
    </select></label>
    {source&&<p className="small">Фактический выход: {formatReported(source.beverageG)} → {formatReported(current.beverageG)} г.</p>}
    <GoalAnswers key={stableJson([source,current])} source={source} current={current} busy={busy} setBusy={setBusy} saved={saved}/>
    <button type="button" className="btn secondary" onClick={skip}>Пропустить</button>
  </fieldset>
}

// Tasting answers belong to the exact two immutable records, not just their IDs.
function GoalAnswers({source,current,busy,setBusy,saved}:{source:EspressoShotV1|null;current:EspressoShotV1;busy:boolean;setBusy:(value:boolean)=>void;saved:()=>void}){
  const [goal,setGoal]=useState<PairGoal|''>('')
  const [preserve,setPreserve]=useState<PreserveChoice|''>('')
  const [preserved,setPreserved]=useState<PreservedResult>('')
  const [verdict,setVerdict]=useState<GoalVerdict>('')
  const [confirmed,setConfirmed]=useState(false)
  const pair=recordedPairState(source,current)
  const [error,setError]=useState('')
  const entry=goalObservationDraft(source,current,{goal,preserve,preserved,verdict,confirmed})
  async function save(){
    if(!entry||busy)return
    setError('');setBusy(true)
    try{await saveGoalObservation(entry);saved()}
    catch(e){setError(e instanceof Error?e.message:'Не удалось сохранить оценку.')}
    finally{setBusy(false)}
  }
  function changeGoal(value:PairGoal|''){
    setError('');setGoal(value);setVerdict('');setConfirmed(false);setPreserved('')
    if(!value||!preserve||!preserveChoices(value).includes(preserve))setPreserve('')
  }
  return <>
    <label>Цель сравнения<select className="select" value={goal} onChange={e=>changeGoal(e.target.value as PairGoal|'')}>
      <option value="">Выбери цель</option>
      {pairGoals.map(([value,text])=><option key={value} value={value}>{text}</option>)}
    </select></label>
    <label>Что сохранить<select className="select" disabled={!goal} value={preserve} onChange={e=>{setError('');setPreserve(e.target.value as PreserveChoice|'');setPreserved('')}}>
      <option value="">Выбери, что сохранить</option>
      {goal&&preserveChoices(goal).map(value=><option key={value} value={value}>{preserveLabels[value]}</option>)}
    </select></label>
    {preserve&&preserve!=='none'&&<label>Сохранение свойства<select className="select" value={preserved} onChange={e=>{setError('');setPreserved(e.target.value as PreservedResult)}}>
      <option value="">Выбери оценку</option>
      <option value="preserved">{preserve==='strength'?'Сохранилась':'Сохранилось'}</option>
      <option value="lost">{preserve==='strength'?'Изменилась':'Ухудшилось'}</option>
      <option value="unknown">Не знаю</option>
    </select></label>}
    <label>Результат по цели<select className="select" value={verdict} onChange={e=>{setError('');setVerdict(e.target.value as GoalVerdict)}}>
      <option value="">Выбери оценку</option>
      <option value="better">Лучше</option>
      <option value="same">Так же</option>
      <option value="worse">Хуже</option>
      <option value="unknown">Не знаю</option>
    </select></label>
    <label className="espresso-check"><input type="checkbox" checked={confirmed} onChange={e=>{setError('');setConfirmed(e.target.checked)}}/>Условия сопоставимы: одинаковая подготовка, изменён только выход, чашки сравнивались при похожей температуре</label>
    <p role="status">{goalComparisonCheck({pair,goal,preserve,preserved,verdict,confirmed})}</p>
    <button type="button" className="btn" disabled={!entry||busy} onClick={()=>void save()}>Сохранить оценку пары</button>
    {error&&<p role="alert">{error}</p>}
  </>
}
