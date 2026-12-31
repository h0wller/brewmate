import {useState} from 'react'
import type {EspressoShotV1} from './shotJournal'
import {sweetnessCheck,sweetnessPair} from './sweetness'

export function SweetnessComparison({current,shots,label}:{current:EspressoShotV1;shots:EspressoShotV1[];label:(shot:EspressoShotV1,index:number)=>string}){
  const [selected,setSelected]=useState<string|null>(null)
  if(selected===null)return <button type="button" className="btn secondary" onClick={()=>setSelected('')}>Сравнить сладость</button>
  // Match the visible row numbers, including skipped linked trials. Identity
  // and the transient answer key still use the actual records.
  const earlier=shots.flatMap((s,i)=>!s.trialOf&&s.recordedAt<current.recordedAt?[{shot:s,index:i}]:[])
  const source=earlier.find(item=>item.shot.id===selected)?.shot
  const status=source&&sweetnessPair(source,current)
  return <fieldset className="espresso-choices">
    <legend>Сравнение вкуса без записи</legend>
    {earlier.length===0?<p>Для сравнения сохрани повтор с той же дозой и выходом и открой его в журнале.</p>:
      <label>Исходный шот<select className="select" value={source?.id??''} onChange={e=>setSelected(e.target.value)}>
        <option value="">Выбери чашку</option>
        {earlier.map(({shot:s,index})=><option key={s.id} value={s.id}>{label(s,index)}</option>)}
      </select></label>}
    {status==='missing'&&<p role="status">Для проверки нужны полные условия обоих шотов, включая лот, воду и личную кофемолку с настройкой.</p>}
    {status==='different'&&<p role="status">Условия различаются. Для контроля повтори исходную дозу и выход при тех же условиях.</p>}
    {status==='ready'&&<TasteCheck key={JSON.stringify([source,current])}/>}
    <button type="button" className="btn secondary" onClick={()=>setSelected(null)}>Пропустить</button>
  </fieldset>
}

function TasteCheck(){
  const [goal,setGoal]=useState(false)
  const [same,setSame]=useState(false)
  return <>
    <label className="espresso-check"><input type="checkbox" checked={goal} onChange={e=>setGoal(e.target.checked)}/>Хочу больше сладости и сохранить меньшую горечь исходной чашки</label>
    <label className="espresso-check"><input type="checkbox" checked={same} onChange={e=>setSame(e.target.checked)}/>Одинаковая подготовка, сравнивал при похожей температуре</label>
    {goal&&same&&<Ratings/>}
  </>
}

function Ratings(){
  const [sweet,setSweet]=useState('')
  const [bitter,setBitter]=useState('')
  const options=<><option value="">Выбери</option><option value="more">Больше</option>
    <option value="same">Так же</option><option value="less">Меньше</option><option value="unknown">Не знаю</option></>
  return <>
    <p>Что изменилось в этой чашке по сравнению с исходной?</p>
    <label>Сладость<select className="select" value={sweet} onChange={e=>setSweet(e.target.value)}>{options}</select></label>
    <label>Горечь<select className="select" value={bitter} onChange={e=>setBitter(e.target.value)}>{options}</select></label>
    <p role="status">{sweetnessCheck(sweet,bitter)}</p>
  </>
}
