import {expect,it,vi} from 'vitest'
import {parseOutcomeBackupJson} from '../../src/brewlog/backupTemperatureOutcomes'
import {parseBagBackup,planBagRestore,wrapBagBackup} from '../../src/bagBackup'

const app='brewmate-measurements-backup'
const open={kind:'open',bag:'one',bean:'lot',initialMg:200000}
const cup={id:'c',beanId:'lot',startedAt:10,createdAt:20}
const ledger=JSON.stringify([open,{kind:'confirm',bag:'one',revision:0,cup,actualMg:14000}])
const core={app:'brewmate',version:1,logs:[cup],recipes:[{id:'r',title:'V60'}],deleted:{old:11},
  extractionRecords:[{id:'m',version:1,logId:'c',cupAnchor:{startedAt:10,createdAt:20},measurement:{version:9,opaque:[4]}}]}
const wire=JSON.stringify({app,version:1,data:core},null,2)
const text=wrapBagBackup(wire,ledger)
it('old reader refuses the envelope, inner wire and deletion markers stay exact',()=>{
  expect(()=>parseOutcomeBackupJson(text)).toThrow()
  expect(JSON.parse(text).wire).toBe(wire)
  expect(parseBagBackup(text)).toEqual({core,ledger})
  expect(parseBagBackup(wire)).toEqual({core,ledger:null})
  const deleted={...core,logs:[],deleted:{c:30}}
  expect(parseBagBackup(wrapBagBackup(JSON.stringify(deleted),ledger))).toEqual({core:deleted,ledger})
})
it('rejects reused ID, duplicate keys, hidden ledger, unknown and nested envelopes',()=>{
  for(const value of [wire.replace('"startedAt": 10','"startedAt": 11'),text,'{}',wire.replace('"app":','"app":"bad","app":')]){
    expect(()=>parseBagBackup(wrapBagBackup(value,ledger))).toThrow()
  }
  expect(()=>parseBagBackup(JSON.stringify({app,version:1,data:core,bagLedgers:[]}))).toThrow()
  expect(()=>parseBagBackup(text.replace('"version":4','"version":4,"version":4'))).toThrow(/дублирующиеся/)
  expect(()=>parseBagBackup(text.replace('14000','14000.00000000000001'))).toThrow()
})
it('another writer committing the identical incoming bytes before commit is never rolled back',()=>{
  const before=JSON.stringify([open])
  const io={getItem:vi.fn().mockReturnValue(before),setItem:vi.fn(),removeItem:vi.fn()}
  vi.stubGlobal('localStorage',io)
  try{
    const commit=planBagRestore(before,ledger)
    io.getItem.mockReturnValue(ledger)
    expect(commit?.()).toBe(false)
    expect(io.setItem).not.toHaveBeenCalled()
    expect(io.removeItem).not.toHaveBeenCalled()
  }finally{vi.unstubAllGlobals()}
})
