import { afterEach, describe, expect, it, vi } from 'vitest'
import { readSyncConfigWitness, requireSyncTarget, sameSyncTarget, stampSyncConfig } from './sync'

const config={url:'https://synthetic.example',anonKey:'synthetic-key',code:'BM-SYNTHETIC',lastSyncAt:'2026-01-01T00:00:00.000Z',future:{keep:true}}
const key='brewmate.sync.v1'
const timestamp='2026-12-24T00:00:00.000Z'
function storage(initial:string|null){
  let raw=initial
  const get=vi.fn((k:string)=>k===key?raw:null)
  const set=vi.fn((k:string,v:string)=>{if(k===key)raw=v})
  vi.stubGlobal('localStorage',{getItem:get,setItem:set})
  return {get,set,raw:()=>raw,external:(value:string|null)=>{raw=value}}
}
afterEach(()=>vi.unstubAllGlobals())

describe('manual sync connection witness',()=>{
  it('captures exact bytes once and distinguishes tuple identity from timestamp and extra metadata',()=>{
    const initial=JSON.stringify(config,null,2)
    const s=storage(initial)
    expect(requireSyncTarget(config)).toEqual({raw:initial,config})
    expect(s.get).toHaveBeenCalledTimes(1)
    expect(sameSyncTarget(config,{...config,lastSyncAt:timestamp})).toBe(true)
    for(const field of ['url','anonKey','code'] as const){
      expect(sameSyncTarget(config,{...config,[field]:'changed'})).toBe(false)
    }
  })
  it.each(['url','anonKey','code'] as const)('rejects a changed %s before the old target can be used',field=>{
    const newer={...config,[field]:'changed'}
    const s=storage(JSON.stringify(newer))
    expect(()=>requireSyncTarget(config)).toThrow('Настройки подключения изменились')
    expect(s.set).not.toHaveBeenCalled()
  })
  it.each([null,'{bad json','{"url":"x","anonKey":"y"}','null'])('fails closed for missing or invalid config %s',raw=>{
    const s=storage(raw)
    expect(readSyncConfigWitness()).toBeNull()
    expect(()=>requireSyncTarget(config)).toThrow('Настройки подключения изменились')
    expect(s.set).not.toHaveBeenCalled()
  })
  it('stamps unchanged bytes and keeps unknown fields',()=>{
    const s=storage(JSON.stringify(config,null,2))
    const witness=requireSyncTarget(config)
    expect(stampSyncConfig(witness,timestamp)).toEqual({status:'saved',config:{...config,lastSyncAt:timestamp}})
    expect(s.set).toHaveBeenCalledTimes(1)
    expect(JSON.parse(s.raw()!)).toEqual({...config,lastSyncAt:timestamp})
  })
  it.each([
    {...config,lastSyncAt:'2026-12-25T00:00:00.000Z'},
    {...config,code:'BM-OTHER'},
    {...config,future:{keep:false}},
    null,
  ])('does not stamp a changed exact witness even for the same tuple',other=>{
    const s=storage(JSON.stringify(config))
    const witness=requireSyncTarget(config)
    const changed=other===null?null:JSON.stringify(other,null,2)
    s.external(changed)
    expect(stampSyncConfig(witness,timestamp)).toEqual({status:'preserved',config:other})
    expect(s.raw()).toBe(changed)
    expect(s.set).not.toHaveBeenCalled()
  })
  it('reports stamp failure, leaves prior bytes intact',()=>{
    const initial=JSON.stringify(config)
    const s=storage(initial)
    const witness=requireSyncTarget(config)
    s.set.mockImplementation(()=>{throw new Error('QuotaExceededError')})
    expect(stampSyncConfig(witness,timestamp)).toEqual({status:'failed',config})
    expect(s.raw()).toBe(initial)
  })
})
