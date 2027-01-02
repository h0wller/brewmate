import { useState } from 'react'
import { searchGrinders } from './grinders/catalog'
import { uid } from './storage'
import type { Grind } from './types'
import { parseAmount, readLocalWaterProfiles, saveWaterProfiles, type WaterProfile } from './water/profiles'
import './recipeContext.css'

export function AddPlanWater({ choices, onSave, en = false }: {
  choices: WaterProfile[]
  onSave: (next: WaterProfile[], selected: WaterProfile) => void
  en?: boolean
}) {
  const [draft,setDraft] = useState<{name:string;gh:string;alk:string}>()
  const [error,setError] = useState('')
  const [waterAdvice,setWaterAdvice] = useState<string>()
  // Only an explicit opening of the existing optional disclosure requests
  // education. Draft profile values do not establish measured water evidence.
  const explainWater = async () => {
    try {
      const { evaluateEnsoKnowledge } = await import('./brewlog/ensoKnowledgePure')
      const result = evaluateEnsoKnowledge({ task:'water', method:'unknown', waterRequestKind:'educational', waterEvidence:'missing', equipment:'unknown' })
      if (result.kind === 'decision' && result.decision.ruleId === 'EK-W03' &&
          result.decision.action === 'measure_buffer' && result.decision.variable === null && result.decision.message) {
        setWaterAdvice(result.decision.message)
      }
    } catch { /* Optional education must never prevent manual entry or saving. */ }
  }
  if (!draft) return <button type="button" className="linkBtn context-action" onClick={() => {
    setError('')
    setDraft({name:'',gh:'',alk:''})
  }}>{en ? 'Add water' : 'Добавить воду'}</button>
  const save = () => {
    try {
      const name = draft.name.trim()
      if (!name) return
      if (choices.some(item => item.name.trim().toLowerCase() === name.toLowerCase())) {
        setError(en ? 'Choose the saved water or enter another name.' : 'Такая вода уже есть. Выбери её из списка или уточни название.')
        return
      }
      const selected = {id:uid(), name, gh:parseAmount(draft.gh), alkalinity:parseAmount(draft.alk)}
      const next = [...choices, selected]
      if (readLocalWaterProfiles().mixUnavailable.length) throw new Error('В списке есть повреждённая смесь. Проверь профили воды в лаборатории.')
      saveWaterProfiles(choices, next)
      onSave(next,selected)
      setDraft(undefined)
    } catch (e) {
      setError(!en && e instanceof Error ? e.message : en ? 'Check values and saved profiles. Nothing added.' : 'Не удалось сохранить воду.')
    }
  }
  return <div className="context-edit">
    <label>{en ? 'Water name' : 'Название воды'}
      <input maxLength={100} value={draft.name} placeholder={en ? 'Kitchen filter' : 'Например, домашний фильтр'}
        onChange={e=>setDraft({...draft,name:e.target.value})}/>
    </label>
    <details onToggle={event=>{if(event.currentTarget.open && waterAdvice === undefined) void explainWater()}}>
      <summary>{en ? 'Known minerals (optional)' : 'Если знаешь состав'}</summary>
      {waterAdvice && <p className="small" data-knowledge-rule="EK-W03">{en
        ? 'These are profile values, not a measurement of the water in this cup. Enter mg/L CaCO₃; do not copy other units without a verified conversion. Ppm, pH or a profile name cannot establish buffering. If you want to check the water, measure alkalinity (KH) with units.'
        : 'Это данные профиля, не замер воды в чашке. Укажи мг/л CaCO₃; другие единицы не переноси без подтверждённого пересчёта. ' + waterAdvice}</p>}
      <label>GH · {en ? 'mg/L' : 'мг/л'} CaCO₃<input inputMode="decimal" value={draft.gh} onChange={e=>setDraft({...draft,gh:e.target.value})}/></label>
      <label>{en ? 'Alkalinity · mg/L' : 'Щёлочность · мг/л'} CaCO₃<input inputMode="decimal" value={draft.alk} onChange={e=>setDraft({...draft,alk:e.target.value})}/></label>
    </details>
    {error && <p role="alert">{error}</p>}
    <button type="button" className="btn secondary" disabled={!draft.name.trim()} onClick={save}>{en ? 'Save and select' : 'Сохранить и выбрать'}</button>
    <button type="button" className="linkBtn" onClick={()=>setDraft(undefined)}>{en ? 'Cancel' : 'Отмена'}</button>
  </div>
}

type Grinder = NonNullable<Grind['grinder']>
export function PlanGrinder({ current, personal, onPick, en = false }: {
  current?: Grinder
  personal?: Grinder
  onPick: (grinder: Grinder) => void
  en?: boolean
}) {
  const [query,setQuery] = useState<string>()
  const pick = (grinder:Grinder) => {
    onPick(grinder)
    setQuery(undefined)
  }
  if (query === undefined) return <button type="button" className="linkBtn context-action" onClick={()=>setQuery('')}>
    {current ? (en ? 'Grinder · ' : 'Кофемолка · ') + (current.label || current.id) + ' ▾' : en ? 'Choose grinder' : 'Выбрать кофемолку'}
  </button>
  const models = query.trim() ? searchGrinders(query,8) : []
  return <div className="context-edit">
    {personal && <button type="button" className="chip" onClick={()=>pick(personal)}>
      {en ? 'My grinder' : 'Моя кофемолка'} · {personal.label || personal.id}
    </button>}
    <label>{en ? 'Model for this recipe' : 'Модель для рецепта'}
      <input value={query} placeholder="Eureka, Timemore…" onChange={e=>setQuery(e.target.value)}/>
    </label>
    <small>{en ? 'Choosing a model clears the setting only in this recipe.' : 'При выборе модели настройку нужно ввести заново. Личный профиль не изменится.'}</small>
    {models.map(({id,label})=><button type="button" className="chip" key={id} onClick={()=>pick({id,label})}>{label}</button>)}
    {query.trim() && !models.length && <button type="button" className="chip" onClick={()=>pick({id:'custom',label:query.trim().slice(0,120)})}>
      {en ? 'Use' : 'Использовать'} «{query.trim()}»
    </button>}
    <button type="button" className="linkBtn" onClick={()=>setQuery(undefined)}>{en ? 'Cancel' : 'Отмена'}</button>
  </div>
}
