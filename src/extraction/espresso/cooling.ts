import {espressoGoalLabels,type EspressoGoal} from './review'

// One cup tasted hot and after cooling: a transient observation about the
// drink temperature, never evidence about the recipe or a numeric correction.
export type CoolingGoal = Exclude<EspressoGoal,'unknown'>
export type CoolingAnswer = ''|'closer'|'same'|'farther'|'unknown'
export const coolingGoals = Object.entries(espressoGoalLabels)
  .filter(([value])=>value!=='unknown') as [CoolingGoal,string][]

export function coolingCheck(goal:CoolingGoal|null,answer:CoolingAnswer,confirmed:boolean){
  if(!goal)return 'Сначала выбери вкусовую цель.'
  if(!answer)return 'Оцени, как изменилась чашка после остывания.'
  if(answer==='unknown')return 'Выбрано «Не знаю». Вывод о рецепте не делаем; параметры не меняй.'
  if(!confirmed)return 'Подтверди, что это одна и та же чашка: пробовал её горячей и после остывания.'
  const label=espressoGoalLabels[goal]
  const change=goal==='keep'
    ? (answer==='closer'?'После остывания вкус всё ещё устраивает':answer==='same'?'После остывания вкус устраивает так же':'После остывания вкус стал устраивать меньше')
    : goal==='pleasant'
      ? (answer==='closer'?'После остывания приятная кислотность сохранилась':answer==='same'?'После остывания приятная кислотность не изменилась':'После остывания приятная кислотность ухудшилась')
      : (answer==='closer'?`После остывания чашка ближе к цели «${label}»`:answer==='same'?`После остывания по цели «${label}» заметной разницы нет`:`После остывания чашка дальше от цели «${label}»`)
  if(answer==='closer')return `${change}. Это наблюдение о той же чашке при другой температуре, а не о рецепте: не меняй помол, дозу или выход только из-за него.`
  if(answer==='farther')return `${change}. Это наблюдение о температуре чашки, а не о параметрах заваривания: не меняй их по одному этому сравнению.`
  return `${change}. Это не доказывает, что рецепт уже хорош, и не требует менять параметры.`
}
