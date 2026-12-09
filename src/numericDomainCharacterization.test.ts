import { describe, expect, it } from 'vitest'
import { assertRecordCollections, isEditableSession } from './recordAdmission'
const lot = {id:'lot',name:'Lot',assessmentVersion:2,quality:{flavor:7,aroma:null},cups:{sweetness:[null,false,true,null,null],uniformity:Array(5).fill(null),clean:Array(5).fill(null)},defects:[],defectsReviewed:false}
const row=(form:'sca'|'coe',patch:Record<string,unknown>)=>({id:'cup',title:'Cup',form,createdAt:100,updatedAt:110,lots:[{...lot,...patch}]})
const defect=(intensity:number,cups:number)=>({id:'defect',type:'fault',intensity,cups})
describe('form-specific numeric admission (local application contract)',()=>{
  it.each([
    row('sca',{quality:{flavor:6,aroma:10,clean:0,body:7.25}}),
    row('coe',{quality:{clean:0,flavor:7.5,mouthfeel:10,body:7.25}}),
    row('sca',{assessmentVersion:undefined,quality:{flavor:7},future:{opaque:[1,2]}}),
    row('sca',{quality:{aroma:null,flavor:7.25}}),
    row('coe',{quality:{sweet:0,flavor:null}}),
    row('sca',{defects:[defect(1,1),{...defect(3,5),id:'other'}]})
  ])('accepts valid data without changing bytes: %j',session=>{
    const before=JSON.stringify(session)
    expect(isEditableSession(session)).toBe(true)
    expect(()=>assertRecordCollections({sessions:[session]})).not.toThrow()
    expect(JSON.stringify(session)).toBe(before)
  })
  it.each([
    row('sca',{quality:{flavor:11}}),
    row('sca',{quality:{flavor:5.75}}),
    row('sca',{quality:{flavor:7.1}}),
    row('coe',{quality:{flavor:10.5}}),
    row('coe',{quality:{flavor:-0.5}}),
    row('coe',{quality:{flavor:7.25}}),
    ...[defect(-2,1),defect(0,1),defect(4,1),defect(1.5,1),defect(2,0),defect(2,6),defect(2,1.5)].map(d=>row('sca',{defects:[d]}))
  ])('refuses incompatible score or defect without coercion: %j',session=>{
    const before=JSON.stringify(session)
    expect(isEditableSession(session)).toBe(false)
    expect(()=>assertRecordCollections({sessions:[session]})).toThrow(/Несовместимые данные/)
    expect(JSON.stringify(session)).toBe(before)
  })
})
