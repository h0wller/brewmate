import {useContext,useEffect,useState} from 'react'
import {RepeatNavigation} from './repeatPlan'
import {sameBaseline,verifyGrindRepeat} from './grindRepeat'
import {verifySelection} from './useShotFields'
import {ESPRESSO_SHOTS_KEY} from './shotJournalStorage'
import type {EspressoShotV1} from './shotJournal'
import type {GrindObservation} from './grindObservation'
import {pairGoals,preserveLabels} from './goalPair'

export function GrindRepeat({entry,source,child}:{entry:GrindObservation;source:EspressoShotV1;child:EspressoShotV1}){
  const navigation=useContext(RepeatNavigation)
  const [open,setOpen]=useState(false)
  const [same,setSame]=useState(false)
  const [baseline,setBaseline]=useState('')
  const [stale,setStale]=useState(false)
  const c=child.context!
  useEffect(()=>{
    function invalidate(){setOpen(false);setSame(false);setBaseline('')}
    window.addEventListener('storage',invalidate)
    return ()=>window.removeEventListener('storage',invalidate)
  },[])
  function verify(){
    verifySelection(c)
    verifyGrindRepeat(localStorage.getItem(ESPRESSO_SHOTS_KEY),entry,baseline,Date.now())
  }
  if(!navigation)return null
  if(stale)return <p>Проверь профили и журнал заново. Начни с контрольной чашки без переноса настроек.</p>
  if(!open)return <button className="btn secondary" type="button" onClick={()=>{
    try{verifySelection(c);setOpen(true)}catch{setStale(true)}
  }}>Проверить повтор помола</button>
  return <fieldset className="espresso-choices">
    <legend>Повторить личную пробу</legend>
    <p>{c.lot?.name} · {c.lot?.roastDate} · {c.water?.name} · {c.grind?.grinder.label} · {c.machine} · {c.basket} · {c.temperatureC} °C · {c.pressureBar} бар</p>
    <label>Исходная настройка<input className="input" maxLength={200} value={baseline} onChange={e=>setBaseline(e.target.value)}/></label>
    <label className="espresso-check"><input type="checkbox" checked={same} onChange={e=>setSame(e.target.checked)}/>
      Те же условия и подготовка, доза {source.doseG} г, выход {source.beverageG} г. Цель та же: {pairGoals.find(([v])=>v===entry.goal)?.[1]} · {preserveLabels[entry.preserve]}
    </label>
    <p>Если условия отличаются, начни с контрольной чашки. Иначе сравни вкус при похожей температуре. Эффект не гарантирован.</p>
    <button className="btn" type="button" disabled={!same||!sameBaseline(source,baseline)} onClick={()=>{
      try{
        verify()
        navigation.open({dose:String(child.doseG),output:String(child.beverageG),context:c,goal:entry.goal,preserve:entry.preserve,verify})
      }catch{setStale(true)}
    }}>Взять испытанный помол в план</button>
    <button type="button" className="btn secondary" onClick={()=>{setOpen(false);setSame(false);setBaseline('')}}>Отмена</button>
  </fieldset>
}
