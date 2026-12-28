import {describe,it,expect} from 'vitest'
import {collectExperimentalChoices} from './paddleLabelExperiment'
const line=(text:string,y:number,score=.99)=>({text,score,poly:[[30,y],[350,y],[350,y+24],[30,y+24]]})
const result=(...items:ReturnType<typeof line>[])=>({items,image:{width:500,height:500}})
describe('experimental geometry to editable fields',()=>{
 it('offers the literal labelled country with the original row for explicit selection',()=>{
  const text='Страна: Колумбия'
  expect(collectExperimentalChoices(result(line(text,100)))).toEqual([
   {field:'origin',literal:'Колумбия',evidence:text,patch:{origin:'Колумбия'}},
  ])
 })
 it.each(['Колумбия','Регион: Колумбия','Country: Colombia','Страна: Гуджи','Страна: Кoлумбия',
  'Страна: Колумбия / Кения','Страна: Колумбия…','Страна:\nКолумбия','Обжарено в Колумбии'])('does not infer a country from %s',text=>{
  expect(collectExperimentalChoices(result(line(text,100))).filter(x=>x.field==='origin')).toEqual([])
 })
 it('withholds uncertain, cropped and conflicting country choices',()=>{
  const text='Страна: Колумбия'
  for(const items of [[line(text,100,.5)],[line(text,2)],[line(text,100),line('Страна: Кения',150)],
    [line(text,100),line('Страна: Кен…',150)],[line(text,100),line('Origin: Kenya',150)],
    [line(text,100),line('Кения',150)],[line(text,100),{...line('Страна: Кения',150),poly:[]}]]){
   const choices=collectExperimentalChoices(result(...items)).filter(x=>x.field==='origin')
   expect(choices.length).toBeGreaterThan(0)
   expect(choices.every(x=>!x.patch)).toBe(true)
  }
 })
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
