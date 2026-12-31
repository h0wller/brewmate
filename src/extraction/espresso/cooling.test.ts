import {expect,it} from 'vitest'
import {coolingCheck,coolingGoals} from './cooling'
import {espressoGoalLabels} from './review'

it('asks for the chosen goal and answer without inventing a conclusion',()=>{
  expect(coolingCheck(null,'',false)).toBe('Сначала выбери вкусовую цель.')
  expect(coolingCheck('bitter','',false)).toBe('Оцени, как изменилась чашка после остывания.')
  for(const answer of ['closer','same','farther'] as const)
    expect(coolingCheck('bitter',answer,false)).toContain('одна и та же чашка')
  expect(coolingCheck('bitter','unknown',false)).toContain('Выбрано «Не знаю»')
  expect(coolingCheck('bitter','unknown',false)).toContain('Вывод о рецепте не делаем')
  expect(coolingCheck('bitter','unknown',true)).toBe(coolingCheck('bitter','unknown',false))
})

it('answers only for the selected goal and never guesses numeric corrections',()=>{
  expect(coolingGoals.map(([value])=>value)).toEqual(['sharp','bitter','both','sweetness','pleasant','keep'])
  for(const [goal,label] of coolingGoals){
    expect(espressoGoalLabels[goal]).toBe(label)
    for(const answer of ['closer','same','farther'] as const){
      const message=coolingCheck(goal,answer,true)
      if(goal!=='keep'&&goal!=='pleasant')expect(message).toContain(label)
      expect(message).not.toMatch(/\d/)
      expect(message).not.toBe(coolingCheck(goal,'unknown',true))
    }
  }
  expect(coolingCheck('sweetness','closer',true)).toContain('не о рецепте')
  expect(coolingCheck('bitter','farther',true)).toContain('не о параметрах заваривания')
  expect(coolingCheck('sharp','same',true)).toContain('не доказывает, что рецепт уже хорош')
  expect(coolingCheck('keep','closer',true)).toContain('вкус всё ещё устраивает')
  expect(coolingCheck('pleasant','farther',true)).toContain('приятная кислотность ухудшилась')
})
