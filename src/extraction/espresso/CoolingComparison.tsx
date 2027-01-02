import {useState} from 'react'
import {coolingCheck,coolingGoals,type CoolingAnswer,type CoolingGoal} from './cooling'

export function CoolingComparison(){
  const [open,setOpen]=useState(false)
  return open?<CoolingPanel skip={()=>setOpen(false)}/>:
    <button type="button" className="btn secondary" onClick={()=>setOpen(true)}>Сравнить горячую и остывшую чашку</button>
}

function CoolingPanel({skip}:{skip:()=>void}){
  const [goal,setGoal]=useState<CoolingGoal|''>('')
  const [answer,setAnswer]=useState<CoolingAnswer>('')
  const [confirmed,setConfirmed]=useState(false)
  return <fieldset className="espresso-choices">
    <legend>Горячая и остывшая чашка без записи</legend>
    <p className="small">Это оценка одной и той же чашки при разной температуре. Она не меняет рецепт и не сохраняется.</p>
    <label>Цель сравнения<select className="select" value={goal}
      onChange={e=>{setGoal(e.target.value as CoolingGoal|'');setAnswer('')}}>
      <option value="">Выбери цель</option>
      {coolingGoals.map(([value,label])=><option key={value} value={value}>{label}</option>)}
    </select></label>
    <label>После остывания<select className="select" disabled={!goal} value={answer}
      onChange={e=>setAnswer(e.target.value as CoolingAnswer)}>
      <option value="">Выбери оценку</option>
      <option value="closer">Стало лучше по выбранной цели</option>
      <option value="same">Без заметной разницы</option>
      <option value="farther">Стало хуже по выбранной цели</option>
      <option value="unknown">Не знаю</option>
    </select></label>
    <label className="espresso-check"><input type="checkbox" checked={confirmed}
      onChange={e=>setConfirmed(e.target.checked)}/>Одна и та же чашка: пробовал её горячей и после остывания</label>
    <p role="status">{coolingCheck(goal||null,answer,confirmed)}</p>
    <button type="button" className="btn secondary" onClick={skip}>Пропустить</button>
  </fieldset>
}
