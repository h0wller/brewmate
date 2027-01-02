import { afterEach,expect,it,vi } from 'vitest'
import { appliedBaselineChanged,captureJournalSnapshot,prepareFreshBackup } from './journalSnapshot'
import { emptyData } from './sync/merge'
import { parseBackupJson } from './backup'
const cup={id:'a',title:'A',method:'v60',doseG:15,waterG:250,tempC:93,steps:[],startedAt:1,createdAt:1,durationS:120}
const logKey='brewmate.logs.v1'
function seeded(data:Record<string,string>) {
  const store=new Map(Object.entries(data))
  vi.stubGlobal('localStorage',{
    get length(){return store.size},
    key:(index:number)=>[...store.keys()][index]??null,
    getItem:(k:string)=>store.get(k)??null,
    setItem:(k:string,v:string)=>store.set(k,v),
  })
  return store
}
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
it.each([logKey,'brewmate.extraction-records.v1'])('preserves the already-labelled emergency backup when %s is unreadable alongside a refused concentrate',key=>{
  const persisted=JSON.stringify([cup]);const storedDeleted=JSON.stringify({deletedCup:20})
  const store=seeded({[logKey]:persisted,[bottleKey]:legacyRaw,'brewmate.deleted.v1':storedDeleted,'brewmate.sync.v1':'SECRET_SENTINEL'})
  const get=localStorage.getItem;let failures=0
  localStorage.getItem=(k:string)=>{if(k===key){failures++;throw new Error('inaccessible')}return get(k)}
  const file=prepareFreshBackup({...emptyData(),logs:[cup],deleted:{uncommitted:30}},{calibration:{}})
  expect(file.recovery).toBe(false);expect(file.filename).toMatch(/brewmate-memory-.*\.json$/)
  expect(file.notice).toContain(key===logKey?'полнота копии не подтверждена':'хранилище измерений недоступно для чтения')
  expect(file.notice).toContain('концентраты не включены');expect(file.notice).toContain('в разделе воды отдельно')
  const payload=JSON.parse(file.text);expect(payload.logs).toEqual([expect.objectContaining({id:cup.id,title:cup.title})]);expect(payload.deleted).toEqual({deletedCup:20});expect(payload).not.toHaveProperty('waterConcentrates');expect(file.text).not.toContain('SECRET_SENTINEL')
  expect(failures).toBe(key===logKey?2:1);expect(store.get(logKey)).toBe(persisted);expect(store.get(bottleKey)).toBe(legacyRaw);expect(store.get('brewmate.deleted.v1')).toBe(storedDeleted)
})
it.each([false,true])('omitted invalid concentrate must not block emergency copy on late read failure (explicit memory=%s)',memoryOnly=>{
  const store=seeded({[logKey]:JSON.stringify([cup]),[bottleKey]:legacyRaw});const get=localStorage.getItem;let bottleReads=0
  localStorage.getItem=(k:string)=>{if(!memoryOnly&&k===logKey)throw new Error('journal inaccessible');if(k===bottleKey&&++bottleReads===2)throw new Error('late bottle read inaccessible');return get(k)}
  const file=prepareFreshBackup({...emptyData(),logs:[cup]},{calibration:{}},memoryOnly)
  expect(file.recovery).toBe(false);expect(file.notice).toContain('концентраты не включены');expect(JSON.parse(file.text).logs).toHaveLength(1);expect(JSON.parse(file.text)).not.toHaveProperty('waterConcentrates');expect(bottleReads).toBe(1);expect(store.get(bottleKey)).toBe(legacyRaw)
})
it.each([false,true])('late write after omitted invalid concentrate does not block emergency copy (explicit memory=%s)',memoryOnly=>{
  const store=seeded({[logKey]:JSON.stringify([cup]),[bottleKey]:legacyRaw});const get=localStorage.getItem;const late=legacyRaw+' ';let bottleReads=0
  localStorage.getItem=(k:string)=>{if(!memoryOnly&&k===logKey)throw new Error('journal inaccessible');if(k===bottleKey)bottleReads++;if(k==='brewmate.cva.103-104.v1'&&bottleReads)store.set(bottleKey,late);return get(k)}
  const file=prepareFreshBackup({...emptyData(),logs:[cup]},{calibration:{}},memoryOnly)
  expect(file.recovery).toBe(false);expect(file.notice).toContain('концентраты не включены');expect(JSON.parse(file.text).logs).toHaveLength(1);expect(JSON.parse(file.text)).not.toHaveProperty('waterConcentrates');expect(bottleReads).toBe(1);expect(store.get(bottleKey)).toBe(late)
})
it.each([false,true])('retains the witness when a valid concentrate is included in emergency copy (explicit memory=%s)',memoryOnly=>{
  const raw=JSON.stringify([{...legacyBottle,massG:1,finalG:1000}]);const store=seeded({[logKey]:JSON.stringify([cup]),[bottleKey]:raw});const get=localStorage.getItem;let reads=0
  localStorage.getItem=(k:string)=>{if(!memoryOnly&&k===logKey)throw new Error('journal inaccessible');if(k===bottleKey&&++reads===2)store.set(bottleKey,legacyRaw);return get(k)}
  expect(()=>prepareFreshBackup({...emptyData(),logs:[cup]},{calibration:{}},memoryOnly)).toThrow(/изменил/);expect(store.get(bottleKey)).toBe(legacyRaw)
})
it('emergency export retains any non-applied extraction recovery evidence alongside the healthy memory cup',()=>{
  const extractionKey='brewmate.extraction-records.v1';const extractionRaw='{unreadable extraction';const store=seeded({[logKey]:JSON.stringify([cup]),[bottleKey]:legacyRaw,[extractionKey]:extractionRaw});const get=localStorage.getItem
  localStorage.getItem=(k:string)=>{if(k===logKey)throw new Error('journal inaccessible');return get(k)}
  const file=prepareFreshBackup({...emptyData(),logs:[cup]},{calibration:{}})
  const payload=JSON.parse(file.text);expect(file.recovery).toBe(false);expect(file.filename).toMatch(/brewmate-measurements-.*\.json$/);expect(file.notice).toContain('полнота копии не подтверждена');expect(file.notice).toContain('Обычный импорт этой копии недоступен');expect(file.notice).toContain('концентраты не включены');expect(payload.data.logs).toHaveLength(1);expect(payload.data.rawExtractionRecordsRecovery).toBe(extractionRaw);expect(payload.data).not.toHaveProperty('waterConcentrates');expect(store.get(extractionKey)).toBe(extractionRaw);expect(store.get(bottleKey)).toBe(legacyRaw)
})

