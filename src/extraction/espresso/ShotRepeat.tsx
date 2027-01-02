import {espressoMasses} from './review'
import {RepeatNavigation} from './repeatPlan'
import {useContext,useEffect,useState} from 'react'
import {GRINDER_KEY} from '../../grinders/profile'
import {WATER_KEY} from '../../water/profiles'
import {ESPRESSO_SHOTS_KEY} from './shotJournalStorage'
import type {EspressoShotV1} from './shotJournal'
import {formatReported} from './format'
import {grinderLabel,sameGrinderProfile} from '../../grinders/grind'
import {stableJson} from '../../sync/merge'
import {repeatPrefill,repeatStart} from './shotReuse'
import {goalRepeatStart} from './goalRepeat'
import type {GoalObservation} from './goalObservation'
import {pairGoals,preserveLabels} from './goalPair'
import type {ShotContext} from './shotContext'
import {useShotFields,verifySelection} from './useShotFields'

type Props={shot:EspressoShotV1;pair:string;observation?:GoalObservation}
export function ShotRepeat(props:Props){
  const [open,setOpen]=useState(false)
  return open?<Setup {...props} cancel={()=>setOpen(false)}/>:
    <button type="button" className="btn secondary" onClick={()=>setOpen(true)}>{props.observation?`Повторить по оценке: ${pairGoals.find(([goal])=>goal===props.observation?.goal)?.[1]}`:'Начать с этого шота'}</button>
}

