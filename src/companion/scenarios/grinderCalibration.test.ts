import {describe,expect,it} from 'vitest'
import {grinderCalibrationAdvice} from './grinderCalibration'
import type {GrinderProfile,Recipe} from '../../types'
const profile:GrinderProfile={grinder:{id:'comandante-c40',label:'Comandante C40'},calibration:{medium_coarse:'26 кликов'}}
const recipe=(grind?:Recipe['grind']):Recipe=>({id:'r-1',title:'Эфиопия · Moccamaster',method:'moccamaster',doseG:18,waterG:300,tempC:94,grind,steps:[],createdAt:1})
describe('grinderCalibrationAdvice',()=>{
 it('does not invent default without selected recipe',()=>{const a=grinderCalibrationAdvice(profile);expect(a).toContain('сохранённый рецепт');expect(a).toContain('Не буду подставлять условное');expect(a).not.toContain('крупность 3.0')})
 it('uses setting only for same grinder ID',()=>{const a=grinderCalibrationAdvice(profile,recipe({grinder:{id:'comandante-c40',label:'Comandante C40'},size:'medium_coarse',setting:'24 клика'}));expect(a).toContain('24 клика');expect(a).toContain('средне-крупный')})
 it('does not transfer settings across grinder models',()=>{const a=grinderCalibrationAdvice(profile,recipe({grinder:{id:'timemore-c3',label:'Timemore C3'},size:'medium_coarse',setting:'18 кликов'}));expect(a).toContain('Timemore C3');expect(a).not.toContain('Ориентир для Comandante C40: 18 кликов');expect(a).toContain('не переносим')})
 it('treats missing grinder ID as unknown',()=>{const a=grinderCalibrationAdvice(profile,recipe({size:'medium_coarse',setting:'18 кликов'}));expect(a).toContain('кофемолка в рецепте не указана');expect(a).toContain('неизвестно, для какой модели');expect(a).not.toContain('В рецепте сохранена настройка: 18 кликов');expect(a).toContain('Отдельный ориентир по калибровке Comandante C40: 26 кликов')})
 it('explains missing grind size',()=>{const a=grinderCalibrationAdvice(profile,recipe({setting:'24 clicks'}));expect(a).toContain('не задан');expect(a).not.toContain('средний')})
 it('uses real newlines',()=>{const a=grinderCalibrationAdvice(profile,recipe({size:'medium_coarse'}));expect(a.split('\n').length).toBeGreaterThan(2);expect(a).not.toContain('\\n')})
})
