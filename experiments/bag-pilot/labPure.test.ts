import { describe, expect, it } from 'vitest'
import { cupAnchorKey, savedCupEventId, savedCupOperationId } from '../bag-recovery/bagRecovery'
import { buildBagCopy, deriveView, mergeBagCopy, type LabSnapshot, type LabCup, type LabLedger } from './labPure'

const cup=(id:string,bagId:string,doseMg:number|null):LabCup=>{
  const anchor={cupId:id,createdAt:1,startedAt:1}
  return { key:cupAnchorKey(anchor),anchor,bagId,portionId:null,doseMg,doseSource:doseMg===null?'unknown':'user-confirmed',savedAt:2 }
}
const ledger=(c:LabCup,mass:number):LabLedger=>({
  bagId:c.bagId,beanId:c.bagId,initialMg:mass,
  events:[{id:savedCupEventId(c.anchor),kind:'saved-cup',portionId:null,doseMg:c.doseMg}],
})
const a=cup('a','bag-1',12000),b=cup('b','bag-2',null)
const A=ledger(a,100000), B=ledger(b,60000)
const snapshot:LabSnapshot={
  ledgers:[A,B],cups:[a,b],
  operations:[{operationId:savedCupOperationId(b.bagId,b.anchor),kind:'saved-cup',bagId:b.bagId,status:'pending',createdAt:1,payload:'unknown',anchor:b.anchor}],
}
describe('two bag stand pure boundaries',()=>{
  it('scopes cups and operations, preserves unknown rather than leaking between bags',()=>{
    const va=deriveView(snapshot,'bag-1'), vb=deriveView(snapshot,'bag-2')
    expect(va.inventory?.remainingMg).toBe(88000)
    expect(va.cups.map(row=>row.cup.key)).toEqual([a.key])
    expect(va.operations).toEqual([])
    expect(vb.inventory?.remainingMg).toBeNull()
    expect(vb.cups.map(row=>row.cup.key)).toEqual([b.key])
    expect(vb.operations).toHaveLength(1)
    expect(vb.pendingInFlight).toEqual([])
  })
  it('merges only explicit matching bag prefixes, never copies A into B',()=>{
    const copy=buildBagCopy(A,[a],3)
    expect(mergeBagCopy({ledger:B,cups:[b]},copy,'bag-2')).toMatchObject({ok:false,reason:'wrong-bag'})
    const merged=mergeBagCopy({ledger:{...A,events:[]},cups:[]},copy,'bag-1')
    expect(merged).toMatchObject({ok:true,ledger:A,addedEvents:1,addedCups:1})
    expect(mergeBagCopy({ledger:A,cups:[a]},copy,'bag-1')).toMatchObject({ok:true,changed:false})
  })
})
