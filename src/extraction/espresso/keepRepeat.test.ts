import {describe,expect,it} from 'vitest'
import {keepRepeatCue} from './keepRepeat'
import type {ShotContext} from './shotContext'

const unknown={dose:'14',beverage:'29',goal:'pleasant' as const}
const partial:ShotContext={version:1,machine:'M',temperatureC:93}
const known:ShotContext={version:1,lot:{id:'one',name:'Lot',createdAt:1,roastDate:'2025-01-12'},
  water:{id:'w',name:'W',gh:50},machine:'M',basket:'B',temperatureC:92,pressureBar:9,
  grind:{grinder:{id:'eureka-drogheria',profileId:'01234567-1234-4321-8123-456789abcdef'},setting:'5.1'}}

describe('espresso keep/pleasant repeat cue',()=>{
  it('turns known masses into a transient next-comparison plan without ratio, EY or TDS',()=>{
    const cue=keepRepeatCue(unknown)
    expect(cue).toMatchObject({dose:14,beverage:29,missingMass:null,contextState:'unknown',missingMassHint:null})
    expect(cue.plan).toBe('План следующего сравнения: 14,0 г → 29,0 г.')
    expect(cue.criterion).toBe('Проверь приятную кислотность при похожей температуре.')
    expect(cue.unconfirmed).toContain('Сопоставимость условий не подтверждена')
    expect(cue.unconfirmed).toContain('условия повтора не указаны')
    expect(cue.missingContext).toEqual(['лот зерна','вода','кофемолка и настройка помола','машина','корзина','температура','давление'])
    expect(cue.toCheck).toEqual([...cue.missingContext,'подготовка таблетки'])
    for(const text of [cue.plan,cue.criterion,cue.unconfirmed,cue.missingMassHint??'',...cue.toCheck,...cue.missingContext]){
      expect(text).not.toContain('TDS');expect(text).not.toContain('EY')
    }
    expect(cue).not.toHaveProperty('ratio')
    expect(cue).not.toHaveProperty('ey')
  })
  it('uses a taste comparison for keep without numeric recipe advice',()=>{
    const cue=keepRepeatCue({...unknown,goal:'keep'})
    expect(cue.criterion).toBe('Сравни вкус при похожей температуре.')
    expect(cue.criterion).not.toContain('приятную кислотность')
    expect(cue.criterion).not.toMatch(/\d/)
    expect(cue.criterion).not.toMatch(/помол|увеличь|уменьш/)
  })
  it('distinguishes known, partial and unknown context without claiming comparability',()=>{
    const part=keepRepeatCue({...unknown,context:partial})
    expect(part.contextState).toBe('partial')
    expect(part.unconfirmed).toContain('указана только часть условий')
    expect(part.missingContext).toEqual(['лот зерна','вода','кофемолка и настройка помола','корзина','давление'])
    expect(part.toCheck).toContain('подготовка таблетки')
    const full=keepRepeatCue({...unknown,context:known})
    expect(full.contextState).toBe('known')
    expect(full.unconfirmed).toContain('записанные условия не гарантируют повтор')
    expect(full.missingContext).toEqual([])
    expect(full.toCheck).toEqual(['лот зерна','вода','кофемолка и настройка помола','машина','корзина','температура','давление','подготовка таблетки'])
    expect(keepRepeatCue({...unknown,context:{version:1}}).contextState).toBe('unknown')
  })
  it('hints only the missing fact and keeps unknown masses empty',()=>{
    const out=keepRepeatCue({...unknown,beverage:''})
    expect(out).toMatchObject({dose:14,beverage:null,missingMass:'beverage'})
    expect(out.plan).toBe('План следующего сравнения: 14,0 г → выход не указан.')
    expect(out.missingMassHint).toContain('Укажи только массу напитка')
    expect(out.missingMassHint).not.toContain('доз')
    const dose=keepRepeatCue({...unknown,dose:''})
    expect(dose).toMatchObject({dose:null,beverage:29,missingMass:'dose'})
    expect(dose.plan).toBe('План следующего сравнения: доза не указана → 29,0 г.')
    expect(dose.missingMassHint).toContain('Укажи только фактическую дозу')
    expect(dose.missingMassHint).not.toContain('выход')
    expect(dose.missingMassHint).not.toContain('массу')
    const both=keepRepeatCue({...unknown,dose:'',beverage:''})
    expect(both).toMatchObject({dose:null,beverage:null,missingMass:'both'})
    expect(both.plan).toBe('План следующего сравнения: доза и выход не указаны.')
    expect(both.missingMassHint).toContain('дозу и выход')
  })
  it('recomputes when goal or context changes',()=>{
    expect(keepRepeatCue({...unknown,context:partial}).contextState).not.toBe(keepRepeatCue({...unknown,context:known}).contextState)
    expect(keepRepeatCue({...unknown,goal:'keep'}).criterion).not.toBe(keepRepeatCue(unknown).criterion)
  })
})
