import type {BeanProfile,BrewLog,Recipe} from '../types'
import type {Route} from '../route'
import {formatGrind} from '../grinders/grind'
import {METHODS,WATER_PROFILES} from '../beans/engine'
import {WATER_TDS_BAND_LABEL} from '../water/tds'
import type {WaterTdsBand} from '../water/tds'
import type {BeanRecipeSelection} from './types'
const MAX_CONTEXT_CHARS=4_000
const tasteLabels:Record<string,string>={sour:'кислый',bitter:'горький',weak:'водянистый',balanced:'сбалансированный'}
function boundedContext(parts:string[]):string{const text=parts.filter(Boolean).join('\n');return text.length<=MAX_CONTEXT_CHARS?text:text.slice(0,MAX_CONTEXT_CHARS-24)+'\n[контекст сокращён]'}
function waterContext(band?:WaterTdsBand):string{
 if(!band)return 'Категория TDS не сохранена в этом рецепте или записи журнала.'
 return 'Выбранная категория TDS: '+WATER_TDS_BAND_LABEL[band]+' (пользовательская отметка, не измерение; не определяет GH/жёсткость или KH/щёлочность).'
}
export function buildContext(route:Route,recipes:Recipe[],beans:BeanProfile[],logs:BrewLog[],beanSelection?:BeanRecipeSelection|null):string{
 if(route.name==='timer'||route.name==='edit'){
  const r=route.id?recipes.find(x=>x.id===route.id):undefined
  if(!r)return ''
  const grind=formatGrind(r.grind)
  return boundedContext([
   'Активный рецепт (план): '+r.title+', метод '+r.method+', '+r.doseG+' г кофе, '+r.waterG+' г воды, '+r.tempC+' °C'+(grind?', помол '+grind:', помол не указан'),
   waterContext(r.waterTdsBand),
  ])
 }
 if(route.name==='bean'){const b=route.id?beans.find(x=>x.id===route.id):undefined;if(!b)return '';const parts=['Зерно: '+(b.name||'без названия')];if(b.origin)parts.push('регион '+b.origin);if(b.process)parts.push('обработка '+b.process);if(b.roastLevel)parts.push('обжарка '+b.roastLevel)
  if(beanSelection?.beanId===b.id){parts.push('Выбранные пользователем параметры для рекомендации:');parts.push('метод '+(beanSelection.method?METHODS[beanSelection.method].label:'не выбран'))
   if(beanSelection.dose!==null){const valid=Number.isFinite(beanSelection.dose)&&beanSelection.dose>=1&&beanSelection.dose<=500;parts.push('доза '+beanSelection.dose+' г'+(valid?'':' (вне допустимого диапазона 1–500 г)'))}else parts.push('доза не выбрана')
   parts.push(beanSelection.water?'профиль воды: '+WATER_PROFILES[beanSelection.water].label.replace(/^\S+\s/,''):'профиль воды не выбран')}
  return boundedContext(parts)}
 if(route.name==='entry'){const l=route.id?logs.find(x=>x.id===route.id):undefined;if(!l)return '';const grind=formatGrind(l.grind)
  const plan=[l.method?'метод '+l.method:'метод не указан',Number.isFinite(l.doseG)?l.doseG+' г кофе':'доза не указана',Number.isFinite(l.waterG)?l.waterG+' г воды':'количество воды не указано',Number.isFinite(l.tempC)?'температура '+l.tempC+' °C':'температура не указана',grind?'помол '+grind:'помол не указан']
  if(l.grind?.grinder?.label)plan.push('кофемолка '+l.grind.grinder.label)
  const count=Array.isArray(l.steps)?l.steps.length:null
  const parts=['Запись BrewLog: '+(l.title||'без названия')+'.','План рецепта: '+plan.join('; ')+(count===null?'; число шагов не сохранено.':'; запланировано шагов: '+count+'.')]
  parts.push(waterContext(l.waterTdsBand))
  if(Number.isFinite(l.durationS))parts.push('Факт заваривания: записанная длительность таймера '+l.durationS+' с.');else parts.push('Факт заваривания: длительность таймера не сохранена.')
  if(l.beanName)parts.push('Зерно в этой записи: '+l.beanName+(l.beanRoastDate?', обжарка '+l.beanRoastDate:'')+'.')
  if(Number.isFinite(l.finalG))parts.push('Фактический выход напитка по показанию весов: '+l.finalG+' г.')
  if(Array.isArray(l.curve)&&l.curve.length){const last=l.curve[l.curve.length-1];parts.push('Фактическая кривая весов: записано точек '+l.curve.length+'; последняя запись '+last.t+' с / '+last.g+' г.')}
  if(Number.isFinite(l.rating))parts.push('Сенсорная оценка пользователя: '+l.rating+'/5.')
  if(l.taste)parts.push('Вкусовая отметка пользователя: '+(tasteLabels[l.taste]??l.taste)+'.')
  if(l.notes)parts.push('Заметка пользователя: '+l.notes.slice(0,300))
  return boundedContext(parts)}
 return ''
}
