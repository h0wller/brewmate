import {calculateCupExtraction} from '../measurement'

export type EspressoGoal = 'unknown'|'sharp'|'bitter'|'both'|'sweetness'|'pleasant'|'keep'
export const espressoGoalLabels:Record<EspressoGoal,string> = {
  unknown:'Выбрать цель',sharp:'Меньше неприятной резкости',bitter:'Меньше горечи',
  both:'Меньше горько-кислой резкости',sweetness:'Больше сладости',
  pleasant:'Сохранить приятную кислотность',keep:'Вкус устраивает',
}
export type StrengthChoice = 'unknown'|'preserve'|'allow'
export type SharpTiming = ''|'hot-only'|'cooled-only'|'both'
export interface EspressoInput {
  dose:string; beverage:string; seconds:string; tds:string; goal:EspressoGoal;
  conditions:boolean; strength:StrengthChoice; sharpTiming?:SharpTiming; now:number
}
interface Stats { ratio:number|null; ey:number|null; seconds:number|null; tds:number|null }
export type EspressoReview = Stats & ({kind:'invalid'|'measure'|'goal'|'keep'|'control';message:string}|
  {kind:'trial'; message:string; targetG:number; baselineG:number; doseG:number})

// A blank is unknown, not zero. Comma is a decimal separator, not a thousands grouping.
function positive(text:string,max:number):number|null {
  if(!text.trim())return null
  if(!/^\d{1,6}(?:[.,]\d{1,3})?$/.test(text.trim()))return NaN
  const n=Number(text.trim().replace(',','.'))
  return Number.isFinite(n)&&n>0&&n<=max?n:NaN
}
export function espressoMasses(doseText:string,outputText:string){
  return {dose:positive(doseText,500),beverage:positive(outputText,1000)}
}
/** Stable numerical proposal contract v1. Keep this helper unchanged for
 * validation of persisted v1 proposal links if future advice diverges. */
export function espressoOutputTrialV1(dose:number,beverage:number):number|null {
  const ratio=beverage/dose
  if(!Number.isFinite(dose)||!Number.isFinite(beverage)||dose<5||dose>40||ratio<.5||ratio>6)return null
  const targetG=Math.min(beverage+2,Math.round((beverage+Math.min(beverage*.05,2))*10)/10)
  return targetG>beverage&&targetG<=1000?targetG:null
}
export function reviewEspresso(input:EspressoInput):EspressoReview {
  const {dose,beverage}=espressoMasses(input.dose,input.beverage)
  const time=positive(input.seconds,3600),tds=positive(input.tds,100)
  const empty:Stats={ratio:null,ey:null,seconds:null,tds:null}
  if([dose,beverage,time,tds].some(Number.isNaN))return {...empty,kind:'invalid',message:'Проверь положительные фактические значения и TDS в процентах.'}
  const ratio=dose!==null&&beverage!==null?beverage/dose:null
  const extraction=dose!==null&&beverage!==null&&tds!==null?calculateCupExtraction({version:1,readings:[{source:'manual',instrument:'other-refractometer',tdsPercent:tds,recordedAtMs:input.now}],selectedReadingIndex:0,
    actualDryDose:{grams:dose,source:'user_reported',recordedAtMs:input.now},beverageMass:{grams:beverage,source:'user_reported',recordedAtMs:input.now}}):null
  if(dose!==null&&beverage!==null&&tds!==null&&!extraction)return {...empty,kind:'invalid',message:'Из этих значений нельзя получить физически допустимый EY. Проверь дозу, массу напитка и TDS.'}
  const stats:Stats={ratio,ey:extraction?.yieldPercent??null,seconds:time,tds}
  if(input.goal==='keep'||input.goal==='pleasant')return {...stats,kind:'keep',message:'Оставь текущие настройки.'}
  if(dose===null&&beverage===null)return {...stats,kind:'measure',message:'Нужны фактическая доза и масса напитка.'}
  if(dose===null)return {...stats,kind:'measure',message:'Нужна только фактическая доза: без неё пропорция и расчётный EY неизвестны.'}
  if(beverage===null)return {...stats,kind:'measure',message:'Нужен только выход (масса) следующего контрольного шота: без выхода пропорция и расчётный EY неизвестны. Сохрани исходные условия, насколько они известны, и сравни '+(input.goal==='sweetness'?'сладость':'вкус')+' при похожей температуре.'}
  if(input.goal==='unknown')return {...stats,kind:'goal',message:'Выбери, что именно хочешь улучшить во вкусе.'}
  // Product trial, not a published optimum. In a single shot, conflicting
  // bitterness/acidity or weak sweetness do not establish which lever to change.
  if(input.goal==='sweetness')return {...stats,kind:'control',message:'Повтори исходный выход при той же дозе, помоле и подготовке. Если хочешь сохранить меньшую горечь, сравни при похожей температуре: стало слаще и не вернулась ли горечь? Для сравнения в журнале укажи условия обоих шотов.'}
  if(input.goal!=='sharp')return {...stats,kind:'control',message:'Повтори исходный выход при той же дозе, помоле и подготовке. Сравни цель при одинаковой температуре — причина пока неизвестна.'}
  if(input.sharpTiming==='cooled-only'||input.sharpTiming==='hot-only')return {...stats,kind:'control',message:
    (input.sharpTiming==='cooled-only'?'Резкость проявилась только после остывания.':'Резкость заметна только в горячей чашке.')+
    ' Это наблюдение о вкусе, не диагноз экстракции. Не меняй рецепт только из-за этого: если можешь повторить те же условия, попробуй одну и ту же чашку горячей и после остывания; сравни резкость и крепость с предыдущей чашкой при похожей температуре.'}
  if(!input.conditions)return {...stats,kind:'control',message:'Нужно подтвердить, что условия можно повторить.'}
  if(input.strength!=='allow')return {...stats,kind:'control',message:input.strength==='preserve'?'Крепость хочется сохранить. Если можешь, измени только распределение кофе перед трамбовкой: попробуй равномернее, дозу, выход, помол и остальные условия не меняй. Это гипотеза, не гарантия. Сравни резкость и крепость при похожей температуре. Если резкость не уменьшилась или крепость изменилась, верни исходную подготовку. Если не можешь отделить эту правку, повтори контроль без изменений.':'Уточни, допустимо ли изменение крепости. Пока не меняй параметры.'}
  // A deliberately conservative product envelope, not an espresso standard.
  // Describe other plausible measured shots, but do not offer numbers outside
  // this initially supported dose/ratio envelope.
  if(dose<5||dose>40||ratio===null||ratio<.5||ratio>6)return {...stats,kind:'control',message:'Численная проба для такого соотношения пока не поддерживается. Повтори контрольную чашку без изменения параметров.'}
  const targetG=espressoOutputTrialV1(dose,beverage)
  if(targetG===null)return {...stats,kind:'control',message:'Повтори исходные условия. Для численной пробы не хватает точности.'}
  return {...stats,kind:'trial',targetG,baselineG:beverage,doseG:dose,message:'Гипотеза, не гарантия: останови следующую чашку немного позже. Крепость может измениться.'}
}
