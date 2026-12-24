import { afterEach,expect,it,vi } from 'vitest'
import { appliedBaselineChanged,captureJournalSnapshot,prepareFreshBackup } from './journalSnapshot'
import { emptyData } from './sync/merge'
const cup={id:'a',title:'A',method:'v60',doseG:15,waterG:250,tempC:93,steps:[],startedAt:1,createdAt:1,durationS:120}
const logKey='brewmate.logs.v1'
function seeded(data:Record<string,string>) { const store=new Map(Object.entries(data));vi.stubGlobal('localStorage',{getItem:(k:string)=>store.get(k)??null,setItem:(k:string,v:string)=>store.set(k,v)});return store }
afterEach(()=>vi.unstubAllGlobals())
it('reads current sections and detects all later changes before local apply',()=>{const store=seeded({[logKey]:JSON.stringify([cup])});const snap=captureJournalSnapshot(()=>{});expect(snap.data.logs).toEqual([cup]);expect(appliedBaselineChanged(snap.baseline)).toBe(false);store.set(logKey,JSON.stringify([cup,{...cup,id:'b'}]));expect(appliedBaselineChanged(snap.baseline)).toBe(true)})
it.each(['brewmate.cupping.v1','brewmate.grindchecks.v1','brewmate.photo-grind-profiles.v1','brewmate.dial-in-profiles.v1','brewmate.recipes.v1'])('fails closed for unreadable %s rather than exporting empty data',key=>{const store=seeded({[key]:'{bad'});expect(()=>captureJournalSnapshot(()=>{})).toThrow();expect(()=>prepareFreshBackup(emptyData(),{calibration:{}})).toThrow();expect(store.get(key)).toBe('{bad')})
it('keeps exact corrupt journal recovery bytes',()=>{const store=seeded({[logKey]:'{bad'});const copy=prepareFreshBackup(emptyData(),{calibration:{}});expect(copy.recovery).toBe(true);expect(copy.text).toBe('{bad');expect(store.get(logKey)).toBe('{bad')})

const bottleKey='brewmate.water-concentrates.v1'
const legacyBottle={id:'legacy',name:'Legacy invalid',axis:'gh',basis:'mass',salt:'CaCl2-2H2O',massG:10,finalG:10}
const legacyRaw=JSON.stringify([legacyBottle],null,2)+'\n'
it('retains the exact previously accepted impossible concentrate as a separate recovery file',()=>{
  const store=seeded({[logKey]:JSON.stringify([cup]),[bottleKey]:legacyRaw,'brewmate.sync.v1':'SECRET_SENTINEL'})
  const file=prepareFreshBackup(emptyData(),{calibration:{}})
  expect(file.recovery).toBe(true);expect(file.filename).toMatch(/concentrates-recovery.*\.txt$/)
  expect(file.notice).toContain('не полная резервная копия');expect(file.text).toBe(legacyRaw)
  expect(store.get(bottleKey)).toBe(legacyRaw)
  const remaining=prepareFreshBackup({...emptyData(),logs:[cup]},{calibration:{}},true)
  expect(remaining.recovery).toBe(false);expect(remaining.notice).toContain('концентраты')
  expect(JSON.parse(remaining.text).waterConcentrates).toBeUndefined();expect(JSON.parse(remaining.text).logs).toHaveLength(1)
  expect(remaining.text).not.toContain('SECRET_SENTINEL');expect(store.get(bottleKey)).toBe(legacyRaw)
})
it('protected journal exact recovery still has priority when both sections are unreadable',()=>{
  const store=seeded({[logKey]:'{bad',[bottleKey]:legacyRaw});const file=prepareFreshBackup(emptyData(),{calibration:{}})
  expect(file.recovery).toBe(true);expect(file.text).toBe('{bad');expect(store.get(bottleKey)).toBe(legacyRaw)
})
it.each(['{malformed','[]\n'])('rejects detected late bottle changes during export, preserving latest raw %s',late=>{
  const store=seeded({[bottleKey]:legacyRaw});const originalGet=localStorage.getItem;let reads=0
  localStorage.getItem=(key:string)=>{if(key===bottleKey && ++reads===2)store.set(bottleKey,late);return originalGet(key)}
  expect(()=>prepareFreshBackup(emptyData(),{calibration:{}})).toThrow(/изменил/)
  expect(store.get(bottleKey)).toBe(late)
})
it('refuses full backup when the bottle key cannot be read, rather than producing a misleading file',()=>{
  seeded({[bottleKey]:legacyRaw});const get=localStorage.getItem
  localStorage.getItem=(key:string)=>{if(key===bottleKey)throw new Error('inaccessible');return get(key)}
  expect(()=>prepareFreshBackup(emptyData(),{calibration:{}})).toThrow(/Полная копия не создана/)
  const partial=prepareFreshBackup(emptyData(),{calibration:{}},true)
  expect(partial.recovery).toBe(false);expect(partial.notice).toContain('концентраты не включены')
})
it('rejects late change to valid bottle raw before returning a full backup',()=>{
  const raw=JSON.stringify([{...legacyBottle,massG:1,finalG:1000}]);const store=seeded({[bottleKey]:raw});const originalGet=localStorage.getItem;let reads=0
  localStorage.getItem=(key:string)=>{if(key===bottleKey && ++reads===2)store.set(bottleKey,legacyRaw);return originalGet(key)}
  expect(()=>prepareFreshBackup(emptyData(),{calibration:{}})).toThrow(/изменил/)
  expect(store.get(bottleKey)).toBe(legacyRaw)
})
