import {describe,it,expect} from 'vitest'
import {collectExperimentalChoices} from './paddleLabelExperiment'
const line=(text:string,y:number,score=.99)=>({text,score,poly:[[30,y],[350,y],[350,y+24],[30,y+24]]})
const result=(...items:ReturnType<typeof line>[])=>({items,image:{width:500,height:500}})
describe('experimental geometry to editable fields',()=>{
 it('offers an explicit valid date but never a year alone',()=>{
  const choices=collectExperimentalChoices(result(line('ДАТА ИЗГОТОВЛЕНИЯ/ОБЖАРКИ: 27.10.2026',100),line('2025',140)))
  expect(choices.filter(x=>x.field==='roastDate')).toEqual([{field:'roastDate',literal:'2026-10-27',evidence:'ДАТА ИЗГОТОВЛЕНИЯ/ОБЖАРКИ: 27.10.2026',patch:{roastDate:'2026-10-27'}}])
 })
 it('never narrows an unsupported compound to natural',()=>{
  const choice=collectExperimentalChoices(result(line('обработка: натуральная+лактик',100)))[0]
  expect(choice.literal).toBe('натуральная+лактик')
  expect(choice.patch).toBeUndefined()
 })
 it('refuses conflicting date values and low score',()=>{
  expect(collectExperimentalChoices(result(line('дата обжарки: 27.10.2026',100),line('дата обжарки: 02.10.2026',150))).every(x=>!x.patch)).toBe(true)
  expect(collectExperimentalChoices(result(line('дата обжарки: 27.10.2026',100,.5)))[0].patch).toBeUndefined()
 })
 it('refuses an incomplete variety list and accepts a unique completed list',()=>{
  const a=line('разновидность: Катурра,',100)
  expect(collectExperimentalChoices(result(a))[0].patch).toBeUndefined()
  expect(collectExperimentalChoices(result(a,line('Кастильо, Колумбия',128)))[0].patch).toEqual({variety:'Катурра, Кастильо, Колумбия'})
 })
})
