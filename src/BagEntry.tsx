import { useState } from 'react'
import type { EspressoShotV1 } from './extraction/espresso/shotJournal'
import { ESPRESSO_SHOTS_KEY, readEspressoShots } from './extraction/espresso/shotJournalStorage'
import { assertShotUses } from './extraction/espresso/shotBackup'
import type { BrewLog } from './types'
import { append, replay, type Action } from './bagLedger'
import { BAG_KEY, assertBagCupAnchors, history, planBagRestore } from './bagBackup'
import { withJournalMutation } from './journalMutation'
import { readJournalForBackup, readStoredBeans, readStoredDeleted } from './storage'

function snapshot(){
  const raw=localStorage.getItem(BAG_KEY)
  const rows=raw===null?[]:history(raw)
  return {raw,rows,...replay(rows)}
}
function load(){
  try{return snapshot()}catch{return null}
}

function mass(text:string){
  const match=/^(\d{1,10})(?:[.,](\d{1,3}))?$/.exec(text.trim())
  return match?Number(match[1])*1000+Number((match[2]??'').padEnd(3,'0')):NaN
}

type Entry = {beanName:string} & ({log:BrewLog;shot?:never}|{shot:EspressoShotV1;log?:never})
export function BagEntry({log,shot,beanName}:Entry){
  const [state,refresh]=useState(load)
  const [bag,select]=useState('')
  const [mode,show]=useState<'open'|'confirm'|'weigh'|null>(null)
  const [name,rename]=useState('')
  const [grams,edit]=useState('')
  const [busy,wait]=useState(false)
  const [message,report]=useState('')
  const lot=shot?.context?.lot
  const bean=shot?lot?.id:log.beanId
  if(!bean)return null
  if(!state)return <p role="alert">Не удалось прочитать историю пачек. Расход недоступен.</p>
  const options=[...state.bags].filter(([,item])=>item.bean===bean)
  const selected=options.find(([id])=>id===bag)?.[1]
  const used=shot?state.shots.get(shot.id):state.rows.find(a=>a.kind==='confirm'&&a.cup.id===log.id)
  if(used?.kind==='espresso'&&(used.bean!==bean||used.lotCreatedAt!==lot?.createdAt||used.recordedAt!==shot?.recordedAt||used.actualMg/1000!==shot.doseG))return <p role="alert">Расход не совпадает с шотом.</p>
  if(log&&used?.kind==='confirm'&&(used.cup.createdAt!==log.createdAt||used.cup.startedAt!==log.startedAt||used.cup.beanId!==bean)){
    return <p role="alert">Запись не совпадает с чашкой в истории пачек. Проверь журнал.</p>
  }
  const amount=shot&&mode==='confirm'?Math.round(shot.doseG*1000):mass(grams)
  const label=name.trim()
  const before=state.raw
  function reset(){
    show(null);edit('');rename('');report('')
  }
  async function save(action:Action){
    wait(true)
    try{
      const next=await withJournalMutation(()=>{
        const current=snapshot()
        if(current.raw!==before)throw Error('Пачка изменилась. Открой запись заново и проверь остаток.')
        const logs=readJournalForBackup().entries
        const matches=logs?.filter(c=>c.id===log?.id)
        const deleted=readStoredDeleted()
        const beans=readStoredBeans().filter(b=>b.id===bean)
        if(!logs||!bean||Object.hasOwn(deleted,bean)||beans.length!==1)throw Error('Проверь запись и зерно.')
        if(shot){
          const currentShot=readEspressoShots().find(s=>s.id===shot.id)
          if(!lot||beans[0].createdAt!==lot.createdAt||(beans[0].roastDate||undefined)!==lot.roastDate||
            JSON.stringify(currentShot)!==JSON.stringify(shot))throw Error('Шот или лот изменились. Проверь журнал.')
        }else if(matches?.length!==1||matches[0].createdAt!==log.createdAt||matches[0].startedAt!==log.startedAt||
          matches[0].beanId!==bean||Object.hasOwn(deleted,log.id))throw Error('Чашка или зерно изменились. Проверь журнал.')
        const raw=JSON.stringify(append(current.rows,action))
        assertBagCupAnchors(raw,logs)
        assertShotUses(raw,localStorage.getItem(ESPRESSO_SHOTS_KEY))
        const commit=planBagRestore(before,raw)
        if(commit&&!commit())throw Error('Запись не подтверждена. Проверь остаток перед повтором.')
        return snapshot()
      })
      refresh(next);reset();select(action.bag)
      report(action.kind==='open'?'Пачка добавлена. Расход не списан.':action.kind==='weigh'?'Остаток обновлён.':'Расход сохранён.')
    }catch(error){report(error instanceof Error?error.message:'Не удалось подтвердить запись.')}
    finally{wait(false)}
  }
  const valid=Number.isSafeInteger(amount)&&(mode==='weigh'||amount>0)
  const over=mode==='confirm'&&selected?.remainingMg!=null&&amount>selected.remainingMg
  const body=(
    <div className="log-view-disclosure-body">
      <span>{beanName} · только на этом устройстве</span>
      {used&&<span>Расход уже учтён из пачки «{used.bag}». Удаление чашки не вернёт кофе.</span>}
      {!!options.length&&<label>Физическая пачка
        <select className="select" value={bag} disabled={busy} onChange={e=>{reset();select(e.target.value)}}>
          <option value="">Выбери пачку</option>
          {options.map(([id])=><option key={id} value={id}>{id}</option>)}
        </select>
      </label>}
      {selected&&<span>Остаток {selected.remainingMg===null?'неизвестен':selected.remainingMg/1000+' г'}</span>}
      {!mode&&<>
        {selected&&!used&&<button className="btn" onClick={()=>{reset();show('confirm')}}>Учесть расход</button>}
        {selected&&<button className="btn secondary" onClick={()=>{reset();show('weigh')}}>Сверить остаток</button>}
        <button className="btn secondary" onClick={()=>{reset();show('open')}}>Добавить пачку</button>
      </>}
      {mode&&<>
        {mode==='open'?<>
          <label>Уникальная метка пачки<input className="input" maxLength={60} disabled={busy} value={name} onChange={e=>rename(e.target.value)}/></label>
          {state.bags.has(label)&&<span>Такая метка уже используется.</span>}
        </>:<strong>Пачка «{bag}»</strong>}
        {shot&&mode==='confirm'?<span>Вся фактическая доза шота · {amount/1000} г из этой пачки</span>:<label>{mode==='open'?'Масса до расхода, г':mode==='weigh'?'Взвешенный остаток, г':'Фактический расход из пачки, г'}
          <input className="input" inputMode="decimal" disabled={busy} value={grams} onChange={e=>edit(e.target.value)}/>
        </label>}
        {over&&<span>Доза больше остатка. Проверь пачку и вес.</span>}
        <button className="btn" disabled={busy||!valid||over||(mode==='open'?(!label||state.bags.has(label)):!selected)}
          onClick={()=>{
            if(mode==='open')void save({kind:'open',bag:label,bean,initialMg:amount})
            else if(selected)void save(mode==='weigh'?{kind:'weigh',bag,revision:selected.revision,measuredMg:amount}:
              shot&&lot?{kind:'espresso',bag,revision:selected.revision,actualMg:amount,shotId:shot.id,recordedAt:shot.recordedAt,bean,lotCreatedAt:lot.createdAt}:
              {kind:'confirm',bag,revision:selected.revision,actualMg:amount,cup:log!})
          }}>{mode==='open'?'Сохранить пачку':mode==='weigh'?'Подтвердить остаток':'Подтвердить расход'}</button>
        <button className="btn secondary" disabled={busy} onClick={reset}>Отмена</button>
      </>}
      <span role="status">{message}</span>
    </div>
  )
  if(shot)return body
  return <details className="log-view-disclosure">
    <summary>Пачка кофе{used?.kind==='confirm'?' · учтено '+used.actualMg/1000+' г':''}</summary>
    {body}
  </details>
}
