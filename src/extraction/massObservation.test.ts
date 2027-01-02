import {describe,expect,it} from 'vitest'
import {calculateCupExtraction,readExtractionMeasurement,readMassObservation} from './measurement'
import {extractionBackupPayload,extractionImportRecords,planExtractionRestore} from './backupRecords'
import {mergeExtractionRecords} from './records'
import {repeatDoseContext,planDosesComparable} from '../brewlog/repeatDose'
import type {BrewLog} from '../types'

const cup:BrewLog={id:'cup',title:'Moccamaster',method:'moccamaster',doseG:57,waterG:1000,tempC:93,steps:[{duration:300,pourTo:1000}],startedAt:1,createdAt:300001,durationS:300}
const anchor={createdAt:cup.createdAt,startedAt:cup.startedAt}
const mass=(grams:number)=>({grams,source:'user_reported' as const,recordedAtMs:300002})
const measurement={version:2,actualDryDose:mass(55),beverageMass:mass(900)}
const observation={version:1 as const,id:'mass-1',logId:cup.id,cupAnchor:anchor,measurement}
describe('mass-only extraction observation v2, reader contract',()=>{
  it('recognises exact user-reported dose with optional beverage mass but never TDS or EY',()=>{
    expect(readMassObservation(measurement)).toBe(measurement)
    expect(readMassObservation({version:2,actualDryDose:mass(55)})).toEqual({version:2,actualDryDose:mass(55)})
    expect(readExtractionMeasurement(measurement)).toBeNull()
    expect(calculateCupExtraction(measurement)).toBeNull()
  })
  it.each([null,{}, {version:2}, {version:2,beverageMass:mass(900)}, {...measurement,version:1},
    {...measurement,readings:[]}, {...measurement,tdsPercent:1.73}, {...measurement,ey:28.3},
    {...measurement,actualDryDose:mass(0)}, {...measurement,actualDryDose:mass(-1)}, {...measurement,actualDryDose:mass(Infinity)},
    {...measurement,actualDryDose:{...mass(55),source:'recipe'}}, {...measurement,actualDryDose:{...mass(55),recordedAtMs:1.5}},
    {...measurement,actualDryDose:{...mass(55),extra:1}}, {...measurement,beverageMass:null},
  ])('does not interpret malformed or unrelated payload %j',bad=>expect(readMassObservation(bad)).toBeNull())
  it('preserves both old and new immutable records across backup, restore, conflict and duplicate checks',()=>{
    const legacy={...observation,id:'tds',measurement:{version:1,readings:[{source:'manual',instrument:'other-refractometer',tdsPercent:1.73,recordedAtMs:300002}],selectedReadingIndex:0}}
    const raw=JSON.stringify([legacy,observation])
    const exported=extractionBackupPayload(raw,[cup],{})
    expect(extractionImportRecords(JSON.parse(JSON.stringify(exported)),[cup],{})).toEqual([legacy,observation])
    expect(planExtractionRestore(raw,[observation],[cup],{})).toBeUndefined()
    expect(()=>planExtractionRestore(raw,[{...observation,measurement:{...measurement,actualDryDose:mass(54)}}],[cup],{})).toThrow()
    expect(()=>extractionImportRecords(exported,[{...cup,createdAt:999}],{})).toThrow()
    expect(mergeExtractionRecords([legacy],[observation],[cup],{})).toEqual([legacy,observation])
  })
  it('uses only exact anchored mass for explicit repeat, rejects a competing entry and blocks plan-only learning',()=>{
    const snap={records:[observation],staged:new Map()}
    expect(repeatDoseContext(cup,snap)).toMatchObject({kind:'different',actual:55})
    expect(planDosesComparable(snap,cup)).toBe(false)
    expect(repeatDoseContext(cup,{...snap,staged:new Map([[observation.id,anchor]])})).toEqual({kind:'none'})
    expect(repeatDoseContext({...cup,startedAt:3},snap)).toEqual({kind:'none'})
    expect(repeatDoseContext(cup,{...snap,records:[observation,{...observation,id:'conflicting',measurement:{...measurement,actualDryDose:mass(54)}}]})).toMatchObject({kind:'conflict',doses:[54,55]})
  })
})

it('mixed V1 and V2 dose reports conflict without silently borrowing a TDS reading',()=>{
  const legacy={...observation,id:'tds',measurement:{version:1,readings:[{source:'manual',instrument:'other-refractometer',tdsPercent:1.73,recordedAtMs:300002}],selectedReadingIndex:0,actualDryDose:mass(57)}}
  const snap={records:[legacy,observation],staged:new Map()}
  expect(repeatDoseContext(cup,snap)).toMatchObject({kind:'conflict',doses:[55,57]})
  expect(planDosesComparable(snap,cup)).toBe(false)
  expect(calculateCupExtraction(legacy.measurement)).toBeNull()
  expect(calculateCupExtraction(observation.measurement)).toBeNull()
})
