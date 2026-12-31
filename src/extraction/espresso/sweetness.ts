import {stableJson} from '../../sync/merge'
import type {EspressoShotV1} from './shotJournal'
import {completeShotContext} from './shotOutcome'

// This is a sensory control, not a trial of a different output. Time and
// TDS are observations, not instructions or proxies for either taste.
export function sweetnessPair(a:EspressoShotV1,b:EspressoShotV1){
  if(a.id===b.id||a.recordedAt>=b.recordedAt||a.trialOf||b.trialOf)return 'unrelated'
  if(!completeShotContext(a.context)||!completeShotContext(b.context))return 'missing'
  if(a.doseG!==b.doseG||a.beverageG!==b.beverageG||stableJson(a.context)!==stableJson(b.context))return 'different'
  return 'ready'
}

export function sweetnessCheck(sweet:string,bitter:string){
  if(!sweet||!bitter)return 'Оцени оба свойства.'
  if(![sweet,bitter].every(value=>['more','same','less'].includes(value)))
    return 'Результат пока неизвестен. Можно пропустить сравнение.'
  if(bitter==='more')return 'В этой паре горечь усилилась. Сохранить меньшую горечь не получилось.'
  if(sweet!=='more')return 'Горечь не усилилась, но слаще не стало. Пока не меняй настройки.'
  return 'В этой паре стало слаще без усиления горечи. Проверь, повторится ли это в тех же условиях.'
}
