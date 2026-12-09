import { describe, expect, it, vi } from 'vitest'
import { syncWithStore, type SyncWrite } from './sync'
import { emptyData } from './merge'
import type { GrindCheck } from '../grind/store'
const first:GrindCheck={id:'first',at:100,createdAt:100,updatedAt:110,setting:12,size:'medium',d10:400,d50:600,d90:900,n:300,source:'photo'}
const remote=(data:unknown,updatedAt='2026-01-01T00:00:00Z')=>({data,updatedAt})
const future={...first,future:{version:99,evidence:[1,2]}}
describe('actual CAS outgoing grind admission; no network',()=>{
  it('preserves opaque remote evidence or refuses before UPDATE',async()=>{
    const update=vi.fn(async (_row:SyncWrite)=>({updated:true}))
    try {await syncWithStore('synthetic',emptyData(),{read:async()=>remote({grindChecks:[future]}),update,insert:async()=>({inserted:false})})}
    catch(error){console.log('QA_OUTGOING_REFUSED',String(error));expect(update).not.toHaveBeenCalled();return}
    const data=update.mock.calls[0][0].data
    console.log('QA_OUTGOING_OPAQUE',JSON.stringify(data.grindChecks))
    expect(data.grindChecks).toEqual([future])
  })
  it('never silently replaces an unsupported remote sibling',async()=>{
    const unsupported={id:'future',version:99,evidence:[1,2]}
    const update=vi.fn(async (_row:SyncWrite)=>({updated:true}))
    try {await syncWithStore('synthetic',emptyData(),{read:async()=>remote({grindChecks:[first,unsupported]}),update,insert:async()=>({inserted:false})})}
    catch(error){console.log('QA_OUTGOING_REFUSED',String(error));expect(update).not.toHaveBeenCalled();return}
    const data=update.mock.calls[0][0].data
    console.log('QA_OUTGOING_SIBLING',JSON.stringify(data.grindChecks))
    expect(data.grindChecks).toEqual(expect.arrayContaining([first,unsupported]))
  })
  it('checks newly incompatible source on CAS retry, before another lossy write',async()=>{
    const read=vi.fn().mockResolvedValueOnce(remote({grindChecks:[first]})).mockResolvedValueOnce(remote({grindChecks:{version:99,evidence:[1,2]}},'2026-01-01T00:00:00.001Z'))
    const update=vi.fn(async (_row:SyncWrite)=>({updated:true})).mockResolvedValueOnce({updated:false,error:{message:'SYNC_CAS_CONFLICT'}})
    try {await syncWithStore('synthetic',emptyData(),{read,update,insert:async()=>({inserted:false})})}
    catch(error){console.log('QA_OUTGOING_RETRY_REFUSED',String(error));expect(update).toHaveBeenCalledTimes(1);return}
    console.log('QA_OUTGOING_RETRY',JSON.stringify(update.mock.calls.map(([row])=>row.data.grindChecks)))
    expect(update).toHaveBeenCalledTimes(1)
  })
  it('preserves ordinary legacy measurement, with canonical timestamps allowed',async()=>{
    const {createdAt,updatedAt,...legacy}=first
    const update=vi.fn(async (_row:SyncWrite)=>({updated:true}))
    await syncWithStore('synthetic',emptyData(),{read:async()=>remote({grindChecks:[legacy]}),update,insert:async()=>({inserted:false})})
    expect(update).toHaveBeenCalledTimes(1)
    expect(update.mock.calls[0][0].data.grindChecks).toEqual([expect.objectContaining(legacy)])
  })
})
