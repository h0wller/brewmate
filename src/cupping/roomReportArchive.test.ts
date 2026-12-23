import { expect, it, vi } from 'vitest'
import { activeHostedRooms, markRoomEnded, type LobbyView } from './roomClient'
import { collectRoomReports, roomReportKey, saveRoomReport } from './roomReportArchive'

const id = 'a'.repeat(32)
const view:LobbyView = {
  phase:'running',method:'sca-104-2024',lots:['Кения'],joined:2,target:2,clock:null,revealed:true,
  results:[{name:'Кения',mean:85,count:2,spread:2}],
  participantResults:[{number:1,count:1,mean:84}],
}
function fixture() {
  const rows = new Map<string,string>()
  const storage = {
    get length() { return rows.size },
    key:(i:number) => [...rows.keys()][i] ?? null,
    getItem:(key:string) => rows.get(key) ?? null,
    setItem:(key:string,value:string) => { rows.set(key,value) },
  }
  return {rows,storage}
}
it('archives only revealed aggregates, keeps identity on retries, and has no shared-array overwrite', () => {
  const {rows,storage} = fixture()
  expect(saveRoomReport(id,{...view,revealed:false},storage,100)).toBeNull()
  expect(saveRoomReport(id,{...view,results:undefined},storage,100)).toBeNull()
  expect(rows.size).toBe(0)
  const report = saveRoomReport(id,view,storage,100)
  expect(report?.report).toContain('среднее: 85')
  expect(report).not.toHaveProperty('participantResults')
  expect(saveRoomReport(id,view,storage,200)).toEqual(report)
  saveRoomReport('b'.repeat(32),view,storage,300)
  expect(collectRoomReports(storage)).toMatchObject({reports:[{savedAt:300},{savedAt:100}],invalid:0})
})
it('refuses to overwrite malformed or conflicting reports, and propagates write failures', () => {
  const {storage} = fixture()
  storage.setItem(roomReportKey(id),'original broken bytes')
  expect(() => saveRoomReport(id,view,storage,100)).toThrow()
  expect(storage.getItem(roomReportKey(id))).toBe('original broken bytes')
  expect(collectRoomReports(storage).invalid).toBe(1)
  expect(() => saveRoomReport('b'.repeat(32),view,{...storage,setItem:()=>{throw new Error('quota')}},100)).toThrow('quota')
  const other = 'c'.repeat(32)
  saveRoomReport(other,view,storage,100)
  const before = storage.getItem(roomReportKey(other))
  expect(() => saveRoomReport(other,{...view,results:[{name:'Кения',mean:90,count:2,spread:2}]},storage,200)).toThrow()
  expect(storage.getItem(roomReportKey(other))).toBe(before)
})

it('an imported report with the same room ID does not imply the hosted room was archived', () => {
  const {storage} = fixture()
  vi.stubGlobal('localStorage',storage)
  try {
    storage.setItem('bm-room-active-host',JSON.stringify({id,until:Date.now()+60_000,lots:['Кения']}))
    storage.setItem('bm-room-session:'+id,JSON.stringify({kind:'host',key:'b'.repeat(32)}))
    saveRoomReport(id,view,storage,100)
    expect(activeHostedRooms().map(room => room.id)).toEqual([id])
    expect(() => saveRoomReport(id,{...view,results:[{name:'Кения',mean:90,count:2,spread:2}]},storage,200)).toThrow()
    expect(activeHostedRooms().map(room => room.id)).toEqual([id])
    markRoomEnded(id,'archived')
    expect(activeHostedRooms()).toEqual([])
    storage.setItem(roomReportKey(id),'damaged report')
    expect(activeHostedRooms().map(room => room.id)).toEqual([id])
  } finally { vi.unstubAllGlobals() }
})
