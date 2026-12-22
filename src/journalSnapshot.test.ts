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
