import {grinderLabel} from '../../grinders/grind'
import type {useShotFields} from './useShotFields'

export function ShotFields({fields,disabled,onEdit}:{fields:ReturnType<typeof useShotFields>;disabled:boolean;onEdit:()=>void}){
  const {profiles,draft,invalid}=fields
  function set(next:typeof draft){fields.set(next);onEdit()}
  return <details>
    <summary>Условия шота</summary>
    <p className="small">Укажи только то, что использовал. Пустое поле означает «неизвестно».</p>
    {!profiles&&<p role="alert">Профили недоступны.</p>}
    {profiles&&<>
      <label className="espresso-field">Лот зерна<select className="select" disabled={disabled} value={draft.lot} onChange={e=>set({...draft,lot:e.target.value})}>
        <option value="">Не указан</option>
        {profiles.lots.map(l=><option key={l.id} value={l.id}>{l.name} {l.roastDate}</option>)}
      </select></label>
      <label className="espresso-field">Профиль воды<select className="select" disabled={disabled} value={draft.water} onChange={e=>set({...draft,water:e.target.value})}>
        <option value="">Не указан</option>
        {profiles.waters.map(w=><option key={w.id} value={w.id}>{w.name}</option>)}
      </select></label>
      {profiles.grind&&<label className="espresso-check"><input disabled={disabled} type="checkbox" checked={draft.useGrinder}
        onChange={e=>set({...draft,useGrinder:e.target.checked,setting:''})}/>Молол на {grinderLabel(profiles.grind)}</label>}
    </>}
    {(['setting','machine','basket','temperatureC','pressureBar'] as const).map((k,i)=>k==='setting'&&!draft.useGrinder?null:
      <label className="espresso-field" key={k}>{['Настройка помола','Машина','Корзина','Температура, °C','Давление, бар'][i]}
        <input disabled={disabled} maxLength={200} inputMode={i>=3?'decimal':'text'} value={draft[k]} onChange={e=>set({...draft,[k]:e.target.value})}/>
      </label>)}
    {invalid&&<p role="alert">Проверь условия шота. Температура до 150 °C, давление до 50 бар, значения больше нуля.</p>}
  </details>
}
