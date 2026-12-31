import {useEffect,useState} from 'react'
import {GRINDER_KEY} from '../../grinders/profile'
import {WATER_KEY} from '../../water/profiles'
import {ESPRESSO_SHOTS_KEY} from './shotJournalStorage'
import type {EspressoShotV1} from './shotJournal'
import {repeatStart} from './shotReuse'
import {useShotFields,verifySelection} from './useShotFields'

type Props={shot:EspressoShotV1;pair:string}
export function ShotRepeat(props:Props){
  const [open,setOpen]=useState(false)
  return open?<Setup {...props} cancel={()=>setOpen(false)}/>:
    <button type="button" className="btn secondary" onClick={()=>setOpen(true)}>Начать с этого шота</button>
}

function Setup({shot,pair,cancel}:Props&{cancel:()=>void}){
  const {profiles}=useShotFields()
  const [lot,setLot]=useState('')
  const [water,setWater]=useState('')
  const [setting,setSetting]=useState('')
  const [goal,setGoal]=useState(false)
  const [same,setSame]=useState(false)
  const [stale,setStale]=useState(false)
  const [plan,setPlan]=useState<{dose:string;output:string}|null>(null)
  const c=shot.context!
  const current={...c,lot:profiles?.lots.find(l=>l.id===lot),water:profiles?.waters.find(w=>w.id===water),
    grind:profiles?.grind?{...profiles.grind,setting:setting.trim()}:undefined}
  useEffect(()=>{
    function changed(e:StorageEvent){
      if(!e.key||[ESPRESSO_SHOTS_KEY,GRINDER_KEY,WATER_KEY,'brewmate.beans.v1'].includes(e.key)){
        setPlan(null)
        setStale(true)
      }
    }
    window.addEventListener('storage',changed)
    return ()=>window.removeEventListener('storage',changed)
  },[])
  const matches=lot===c.lot?.id&&water===c.water?.id&&setting.trim()===c.grind?.setting
  function apply(){
    if(!matches||!goal||!same||stale)return
    try{
      verifySelection(current)
      const start=repeatStart(localStorage.getItem(ESPRESSO_SHOTS_KEY),shot,pair,current,Date.now())
      if(start){
        setPlan({dose:String(start.doseG).replace('.',','),output:String(start.outputG).replace('.',',')})
        return
      }
    }catch{/* unavailable history or profile */}
    setStale(true)
  }
  return <fieldset className="espresso-choices">
    <legend>Следующий эспрессо</legend>
    {stale?<p role="alert">Не удалось подтвердить эту пробу и текущие профили. Проверь журнал и условия заново.</p>:plan?
      <div className="espresso-save">
        <p>Черновик по фактической пробе. Изменения не сохраняются. После пролива внеси реальные замеры отдельно.</p>
        <label className="espresso-field">Плановая доза, г<input className="input" inputMode="decimal" value={plan.dose} onChange={e=>setPlan({...plan,dose:e.target.value})}/></label>
        <label className="espresso-field">Плановый выход, г<input className="input" inputMode="decimal" value={plan.output} onChange={e=>setPlan({...plan,output:e.target.value})}/></label>
        <p>При похожей температуре сравни: меньше ли резкости? Сохранился ли приятный вкус?</p>
      </div>:
      <div className="espresso-save">
        <label className="espresso-field">Лот для повтора<select className="select" value={lot} onChange={e=>setLot(e.target.value)}>
          <option value="">Выбери лот</option>
          {profiles?.lots.map(l=><option key={l.id} value={l.id}>{l.name} {l.roastDate}</option>)}
        </select></label>
        <label className="espresso-field">Вода для повтора<select className="select" value={water} onChange={e=>setWater(e.target.value)}>
          <option value="">Выбери воду</option>
          {profiles?.waters.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
        </select></label>
        <label className="espresso-field">Точная настройка помола<input className="input" maxLength={200} value={setting} onChange={e=>setSetting(e.target.value)}/></label>
        <label className="espresso-check"><input type="checkbox" checked={goal} onChange={e=>setGoal(e.target.checked)}/>Та же цель: меньше резкости, сохранить приятный вкус</label>
        <label className="espresso-check"><input type="checkbox" checked={same} onChange={e=>setSame(e.target.checked)}/>Те же машина, корзина, кофемолка, температура, давление и подготовка</label>
        {!matches&&<p>Проверь лот, воду и настройку. Если условия другие или неизвестны, начни с контрольной чашки без переноса параметров.</p>}
        <button type="button" className="btn" disabled={!matches||!goal||!same} onClick={apply}>Взять за основу</button>
      </div>}
    <button type="button" className="btn secondary" onClick={cancel}>Отменить повтор</button>
  </fieldset>
}
