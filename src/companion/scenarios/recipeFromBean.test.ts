import {describe,expect,it} from 'vitest'
import {recipeAdvice} from './recipeFromBean'
import type {BeanProfile} from '../../types'
const bean:BeanProfile={id:'bean-1',name:'Эфиопия Иргачефф',origin:'Yirgacheffe',process:'washed',roastLevel:'light',createdAt:1}
describe('recipeAdvice',()=>{
 it('uses selected recipe method dose and water',()=>{const a=recipeAdvice(bean,'french',30,'soft','beginner');expect(a).toContain('Френч-пресс');expect(a).toContain('Доза 30 г');expect(a).toContain('Профиль воды: Низкий TDS.');expect(a).toContain('Начни с этих параметров')})
 it('keeps general grind scale distinct from grinder clicks',()=>{const a=recipeAdvice(bean,'moccamaster',18,'balanced','pro');expect(a).toContain('шкалы крупности');expect(a).toContain('не клики')})
 it('uses real newlines and a clean water label',()=>{const a=recipeAdvice(bean,'v60',15,'soft','enthusiast');expect(a.split('\n').length).toBeGreaterThan(4);expect(a).not.toContain('\\n');expect(a).toContain('Профиль воды: Низкий TDS.');expect(a).not.toContain('💧')})
 it('labels default water as assumption',()=>{const a=recipeAdvice(bean,'v60',15,null,'enthusiast');expect(a).toContain('Базовое допущение');expect(a).toContain('вода не выбрана');expect(a).not.toContain('Профиль воды: Баланс')})
 it('rejects invalid dose',()=>{for(const d of [0.5,-5,501])expect(recipeAdvice(bean,'v60',d)).toContain('от 1 до 500 г')})
})

it('describes the named mixture without inventing numerical chemistry adjustments', () => {
  const plan = recipeAdvice(bean, 'hario-switch', 12, null, 'enthusiast', undefined, {name:'60/30',gh:60,alkalinity:30})
  expect(plan).toContain('Плановая вода: 60/30')
  expect(plan).toContain('численные поправки по нему не рассчитываются')
  expect(plan).not.toContain('вода не выбрана')
})
