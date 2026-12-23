import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { loadSnapshot } from './snapshot'

const t = 1710000000000
const cup = { id: 'cup-a', beanId: 'bean-a', method: 'hario-switch', title: 'Synthetic switch', doseG: 12, waterG: 200, tempC: 92, finalG: 200, grind: { setting: '50 clicks' }, rating: 4, notes: 'Synthetic observation', steps: [], startedAt: t, createdAt: t+1000, updatedAt: t+1000, waterSnapshot: { name: 'Test water', unit: 'mass', ghMgKg: 60, alkalinityMgKg: 30 }, waterPlan: { name: 'Plan water', gh: 50 } }
const measurement = { version: 1, readings: [{ tdsPercent: 1.26, source: 'manual', instrument: 'difluid-r2', recordedAtMs:t+1001 }], selectedReadingIndex: 0, actualDryDose:{grams:12,source:'user_reported',recordedAtMs:t+1001}, beverageMass:{grams:170,source:'user_reported',recordedAtMs:t+1001,opaque:'DO_NOT_EXPOSE'} }
const observation = { version: 1, id:'obs-a', logId:cup.id, cupAnchor:{createdAt:cup.createdAt,startedAt:cup.startedAt}, measurement }
const backup = { app:'brewmate', version:1, exportedAt:'2026-01-01T00:00:00.000Z', beans:[{id:'bean-a',name:'Synthetic coffee',createdAt:t,updatedAt:t}], logs:[cup], recipes:[], sessions:[], deleted:{}, extractionRecords:[observation], sensitiveMarker:'DO_NOT_EXPOSE', personal:{notes:'DO_NOT_EXPOSE'}, rawCredentials:'DO_NOT_EXPOSE' }
const wrapper = (data: object) => JSON.stringify({app:'brewmate-measurements-backup',version:1,data})
const read = (data: object = backup) => loadSnapshot(wrapper(data))

test('measurement wrapper: actual EY uses reported masses; frozen water basis preserved', () => {
  const result = read().cup(cup.id,0,10)
  const row = result.measurements.items[0]
  assert.equal(row.status,'stored_observation')
  assert.ok(Math.abs((row.extraction?.yieldPercent ?? 0)-17.85) < 1e-10)
  assert.equal(row.beverageMass?.grams,170)
  assert.equal(result.cup.savedContext.selectedCupWater?.basis,'mg/kg')
  assert.equal(result.cup.savedContext.plannedWater?.basis,'mg/L')
  assert.equal(result.cup.savedContext.sourceKinds.doseG,'unknown')
  assert.ok(!JSON.stringify(result).includes('DO_NOT_EXPOSE'))
  assert.ok(!JSON.stringify(result).includes('finalG'))
  assert.ok(!JSON.stringify(result).includes('opaque'))
})
test('legacy plain copy, missing facts, no plan or curve substitution', () => {
  const { extractionRecords: _ignored, ...legacy } = backup
  assert.equal(loadSnapshot(JSON.stringify(legacy)).cup(cup.id,0,10).measurementState,'not_in_snapshot')
  const result = read({...backup, extractionRecords:[{...observation,measurement:{...measurement, actualDryDose:undefined,beverageMass:undefined}}]}).cup(cup.id,0,10)
  assert.equal(result.measurements.items[0].extraction,null)
})
test('deleted and reused cup identity: no stale observation exposed', () => {
  const removed = read({...backup,deleted:{[cup.id]:cup.updatedAt}})
  assert.equal(removed.listCups(0,10).total,0)
  assert.throws(()=>removed.cup(cup.id,0,10),/absent or deleted/)
  const recreated = read({...backup,logs:[{...cup,createdAt:t+9999}]})
  assert.equal(recreated.cup(cup.id,0,10).measurements.items[0].status,'unverified_cup_identity')
  assert.equal(recreated.cup(cup.id,0,10).measurements.items[0].tds,undefined)
  const unanchored = read({...backup,extractionRecords:[{...observation,cupAnchor:undefined}]})
  assert.equal(unanchored.cup(cup.id,0,10).measurements.items[0].status,'unverified_cup_identity')
})
test('incompatible and ambiguous input rejected before tools; unknown measurement not interpreted', () => {
  assert.throws(()=>loadSnapshot('{"app":"brewmate","app":"brewmate"}'))
  assert.throws(()=>read({...backup,version:2}))
  assert.throws(()=>read({...backup,logs:[cup,cup]}))
  assert.throws(()=>read({...backup,rawExtractionRecordsRecovery:'opaque'}))
  assert.throws(()=>read({...backup,deleted:{[cup.id]:null}}))
  const future = read({...backup,extractionRecords:[{...observation,measurement:{version:2,secret:'DO_NOT_EXPOSE'}}]})
  const result = future.cup(cup.id,0,10)
  assert.equal(result.measurements.items[0].status,'unsupported_measurement')
  assert.ok(!JSON.stringify(result).includes('DO_NOT_EXPOSE'))
})

test('real SDK subprocess: discover tools, read data, reject other file paths and writes; bytes unchanged', {timeout:20000}, async () => {
  const dir = await mkdtemp(join(tmpdir(),'bm-mcp-test-'))
  const file = join(dir,'test.json')
  const bytes = wrapper(backup)
  await writeFile(file,bytes)
  const root = fileURLToPath(new URL('.',import.meta.url))
  const client = new Client({name:'bm-mcp-smoke',version:'1.0.0'})
  const transport = new StdioClientTransport({command:process.execPath, args:['--import',join(root,'node_modules/tsx/dist/loader.mjs'),join(root,'server.ts'),file]})
  try {
    await client.connect(transport)
    const tools = (await client.listTools()).tools
    assert.deepEqual(tools.map(x=>x.name).sort(),['get_cup','list_beans','list_cups'])
    assert.ok(tools.every(tool=>tool.annotations?.readOnlyHint===true))
    const call = (name:string,args:Record<string,unknown>)=>client.callTool({name,arguments:args})
    const decoded = async (name:string,args:Record<string,unknown>)=>{
      const answer = await call(name,args)
      assert.notEqual(answer.isError,true)
      const content = answer.content?.[0]
      assert.equal(content?.type,'text')
      return JSON.parse(content.text)
    }
    assert.equal((await decoded('list_beans',{})).items[0].id,'bean-a')
    assert.equal((await decoded('list_cups',{beanId:'bean-a',limit:1})).total,1)
    assert.equal((await decoded('list_cups',{offset:10})).items.length,0)
    assert.ok(Math.abs((await decoded('get_cup',{cupId:cup.id})).measurements.items[0].extraction.yieldPercent-17.85)<1e-10)
    assert.equal((await call('get_cup',{cupId:cup.id,path:'other-file'})).isError,true)
    assert.equal((await call('list_cups',{limit:100})).isError,true)
    assert.equal((await call('get_cup',{cupId:'missing'})).isError,true)
    await assert.rejects(async()=>{ const result=await call('create_brew',{}); if(result.isError) throw Error('rejected') })
    assert.equal(await readFile(file,'utf8'),bytes)
  } finally { await client.close(); await rm(dir,{recursive:true,force:true}) }
})
