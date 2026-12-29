import { expect, it, vi } from 'vitest'
import { activeHostedRooms, activeGuestRooms, markRoomEnded, type LobbyView } from './roomClient'
import { collectRoomReports, roomReportKey, saveRoomReport, readRoomReportNames } from './roomReportArchive'

import { applyPersonalRestore, collectPersonalBackup, localPersonalState, planPersonalRestore, readPersonalBackup } from '../backupPersonal'
import { prepareLocalBackupDownload } from '../backup'
import { emptyData } from '../sync/merge'
import { emptyProfile } from '../grinders/profile'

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


it('lists only valid unended local guest seats without writing or creating a credential', () => {
  const {rows,storage}=fixture()
  vi.stubGlobal('localStorage',storage)
  try {
    const guest = 'a'.repeat(32), host = 'c'.repeat(32), cancelled='d'.repeat(32), expired='e'.repeat(32), invalid='f'.repeat(32)
    for (const id of [guest,cancelled,expired]) storage.setItem('bm-room-session:'+id,JSON.stringify({kind:'guest',key:'b'.repeat(32)}))
    storage.setItem('bm-room-session:'+host,JSON.stringify({kind:'host',key:'b'.repeat(32)}))
    storage.setItem('bm-room-session:'+invalid,'malformed')
    markRoomEnded(cancelled,'cancelled')
    markRoomEnded(expired,'expired')
    const original=JSON.stringify([...rows])
    expect(activeGuestRooms()).toEqual([guest])
    expect(JSON.stringify([...rows])).toBe(original)
    // Imported report alone is not evidence of local closure.
    saveRoomReport(guest,view,storage,100)
    expect(activeGuestRooms()).toEqual([guest])
    markRoomEnded(guest,'archived')
    expect(activeGuestRooms()).toEqual([])
  } finally { vi.unstubAllGlobals() }
})

it('retires only the unsubmitted invitation without archiving a report or removing the seat', () => {
  const {storage,rows} = fixture()
  vi.stubGlobal('localStorage',storage)
  try {
    const other = 'b'.repeat(32)
    const seat = JSON.stringify({kind:'guest',key:'c'.repeat(32)})
    for (const room of [id,other]) storage.setItem('bm-room-session:'+room,seat)
    storage.setItem('bm-room-draft:'+id,'unchanged')
    markRoomEnded(id,'unsubmitted')
    markRoomEnded(id,'unsubmitted')
    expect(activeGuestRooms()).toEqual([other])
    expect(rows.get('bm-room-session:'+id)).toBe(seat)
    expect(rows.get('bm-room-draft:'+id)).toBe('unchanged')
    expect(collectRoomReports(storage).reports).toEqual([])
  } finally { vi.unstubAllGlobals() }
})

it('retains only the authorized revealed roster locally and keeps personal backup and report bytes anonymous', () => {
  const {rows,storage} = fixture()
  const names = [{number:1,name:'Ведущий тест',submitted:true},{number:2,name:'Гость тест',submitted:true}]
  const named = {...view,revealedRoster:names}
  expect(saveRoomReport(id,{...named,revealed:false},storage,100)).toBeNull()
  expect(saveRoomReport(id,{...named,results:undefined},storage,100)).toBeNull()
  expect(rows.size).toBe(0)
  const report = saveRoomReport(id,named,storage,100)!
  expect(readRoomReportNames(report,storage)).toEqual(names)
  expect(report.report).not.toMatch(/Ведущий тест|Гость тест/)
  const anonymous = fixture()
  saveRoomReport(id,view,anonymous.storage,100)
  expect(storage.getItem(roomReportKey(id))).toBe(anonymous.storage.getItem(roomReportKey(id)))
  const backup = collectPersonalBackup(storage)
  expect(backup.roomReports).toEqual([report])
  expect(JSON.stringify(backup)).not.toMatch(/Ведущий тест|Гость тест/)
  expect(saveRoomReport(id,named,storage,200)).toEqual(report)
  expect(readRoomReportNames({...report,savedAt:101},storage)).toEqual([])
  vi.stubGlobal('localStorage',storage)
  try {
    const file = prepareLocalBackupDownload(emptyData(),emptyProfile(),'2026-12-29T00:00:00.000Z')
    expect(file.text).not.toMatch(/Ведущий тест|Гость тест/)
    const personal = readPersonalBackup(JSON.parse(file.text).personal)!
    const target = fixture()
    const plan = planPersonalRestore(personal,localPersonalState(collectPersonalBackup(target.storage)),emptyData())
    expect(applyPersonalRestore(plan,target.storage)).toEqual({written:[roomReportKey(id)],failed:[]})
    expect(collectRoomReports(target.storage).reports).toEqual([report])
    expect(readRoomReportNames(report,target.storage)).toEqual([])
    expect(target.rows.size).toBe(1)
  } finally { vi.unstubAllGlobals() }
  const namesKey = [...rows.keys()].find(key => key !== roomReportKey(id))!
  const originalNames = rows.get(namesKey)!
  for (const malformed of [undefined,null,{},'', 'different witness']) {
    rows.set(namesKey,JSON.stringify({...JSON.parse(originalNames),witness:malformed}))
    expect(readRoomReportNames(report,storage)).toEqual([])
  }
  rows.set(namesKey,'{broken')
  expect(readRoomReportNames(report,storage)).toEqual([])
  rows.set(namesKey,originalNames)
  expect(readRoomReportNames(report,storage)).toEqual(names)
  // A replaced report with the same room ID and timestamp is still different.
  const altered = {...report,report:report.report.replace('среднее: 85','среднее: 93')}
  expect(altered.report).not.toBe(report.report)
  storage.setItem(roomReportKey(id),JSON.stringify(altered))
  expect(readRoomReportNames(altered,storage)).toEqual([])
  storage.setItem(roomReportKey(id),JSON.stringify(report))
  expect(readRoomReportNames(report,storage)).toEqual(names)
  rows.delete(roomReportKey(id))
  expect(readRoomReportNames(report,storage)).toEqual([])
  storage.setItem(roomReportKey(id),JSON.stringify({...report,savedAt:101}))
  expect(readRoomReportNames({...report,savedAt:101},storage)).toEqual([])
})

it('does not fabricate missing legacy names or overwrite a conflicting confirmed roster', () => {
  const {storage} = fixture()
  const report = saveRoomReport(id,view,storage,100)!
  expect(readRoomReportNames(report,storage)).toEqual([])
  const named = {...view,revealedRoster:[{number:1,name:null,submitted:true},{number:2,name:'Гость тест',submitted:true}]}
  saveRoomReport(id,named,storage,200)
  expect(readRoomReportNames(report,storage)).toEqual([{number:2,name:'Гость тест',submitted:true}])
  expect(() => saveRoomReport(id,{...named,revealedRoster:[{number:1,name:null,submitted:true},{number:2,name:'Другое имя',submitted:true}]},storage,300)).toThrow()
  expect(readRoomReportNames(report,storage)).toEqual([{number:2,name:'Гость тест',submitted:true}])
})
