import {describe,expect,it} from 'vitest'
import {beanSelectionFor,isValidBeanRecipeSelection} from './selection'
import type {BeanRecipeSelection} from './types'
const selection=(dose:number|null,method:BeanRecipeSelection['method']='v60'):BeanRecipeSelection=>({beanId:'bean-1',method,dose,water:null})
describe('isValidBeanRecipeSelection',()=>it('accepts only 1–500 g and a selected method',()=>{
 expect(isValidBeanRecipeSelection(selection(1))).toBe(true);expect(isValidBeanRecipeSelection(selection(1.5))).toBe(true);expect(isValidBeanRecipeSelection(selection(500))).toBe(true)
 for(const dose of [0,-5,0.5,500.1,null])expect(isValidBeanRecipeSelection(selection(dose))).toBe(false)
 expect(isValidBeanRecipeSelection(selection(15,null))).toBe(false);expect(isValidBeanRecipeSelection(null)).toBe(false)
}))
describe('beanSelectionFor',()=>it('returns selection only when beanId matches',()=>{
 const s=selection(15)
 expect(beanSelectionFor(s,'bean-1')).toBe(s)
 expect(beanSelectionFor(s,'bean-2')).toBeUndefined()
 expect(beanSelectionFor(null,'bean-1')).toBeUndefined()
 expect(beanSelectionFor(undefined,'bean-1')).toBeUndefined()
}))
