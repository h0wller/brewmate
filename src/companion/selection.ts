import {inRange} from '../numFieldFormat'
import type {BeanRecipeSelection} from './types'
export function isValidBeanRecipeSelection(selection:BeanRecipeSelection|null|undefined):selection is BeanRecipeSelection & {method:NonNullable<BeanRecipeSelection['method']>;dose:number}{
 return !!selection&&selection.method!==null&&inRange(selection.dose,1,500)
}
export function beanSelectionFor(selection:BeanRecipeSelection|null|undefined,beanId:string):BeanRecipeSelection|undefined{
 return selection?.beanId===beanId?selection:undefined
}
