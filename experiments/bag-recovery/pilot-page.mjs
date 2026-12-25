import * as p from './bagCupPilot.ts'
import * as d from './bagRecovery.ts'
import { replayBagInventory } from '../../src/beans/bagInventory'
const withDb=async fn=>{const db=await p.openPilotDb();try{return await fn(db)}finally{db.close()}}
window.pilot={
  input:(bagId='a',doseMg=12000,anchor={cupId:'synthetic-cup',createdAt:1000,startedAt:900})=>({
    bagId,anchor,doseMg,doseSource:doseMg===null?'unknown':'actual-dry-dose',operationId:d.savedCupOperationId(bagId,anchor),
  }),
  seed:(bagId='a',mass=100000)=>withDb(db=>p.seedPilotBag(db,bagId,mass)),
  save:(input,fault)=>withDb(db=>p.savePilotCup(db,input,fault)),
  cancel:input=>withDb(db=>p.cancelPilotCup(db,input)),
  write:input=>withDb(db=>p.writePilotCup(db,input)),
  confirm:(input,doseMg,source='user-confirmed')=>withDb(db=>p.confirmPilotDose(db,input,doseMg,source)),
  unassigned:input=>withDb(db=>p.saveUnassignedCup(db,input)),
  state:()=>withDb(db=>p.readPilotState(db)),
  recover:input=>withDb(db=>d.recoverIntent(db,input.operationId)),
  begin:input=>withDb(db=>d.beginSavedCup(db,input)),
  historicalWrite:input=>withDb(db=>d.putConfirmedCup(db,d.confirmedCup(input))),
  markDeleted:input=>withDb(db=>d.markCupDeleted(db,d.cupAnchorKey(input.anchor),2000)),
  reconcile:(bagId,measuredMg)=>withDb(async db=>{
    const ledger=await d.readLedger(db,bagId)
    const expectedRemainingMg=ledger.remainingMg,expectedRevision=ledger.events.length
    const operationId=d.reconcileOperationId(bagId,expectedRemainingMg,measuredMg,expectedRevision)
    await d.beginReconcile(db,{operationId,bagId,expectedRemainingMg,expectedRevision,measuredMg})
    return d.recoverIntent(db,operationId)
  }),
  inventory:bagId=>withDb(async db=>{
    const ledger=await d.readLedger(db,bagId)
    return replayBagInventory({bagId,beanId:bagId,initialMg:ledger.initialMg},ledger.events)
  }),
}
