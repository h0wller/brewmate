import {useState} from 'react'
import {saveOutcome} from './shotJournalStorage'
import type {ShotOutcome} from './shotOutcome'

// The parent keys this draft by both immutable records. A replacement pair
// cannot inherit the answers, even when its child id is unchanged.
export function JournalTrial({pair,childId,refresh}:{pair:string;childId:string;refresh:()=>void}){
  const [open,setOpen]=useState(false)
  return open?<Assessment pair={pair} childId={childId} refresh={refresh} skip={()=>setOpen(false)}/>:
    <button type="button" className="btn secondary" onClick={()=>setOpen(true)}>Оценить сохранённую пробу</button>
}

function Assessment({pair,childId,refresh,skip}:{pair:string;childId:string;refresh:()=>void;skip:()=>void}){
  const [sharpness,setSharpness]=useState('')
  const [pleasant,setPleasant]=useState('')
  const [goal,setGoal]=useState(false)
  const [conditions,setConditions]=useState(false)
  const [output,setOutput]=useState(false)
  const [busy,setBusy]=useState(false)
  const [error,setError]=useState('')
  const entry:ShotOutcome|null=goal&&conditions&&output&&
    (sharpness==='less'||sharpness==='same'||sharpness==='more')&&(pleasant==='preserved'||pleasant==='lost')
    ?{version:1,childId,pair,goal:'sharp',sharpness,pleasant,preparationAndTastingConfirmed:true,onlyOutputChanged:true}:null
  async function save(){
    if(!entry||busy)return
    setBusy(true)
    try{await saveOutcome(entry);refresh()}
    catch(e){setError(e instanceof Error?e.message:'Не удалось записать результат.');setBusy(false)}
  }
  return <fieldset className="espresso-choices" disabled={busy}>
    <legend>Что изменилось по сравнению с исходной чашкой?</legend>
    <label>Резкость<select className="select" value={sharpness} onChange={e=>setSharpness(e.target.value)}>
      <option value="">Выбери</option><option value="less">Меньше</option><option value="same">Так же</option>
      <option value="more">Больше</option><option value="unknown">Не знаю</option>
    </select></label>
    <label>Приятные свойства<select className="select" value={pleasant} onChange={e=>setPleasant(e.target.value)}>
      <option value="">Выбери</option><option value="preserved">Сохранились</option>
      <option value="lost">Стали хуже</option><option value="unknown">Не знаю</option>
    </select></label>
    <label className="espresso-check"><input type="checkbox" checked={goal} onChange={e=>setGoal(e.target.checked)}/>Хотел уменьшить неприятную резкость и сохранить приятные свойства</label>
    <label className="espresso-check"><input type="checkbox" checked={conditions} onChange={e=>setConditions(e.target.checked)}/>Подготовка одинаковая, сравнивал при похожей температуре</label>
    <label className="espresso-check"><input type="checkbox" checked={output} onChange={e=>setOutput(e.target.checked)}/>Изменил только выход напитка</label>
    {(sharpness==='unknown'||pleasant==='unknown')&&<p role="status">Если не уверен, пропусти оценку. Обе чашки останутся в журнале.</p>}
    <div className="espresso-save">
      <button className="btn" type="button" disabled={!entry} onClick={()=>void save()}>Сохранить результат сравнения</button>
      <button className="btn secondary" type="button" onClick={skip}>Пропустить</button>
    </div>
    {error&&<p role="alert">{error}</p>}
  </fieldset>
}
