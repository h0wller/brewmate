import {formatReported} from './format'
import {espressoMasses,type EspressoGoal,type EspressoReview} from './review'

export function excludedTdsNotice(input:{
  goal:EspressoGoal;kind:EspressoReview['kind'];tds:string;excluded:boolean;beverage:string
}): {text:string;replacesAdvice:boolean}|null {
  if(input.goal!=='bitter'||input.kind!=='control'||input.tds.trim())return null
  if(!input.excluded)return {text:'TDS не указан',replacesAdvice:false}
  const beverage=espressoMasses('',input.beverage).beverage
  const output=beverage!==null&&Number.isFinite(beverage)&&beverage>0?`выход ${formatReported(beverage,0)} г`:'выход'
  return {
    text:`Спорный TDS исключён: EY не рассчитан. Повтори ${output}, если можешь воспроизвести условия, и сравни горечь при похожей температуре. TDS не обязателен.`,
    replacesAdvice:true,
  }
}
