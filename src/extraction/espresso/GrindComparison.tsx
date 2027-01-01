import {useState} from 'react'
import {stableJson} from '../../sync/merge'
import type {EspressoShotV1} from './shotJournal'
import {grindComparisonCheck,grindPairFacts,recordedGrindPairState,
  type GrindComparisonInput} from './grindPair'
import {pairGoals,preserveChoices,preserveLabels,type GoalVerdict,type PairGoal,type PreserveChoice,type PreservedResult} from './goalPair'

export function GrindComparison({current,shots,label}:{current:EspressoShotV1;shots:EspressoShotV1[];label:(shot:EspressoShotV1,index:number)=>string}){
  const [open,setOpen]=useState(false)
  return open?<GrindPanel current={current} shots={shots} label={label} skip={()=>setOpen(false)}/>:
    <button type="button" className="btn secondary" onClick={()=>setOpen(true)}>Сравнить две чашки по помолу</button>
}

function GrindPanel({current,shots,label,skip}:{current:EspressoShotV1;shots:EspressoShotV1[];label:(shot:EspressoShotV1,index:number)=>string;skip:()=>void}){
  const [selected,setSelected]=useState('')
  const earlier=shots.flatMap((s,i)=>s.id!==current.id&&s.recordedAt<current.recordedAt?[{shot:s,index:i}]:[])
  const source=earlier.find(item=>item.shot.id===selected)?.shot??null
  return <fieldset className="espresso-choices">
    <legend>Сравнение двух чашек по помолу</legend>
    <p className="small">Временное описание пары по помолу без записи: не меняет рецепт, не сохраняется и не даёт числового плана.</p>
    <label>Исходная чашка<select className="select" value={selected} onChange={e=>setSelected(e.target.value)}>
      <option value="">Выбери чашку</option>
      {earlier.map(({shot,index})=><option key={shot.id} value={shot.id}>{label(shot,index)}</option>)}
    </select></label>
    {source&&<p className="small">{grindPairFacts(source,current)}</p>}
    <GrindAnswers key={stableJson([source,current])} source={source} current={current}/>
    <button type="button" className="btn secondary" onClick={skip}>Пропустить</button>
  </fieldset>
}

// Tasting answers belong to the exact two immutable records, not just their IDs.
function GrindAnswers({source,current}:{source:EspressoShotV1|null;current:EspressoShotV1}){
  const [goal,setGoal]=useState<PairGoal|''>('')
  const [preserve,setPreserve]=useState<PreserveChoice|''>('')
  const [preserved,setPreserved]=useState<PreservedResult>('')
  const [verdict,setVerdict]=useState<GoalVerdict>('')
  const [confirmed,setConfirmed]=useState(false)
  const pair=recordedGrindPairState(source,current)
  const input:GrindComparisonInput={pair,goal,preserve,preserved,verdict,confirmed}
  function changeGoal(value:PairGoal|''){
    setGoal(value);setVerdict('');setConfirmed(false);setPreserved('')
    if(!value||!preserve||!preserveChoices(value).includes(preserve))setPreserve('')
  }
  return <>
    <label>Цель сравнения<select className="select" value={goal} onChange={e=>changeGoal(e.target.value as PairGoal|'')}>
      <option value="">Выбери цель</option>
      {pairGoals.map(([value,text])=><option key={value} value={value}>{text}</option>)}
    </select></label>
    <label>Что сохранить<select className="select" disabled={!goal} value={preserve} onChange={e=>{setPreserve(e.target.value as PreserveChoice|'');setPreserved('')}}>
      <option value="">Выбери, что сохранить</option>
      {goal&&preserveChoices(goal).map(value=><option key={value} value={value}>{preserveLabels[value]}</option>)}
    </select></label>
    {preserve&&preserve!=='none'&&<label>Сохранение свойства<select className="select" value={preserved} onChange={e=>setPreserved(e.target.value as PreservedResult)}>
      <option value="">Выбери оценку</option>
      <option value="preserved">{preserve==='strength'?'Сохранилась':'Сохранилось'}</option>
      <option value="lost">{preserve==='strength'?'Изменилась':'Ухудшилось'}</option>
      <option value="unknown">Не знаю</option>
    </select></label>}
    <label>Результат по цели<select className="select" value={verdict} onChange={e=>setVerdict(e.target.value as GoalVerdict)}>
      <option value="">Выбери оценку</option>
      <option value="better">Лучше</option>
      <option value="same">Так же</option>
      <option value="worse">Хуже</option>
      <option value="unknown">Не знаю</option>
    </select></label>
    <label className="espresso-check"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>Подтверждаю одинаковую подготовку: изменился только помол, чашки сравнивались при похожей температуре</label>
    <p role="status">{grindComparisonCheck(input)}</p>
    <p className="small">Настройка помола хранится как текст владельца. Этот результат не сохраняется и не переносится в рецепт.</p>
  </>
}
