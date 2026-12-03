import {describe,expect,it} from 'vitest'
import {buildContext} from './context'
import type {BeanProfile,BrewLog,Recipe} from '../types'
import type {BeanRecipeSelection} from './types'
const recipe=(p:Partial<Recipe>={}):Recipe=>({id:'r1',title:'V60',method:'v60',doseG:15,waterG:250,tempC:92,steps:[],createdAt:1,...p} as Recipe)
const bean=(p:Partial<BeanProfile>={}):BeanProfile=>({id:'b1',name:'Эфиопия',createdAt:1,...p} as BeanProfile)
const log=(p:Partial<BrewLog>={}):BrewLog=>({id:'l1',rating:4,method:'V60',doseG:15,waterG:250,tempC:92,steps:[],durationS:180,createdAt:1,...p} as BrewLog)
describe('buildContext',()=>{
 it('returns empty context outside companion screens',()=>{expect(buildContext({name:'brew'},[],[],[])).toBe('');expect(buildContext({name:'settings'},[],[],[])).toBe('')})

 it('includes the selected TDS category in timer and edit recipe context without calling it a measurement',()=>{
  const bands=[['low','Низкий TDS'],['medium','Средний TDS'],['high','Высокий TDS']] as const
  for(const routeName of ['timer','edit'] as const) for(const [band,label] of bands){
   const context=buildContext({name:routeName,id:'r1'},[recipe({waterTdsBand:band})],[],[])
   expect(context).toContain(label)
   expect(context).toContain('не измерение')
   expect(context).toContain('GH')
   expect(context).toContain('KH')
  }
  const legacy=buildContext({name:'timer',id:'r1'},[recipe()],[],[])
  expect(legacy).toContain('Категория TDS не сохранена')
 })

 it('includes the saved TDS category in journal context and keeps legacy entries unclassified',()=>{
  const bands=[['low','Низкий TDS'],['medium','Средний TDS'],['high','Высокий TDS']] as const
  for(const [band,label] of bands){
   const context=buildContext({name:'entry',id:'l1'},[],[],[log({waterTdsBand:band})])
   expect(context).toContain(label)
   expect(context).toContain('не измерение')
   expect(context).toContain('GH')
   expect(context).toContain('KH')
  }
  const legacy=buildContext({name:'entry',id:'l1'},[],[],[log()])
  expect(legacy).toContain('Категория TDS не сохранена')
 })

 it('formats recipe grind by id',()=>{
  const r=recipe({grind:{grinder:{id:'comandante-c40',label:'Comandante C40'},setting:'22 клика',size:'medium_fine'}})
  expect(buildContext({name:'timer',id:'r1'},[r],[],[])).toContain('22 клика');expect(buildContext({name:'timer',id:'r1'},[r],[],[])).not.toContain('[object Object]');expect(buildContext({name:'timer',id:'none'},[r],[],[])).toBe('')
 })
 it('includes selected bean method dose and water',()=>{
  const selected:BeanRecipeSelection={beanId:'b1',method:'v60',dose:30,water:'soft'},c=buildContext({name:'bean',id:'b1'},[],[bean()],[],selected)
  expect(c).toContain('метод V60');expect(c).toContain('доза 30 г');expect(c).toContain('профиль воды: Низкий TDS')
 })
 it('does not describe unselected water as chosen',()=>{
  const selected:BeanRecipeSelection={beanId:'b1',method:'v60',dose:30,water:null},c=buildContext({name:'bean',id:'b1'},[],[bean()],[],selected)
  expect(c).toContain('профиль воды не выбран');expect(c).not.toContain('профиль воды: Баланс')
 })
 it('includes planned actual and sensory BrewLog facts separately',()=>{
  const l=log({title:'Эфиопия V60',method:'V60',doseG:18,waterG:288,tempC:93,grind:{grinder:{id:'comandante-c40',label:'Comandante C40'},setting:'22 клика',size:'medium_fine'},steps:[{duration:45,pourTo:54},{duration:30,pourTo:288}],durationS:192,finalG:245,curve:[{t:10,g:40},{t:185,g:245}],taste:'weak',notes:'Слишком водянистый вкус',beanName:'Эфиопия Иргачефф',beanRoastDate:'2026-11-20'})
  const c=buildContext({name:'entry',id:'l1'},[],[],[l])
  for(const x of ['метод V60','18 г кофе','288 г воды','93 °C','Comandante C40','192 с','245 г','записано точек 2','водянистый','Слишком водянистый вкус','Эфиопия Иргачефф'])expect(c).toContain(x)
 })
 it('does not fabricate missing values for legacy log',()=>{
  const legacy={id:'legacy',title:'Старая запись',createdAt:1} as unknown as BrewLog,c=buildContext({name:'entry',id:'legacy'},[],[],[legacy])
  expect(c).toContain('метод не указан');expect(c).toContain('доза не указана');expect(c).toContain('длительность таймера не сохранена');expect(c).not.toContain('undefined')
 })
 it('keeps the selected water context ahead of oversized recipe and journal text within the context limit',()=>{
  const recipeContext=buildContext({name:'timer',id:'r1'},[recipe({title:'x'.repeat(5000),waterTdsBand:'low'})],[],[])
  expect(recipeContext.length).toBeLessThanOrEqual(4000)
  expect(recipeContext).toContain('Низкий TDS')
  const journalContext=buildContext({name:'entry',id:'l1'},[],[],[log({title:'x'.repeat(5000),waterTdsBand:'high'})])
  expect(journalContext.length).toBeLessThanOrEqual(4000)
  expect(journalContext).toContain('Высокий TDS')
 })

 it('returns empty context for missing ids',()=>{expect(buildContext({name:'edit'},[recipe()],[],[])).toBe('');expect(buildContext({name:'entry',id:'none'},[],[],[])).toBe('')})
})
