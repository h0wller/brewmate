import {describe,expect,it} from 'vitest'
import {isSharedCopy,SHARED_RECIPE_SOURCE} from './planOrigin'
import type {Recipe} from './types'

describe('explicit setup for a shared Moccamaster copy',()=>{
 const recipe:Recipe={id:'local',title:'Moccamaster',method:'moccamaster',doseG:75,waterG:1250,tempC:94,createdAt:1,steps:[{duration:240,pourTo:1250}],planOrigin:{version:1,kind:'manual',source:SHARED_RECIPE_SOURCE,reason:'Личная копия',considered:[]}}
 it('recognises the existing provenance marker without adopting a grinder',()=>{
   expect(isSharedCopy(recipe)).toBe(true)
 })
 it('does not classify ordinary/file-imported or other methods as shared',()=>{
   expect(isSharedCopy({...recipe,planOrigin:undefined})).toBeFalsy()
   expect(isSharedCopy({...recipe,method:'drip'})).toBeFalsy()
   expect(isSharedCopy({...recipe,planOrigin:{...recipe.planOrigin!,source:'Свой план'}})).toBeFalsy()
 })
})
