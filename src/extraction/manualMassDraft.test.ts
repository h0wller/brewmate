import {describe,expect,it} from 'vitest'
import {emptyManualDraft,manualObservationFromDraft} from './manualDraft'
const draft={...emptyManualDraft(),dryDose:'55',beverageMass:'900'}
describe('manual observation form with no TDS',()=>{
  it('records only the exact reported masses; dose alone is valid',()=>{
    expect(manualObservationFromDraft(draft,2)).toEqual({version:2,actualDryDose:{grams:55,source:'user_reported',recordedAtMs:2},beverageMass:{grams:900,source:'user_reported',recordedAtMs:2}})
    expect(manualObservationFromDraft({...draft,dryDose:'55,2',beverageMass:''},2)).toEqual({version:2,actualDryDose:{grams:55.2,source:'user_reported',recordedAtMs:2}})
  })
  it.each(['0','-1','1e2','bad','31'])('never falls back to mass-only for invalid nonblank TDS %s', tds=>{
    expect(manualObservationFromDraft({...draft,readings:[{tds,temperature:''}]},2)).toBeNull()
  })
  it.each(['','0','-2','NaN','55g'])('requires a valid explicitly supplied dose %s',dryDose=>{
    expect(manualObservationFromDraft({...draft,dryDose},2)).toBeNull()
  })
  it('rejects invalid optional beverage mass and unsupported reading shapes',()=>{
    expect(manualObservationFromDraft({...draft,beverageMass:'-1'},2)).toBeNull()
    expect(manualObservationFromDraft({...draft,readings:[{tds:'',temperature:'20'}]},2)).toBeNull()
    expect(manualObservationFromDraft({...draft,readings:[]},2)).toBeNull()
    expect(manualObservationFromDraft({...draft,readings:[{tds:'',temperature:''},{tds:'1.2',temperature:''}]},2)).toBeNull()
  })
  it('keeps an ordinary valid TDS observation in V1',()=>{
    expect(manualObservationFromDraft({...draft,readings:[{tds:'1,73',temperature:''}]},2)).toMatchObject({version:1,readings:[{tdsPercent:1.73}],actualDryDose:{grams:55},beverageMass:{grams:900}})
  })
})