it.each(['unknown length','missing enumerated key'])('refuses a full backup on %s and keeps the explicitly incomplete memory cup',problem=>{
  const observationKey='brewmate.observation.v2.legacy'
  const raw=' {"version":2,"future":1e400} '
  const store=seeded({[logKey]:JSON.stringify([cup]),[observationKey]:raw})
  const before=[...store]
  if(problem==='unknown length')Object.defineProperty(localStorage,'length',{value:undefined})
  else localStorage.key=()=>null
  expect(()=>prepareFreshBackup(emptyData(),{calibration:{}})).toThrow(/Наблюдения Enso или журнал изменились/)
  const emergency=prepareFreshBackup({...emptyData(),logs:[cup]},{calibration:{}},true)
  expect(emergency.recovery).toBe(false)
  expect(emergency.filename).toMatch(/^brewmate-memory-/)
  expect(emergency.notice).toContain('Копия из памяти')
  expect(emergency.notice).toContain('Копия неполная: исходные байты наблюдений Enso прочитать не удалось')
  const payload=JSON.parse(emergency.text)
  expect(payload.logs).toEqual([cup])
  expect(payload).not.toHaveProperty('brewObservations')
  expect([...store]).toEqual(before)
})

it('fresh backup with complete enumeration preserves unknown observation bytes rather than omitting them',()=>{
  const observationKey='brewmate.observation.v2.legacy'
  const raw=' {"version":2,"future":1e400} '
  const store=seeded({[logKey]:JSON.stringify([cup]),[observationKey]:raw})
  const before=[...store]
  const file=prepareFreshBackup(emptyData(),{calibration:{}})
  expect(JSON.parse(file.text)).toMatchObject({app:'brewmate-measurements-backup',version:2,data:{
    logs:[cup],brewObservations:{version:1,active:[],archived:[],recovery:[{key:observationKey,raw}]},
  }})
  expect(file.notice).toContain('Обычный импорт недоступен')
  expect(()=>parseBackupJson(file.text)).toThrow(/ручного восстановления/)
  expect([...store]).toEqual(before)
})
