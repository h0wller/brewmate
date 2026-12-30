import { useState } from 'react'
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

export function BagEntry({log,beanName}:{log:BrewLog;beanName:string}){
  const [state,refresh]=useState(load)
  const [bag,select]=useState('')
  const [mode,show]=useState<'open'|'confirm'|'weigh'|null>(null)
  const [name,rename]=useState('')
  const [grams,edit]=useState('')
  const [busy,wait]=useState(false)
  const [message,report]=useState('')
  const bean=log.beanId
  if(!bean)return null
  if(!state)return <p role="alert">Не удалось прочитать историю пачек. Расход недоступен.</p>
  const options=[...state.bags].filter(([,item])=>item.bean===bean)
  const selected=options.find(([id])=>id===bag)?.[1]
  const used=state.rows.find(a=>a.kind==='confirm'&&a.cup.id===log.id)
  if(used?.kind==='confirm'&&(used.cup.createdAt!==log.createdAt||used.cup.startedAt!==log.startedAt||used.cup.beanId!==bean)){
    return <p role="alert">Запись не совпадает с чашкой в истории пачек. Проверь журнал.</p>
  }
  const amount=mass(grams)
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
        const matches=logs?.filter(c=>c.id===log.id)
        const deleted=readStoredDeleted()
        if(!logs||matches?.length!==1||matches[0].createdAt!==log.createdAt||matches[0].startedAt!==log.startedAt||
           matches[0].beanId!==bean||Object.hasOwn(deleted,log.id)||!bean||Object.hasOwn(deleted,bean)||
           !readStoredBeans().some(b=>b.id===bean))throw Error('Чашка или зерно изменились. Проверь журнал.')
        const raw=JSON.stringify(append(current.rows,action))
        assertBagCupAnchors(raw,logs)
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
  return <details className="log-view-disclosure">
    <summary>Пачка кофе{used?.kind==='confirm'?' · учтено '+used.actualMg/1000+' г':''}</summary>
    <div className="log-view-disclosure-body">
      <span>{beanName} · только на этом устройстве</span>
      {used?.kind==='confirm'&&<span>Расход уже учтён из пачки «{used.bag}». Удаление чашки не вернёт кофе.</span>}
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
        <label>{mode==='open'?'Масса до расхода, г':mode==='weigh'?'Взвешенный остаток, г':'Фактический расход из пачки, г'}
          <input className="input" inputMode="decimal" disabled={busy} value={grams} onChange={e=>edit(e.target.value)}/>
        </label>
        {over&&<span>Доза больше остатка. Проверь пачку и вес.</span>}
        <button className="btn" disabled={busy||!valid||over||(mode==='open'?(!label||state.bags.has(label)):!selected)}
          onClick={()=>{
            if(mode==='open')void save({kind:'open',bag:label,bean,initialMg:amount})
            else if(selected)void save(mode==='weigh'?{kind:'weigh',bag,revision:selected.revision,measuredMg:amount}:
              {kind:'confirm',bag,revision:selected.revision,actualMg:amount,cup:log})
          }}>{mode==='open'?'Сохранить пачку':mode==='weigh'?'Подтвердить остаток':'Подтвердить расход'}</button>
        <button className="btn secondary" disabled={busy} onClick={reset}>Отмена</button>
      </>}
      <span role="status">{message}</span>
    </div>
  </details>
}
