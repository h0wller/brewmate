import {reviewEspresso,type EspressoReview} from './review'

export type EspressoTrial=Extract<EspressoReview,{kind:'trial'}>
export interface EspressoTrialInput {
  dose:string; beverage:string; seconds:string; tds:string; conditions:boolean;
  sharpness:'less'|'same'|'more'|'unknown'|null;
  pleasant:'preserved'|'lost'|'unknown'|null; now:number
}
export interface EspressoTrialComparison {
  kind:'invalid'|'not-comparable'|'unknown'|'not-supported'|'supported';
  actualOutputG:number|null; ratio:number|null; ey:number|null; seconds:number|null; tds:number|null
  message:string
}

/** A temporary comparison of two user-reported cups, never a recipe or durable outcome. */
export function compareEspressoTrial(baseline:EspressoTrial,input:EspressoTrialInput):EspressoTrialComparison {
  const shot=reviewEspresso({...input,goal:'unknown',strength:'unknown'})
  const result={actualOutputG:shot.ratio===null?null:Number(input.beverage.trim().replace(',','.')),
    ratio:shot.ratio,ey:shot.ey,seconds:shot.seconds,tds:shot.tds}
  const answer=(kind:EspressoTrialComparison['kind'],message:string):EspressoTrialComparison=>({...result,kind,message})
  if(shot.kind==='invalid')return answer('invalid',shot.message)
  if(shot.ratio===null||result.actualOutputG===null)return answer('not-comparable','Нужны фактические доза и выход второй чашки.')
  const actualDose=Number(input.dose.trim().replace(',','.'))
  if(actualDose!==baseline.doseG)return answer('not-comparable','Доза изменилась. Это не сравнение одного параметра.')
  const change=result.actualOutputG-baseline.baselineG
  // The actual output can differ from the displayed target, but must be a
  // positive change no greater than the specific target nor the 2 g cap.
  // Overshoots are separate experiments, not automatic causal evidence.
  if(change<=0||change>2+1e-8||result.actualOutputG>baseline.targetG+1e-8)return answer('not-comparable','Фактический выход не соответствует малой пробе: нужен выход больше исходного, не выше предложенного. Оцени эту чашку отдельно.')
  if(!input.conditions)return answer('not-comparable','Сопоставимость не подтверждена. Не делай вывод о пробе.')
  if(input.sharpness==='same'||input.sharpness==='more'||input.pleasant==='lost')
    return answer('not-supported','Гипотеза не подтверждена. Не увеличивай выход снова вслепую. Вернись к исходным условиям, если они нравились больше.')
  if(input.sharpness==='less'&&input.pleasant==='preserved')
    return answer('supported','В этой пробе резкость уменьшилась, приятные свойства сохранились. Повтори эти условия для проверки воспроизводимости. Одна проба не доказывает причину.')
  return answer('unknown','Результат по цели или приятным свойствам пока неизвестен. Не меняй параметры на основании этого сравнения.')
}