function Setup({shot,pair,observation,cancel}:Props&{cancel:()=>void}){
  const navigation=useContext(RepeatNavigation)
  const {profiles}=useShotFields()
  const [prefill]=useState(()=>repeatPrefill(shot,profiles))
  const [lot,setLot]=useState(prefill.lot)
  const [water,setWater]=useState(prefill.water)
  const [setting,setSetting]=useState(prefill.setting)
  const [goal,setGoal]=useState(false)
  const [same,setSame]=useState(false)
  const [stale,setStale]=useState(false)
  const [plan,setPlan]=useState<{dose:string;output:string}|null>(null)
  const c=shot.context
  const goalLabel=observation?pairGoals.find(([value])=>value===observation.goal)?.[1]:undefined
  const preserveLabel=observation?preserveLabels[observation.preserve].toLowerCase():undefined
  const selectedLot=profiles?.lots.find(l=>l.id===lot)
  const selectedWater=profiles?.waters.find(w=>w.id===water)
  const current:ShotContext={version:1,...c,lot:selectedLot,water:selectedWater,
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
  const matches=!!c&&stableJson(selectedLot)===stableJson(c.lot)&&stableJson(selectedWater)===stableJson(c.water)&&
    sameGrinderProfile(profiles?.grind?.grinder,c.grind?.grinder)&&stableJson(current.grind)===stableJson(c.grind)
  const model=grinderLabel(c?.grind)
  const personal=c?.grind?.grinder.label
  const savedGrinder=model?(personal&&personal!==model?`${model} · профиль «${personal}»`:model):personal??'неизвестно'
  const savedWater=c?.water?`${c.water.name}${c.water.gh!==undefined?`, GH ${c.water.gh}`:''}${c.water.alkalinity!==undefined?`, KH ${c.water.alkalinity}`:''}`:'неизвестна'
  const masses=plan&&observation?espressoMasses(plan.dose,plan.output):null
  const invalidDose=!!masses&&!masses.dose
  const invalidOutput=!!masses&&!masses.beverage
  const invalidPlan=invalidDose||invalidOutput
  function transfer(){
    if(!observation||!plan||!navigation||stale||invalidPlan)return
    function verify(){
      verifySelection(current)
      if(!observation||!goalRepeatStart(localStorage.getItem(ESPRESSO_SHOTS_KEY),shot,observation,current,Date.now()))
        throw Error('Оценка пары изменилась. Проверь журнал заново.')
    }
    try{verify()}catch{setStale(true);return}
    navigation.open({...plan,context:current,goal:observation.goal,preserve:observation.preserve,verify})
  }
  function apply(){
    if(!matches||!goal||!same||stale)return
    try{
      verifySelection(current)
      const raw=localStorage.getItem(ESPRESSO_SHOTS_KEY)
      const start=observation?goalRepeatStart(raw,shot,observation,current,Date.now()):repeatStart(raw,shot,pair,current,Date.now())
      if(start){
        setPlan({dose:String(start.doseG).replace('.',','),output:String(start.outputG).replace('.',',')})
        return
      }
    }catch{/* unavailable history or profile */}
    setStale(true)
  }
  return <fieldset className="espresso-choices">
    <legend>Следующий эспрессо</legend>
    <div className="small" role="group" aria-label="Сохранённые условия пробы">
      <p>Сохранённая проба: {formatReported(shot.doseG)} г → {formatReported(shot.beverageG)} г, {shot.seconds!==null?`${formatReported(shot.seconds)} с`:'время неизвестно'}, {shot.tdsPercent!==null?`TDS ${formatReported(shot.tdsPercent,2)} %`:'TDS неизвестно'}.</p>
      <div>Лот · {c?.lot?`${c.lot.name}${c.lot.roastDate?' '+c.lot.roastDate:''}`:'неизвестно'}</div>
      <div>Кофемолка · {savedGrinder}</div>
      <div>Настройка помола · {c?.grind?.setting??'неизвестно'}</div>
      <div>Вода · {savedWater}</div>
      <div>Машина · {c?.machine??'неизвестно'} · Корзина · {c?.basket??'неизвестно'}</div>
      <div>Температура · {c?.temperatureC!==undefined?`${c.temperatureC} °C`:'неизвестно'} · Давление · {c?.pressureBar!==undefined?`${c.pressureBar} бар`:'неизвестно'}</div>
    </div>
    {(prefill.lotMismatch||prefill.waterMismatch||prefill.grinderMismatch||prefill.settingMismatch)&&
      <p role="status">Часть сохранённых условий изменилась или недоступна. Проверь и выбери подтверждённые значения заново.</p>}
    {stale?<p role="alert">Не удалось подтвердить эту пробу и текущие профили. Проверь журнал и условия заново.</p>:plan?
      <div className="espresso-save">
        <p>Черновик по фактической пробе. Изменения не сохраняются. После пролива внеси реальные замеры отдельно.</p>
        <label className="espresso-field">Плановая доза, г<input className="input" inputMode="decimal" aria-invalid={invalidDose} value={plan.dose} onChange={e=>setPlan({...plan,dose:e.target.value})}/></label>
        <label className="espresso-field">Плановый выход, г<input className="input" inputMode="decimal" aria-invalid={invalidOutput} value={plan.output} onChange={e=>setPlan({...plan,output:e.target.value})}/></label>
        <p>{observation?`При похожей температуре снова сравни: ${goalLabel?.toLowerCase()}? Удалось ли ${preserveLabel}? Одна оценка не доказывает причину.`:'При похожей температуре сравни: меньше ли резкости? Сохранился ли приятный вкус?'}</p>
        {invalidPlan&&<p role="alert">Введи положительное число с точностью до трёх знаков после запятой. {invalidDose&&'Доза — до 500 г. '}{invalidOutput&&'Выход — до 1000 г.'}</p>}
        {observation&&navigation&&<button type="button" className="btn" disabled={invalidPlan} onClick={transfer}>Перейти к замерам</button>}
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
        <label className="espresso-check"><input type="checkbox" checked={goal} onChange={e=>setGoal(e.target.checked)}/>{observation?`Та же цель: ${goalLabel}, ${preserveLabel}`:'Та же цель: меньше резкости, сохранить приятный вкус'}</label>
        <label className="espresso-check"><input type="checkbox" checked={same} onChange={e=>setSame(e.target.checked)}/>Те же машина, корзина, кофемолка, температура, давление и подготовка</label>
        {!matches&&<p>Проверь лот, воду и настройку. Если условия другие или неизвестны, начни с контрольной чашки без переноса параметров.</p>}
        <button type="button" className="btn" disabled={!matches||!goal||!same} onClick={apply}>Взять за основу</button>
      </div>}
    <button type="button" className="btn secondary" onClick={cancel}>Отменить повтор</button>
  </fieldset>
}
