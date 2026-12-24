import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { loadSnapshot } from './snapshot'

const t = 1710000000000
const cup = { id: 'cup-a', beanId: 'bean-a', method: 'hario-switch', title: 'Synthetic switch', doseG: 12, waterG: 200, tempC: 92, finalG: 200, grind: { setting: '50 clicks' }, rating: 4, taste: 'sour', notes: 'Synthetic observation', steps: [], startedAt: t, createdAt: t+1000, updatedAt: t+1000, waterSnapshot: { name: 'Test water', unit: 'mass', ghMgKg: 60, alkalinityMgKg: 30 }, waterPlan: { name: 'Plan water', gh: 50 } }
const measurement = { version: 1, readings: [{ tdsPercent: 1.26, source: 'manual', instrument: 'difluid-r2', recordedAtMs:t+1001 }], selectedReadingIndex: 0, actualDryDose:{grams:12,source:'user_reported',recordedAtMs:t+1001}, beverageMass:{grams:170,source:'user_reported',recordedAtMs:t+1001,opaque:'DO_NOT_EXPOSE'} }
const observation = { version: 1, id:'obs-a', logId:cup.id, cupAnchor:{createdAt:cup.createdAt,startedAt:cup.startedAt}, measurement }
const backup = { app:'brewmate', version:1, exportedAt:'2026-01-01T00:00:00.000Z', beans:[{id:'bean-a',name:'Synthetic coffee',createdAt:t,updatedAt:t}], logs:[cup], recipes:[], sessions:[], deleted:{}, extractionRecords:[observation], sensitiveMarker:'DO_NOT_EXPOSE', personal:{notes:'DO_NOT_EXPOSE'}, rawCredentials:'DO_NOT_EXPOSE' }
const wrapper = (data: object) => JSON.stringify({app:'brewmate-measurements-backup',version:1,data})
const read = (data: object = backup, options: { includeNotes?: boolean } = {}) => loadSnapshot(wrapper(data), options)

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

test('unconfirmed sensory is not presented as the user opinion', () => {
  const sensory = read().listCups(0, 10).items[0].sensory
  assert.equal(sensory.rating, undefined)
  assert.equal(sensory.taste, undefined)
  assert.equal(sensory.sourceKinds.rating, 'unknown')
  assert.equal(sensory.sourceKinds.taste, 'unknown')
})
test('confirmed user-reported sensory keeps its value and source', () => {
  const provenance = { version: 1, fields: {
    rating: { kind: 'user_reported', capturedAtMs: t },
    taste: { kind: 'user_reported', capturedAtMs: t },
  } }
  const sensory = read({ ...backup, logs: [{ ...cup, taste: 'balanced', provenance }] }).listCups(0, 10).items[0].sensory
  assert.equal(sensory.rating, 4)
  assert.equal(sensory.taste, 'balanced')
  assert.equal(sensory.sourceKinds.rating, 'user_reported')
  assert.equal(sensory.sourceKinds.taste, 'user_reported')
})
test('notes are absent by default and returned only with explicit opt-in', () => {
  assert.equal(read().listCups(0, 10).items[0].sensory.notes, undefined)
  assert.equal(read().cup(cup.id, 0, 10).cup.sensory.notes, undefined)
  assert.equal(read(backup, { includeNotes: true }).listCups(0, 10).items[0].sensory.notes, 'Synthetic observation')
  assert.equal(read(backup, { includeNotes: true }).cup(cup.id, 0, 10).cup.sensory.notes, 'Synthetic observation')
})
test('display text is normalized with controls and bidi removed; identifiers unchanged; exportedAt validated', () => {
  const hostile = '\u202Evisible\u200B\u0007 text'
  const hostileId = 'cup-\u202Eid'
  const result = read({ ...backup, exportedAt: '\u202Enot-a-date', logs: [{ ...cup, id: hostileId, title: hostile, beanName: hostile, notes: hostile }] }, { includeNotes: true })
  const listed = result.listCups(0, 10)
  const row = listed.items[0]
  assert.equal(row.id, hostileId)
  assert.equal(row.beanId, 'bean-a')
  assert.equal(row.title, 'visible text')
  assert.equal(row.beanName, 'visible text')
  assert.equal(row.sensory.notes, 'visible text')
  assert.equal(listed.exportedAt, null)
  assert.equal(read({ ...backup, exportedAt: '2026-01-01T00:00:00.000Z' }).listCups(0, 10).exportedAt, '2026-01-01T00:00:00.000Z')
})
test('malformed or unsupported sensory values must not be labelled user-reported', () => {
  const reported = {kind:'user_reported',capturedAtMs:t}
  const provenance = {version:1,fields:{rating:reported,taste:reported}}
  const malformed = read({...backup,logs:[{...cup,rating:4.5,taste:'hot',provenance}]}).cup(cup.id,0,10).cup.sensory
  assert.equal(malformed.rating,undefined)
  assert.equal(malformed.taste,undefined)
  assert.equal(malformed.sourceKinds.rating,'unknown')
  assert.equal(malformed.sourceKinds.taste,'unknown')
  const future = read({...backup,logs:[{...cup,provenance:{...provenance,version:2}}]}).cup(cup.id,0,10).cup.sensory
  assert.equal(future.rating,undefined)
  assert.equal(future.taste,undefined)
  assert.equal(future.sourceKinds.rating,'unknown')
  assert.equal(future.sourceKinds.taste,'unknown')
  const estimated = {kind:'estimated',estimatedAtMs:t,method:'synthetic',version:'1',inputs:['context']}
  const estimate = read({...backup,logs:[{...cup,provenance:{version:1,fields:{rating:estimated,taste:estimated}}}]}).cup(cup.id,0,10).cup.sensory
  assert.equal(estimate.rating,undefined)
  assert.equal(estimate.taste,undefined)
  assert.equal(estimate.sourceKinds.rating,'unknown')
  assert.equal(estimate.sourceKinds.taste,'unknown')
})
test('notes opt-out omits source metadata too, opt-in says only valid provenance', () => {
  const provenance = {version:1,fields:{notes:{kind:'user_reported',capturedAtMs:t}}}
  const data = {...backup,logs:[{...cup,provenance}]}
  for (const sensory of [read(data).listCups(0,10).items[0].sensory,read(data).cup(cup.id,0,10).cup.sensory]) {
    assert.equal(Object.hasOwn(sensory,'notes'),false)
    assert.equal(Object.hasOwn(sensory.sourceKinds,'notes'),false)
  }
  const enabled = read(data,{includeNotes:true}).cup(cup.id,0,10).cup.sensory
  assert.equal(enabled.notes,'Synthetic observation')
  assert.equal(enabled.sourceKinds.notes,'user_reported')
  const blank = read({...backup,logs:[{...cup,notes:'\u202e\u200b',provenance}]},{includeNotes:true}).cup(cup.id,0,10).cup.sensory
  assert.equal(blank.notes,undefined)
  assert.equal(Object.hasOwn(blank.sourceKinds,'notes'),false)
})
test('display NFC and controls, no broken UTF-16 at the length cap; identity remains exact', () => {
  const exactId = 'cup-\u202e\u200b-id'
  const exactBeanId = 'bean-e\u0301\u206a'
  const data = {...backup,
    beans:[{...backup.beans[0],id:exactBeanId,name:'Cafe\u0301\u00ad\u206a\u202e bean'}],
    logs:[{...cup,id:exactId,beanId:exactBeanId,title:'x'.repeat(199)+'😀',notes:'left\u0085\u206f\u202e right'}],
  }
  const snapshot = read(data,{includeNotes:true})
  const bean = snapshot.listBeans(0,10).items[0]
  assert.equal(bean.id,exactBeanId)
  assert.equal(bean.name,'Café bean')
  const value = snapshot.cup(exactId,0,10).cup
  assert.equal(value.id,exactId)
  assert.equal(value.beanId,exactBeanId)
  assert.equal(snapshot.listCups(0,10,exactBeanId).total,1)
  assert.equal(snapshot.listCups(0,10,exactBeanId.normalize('NFC')).total,0)
  assert.equal(value.title,'x'.repeat(199))
  assert.equal(value.sensory.notes,'left right')
})
test('exportedAt is round-trippable UTC or null, never a rollover or arbitrary text', () => {
  for (const invalid of ['2026-02-31T12:00:00Z','2026-01-01T24:00:00Z','2026-01-01T00:00:00+05:00','2026-01-01','not-a-date',null,123]) {
    assert.equal(read({...backup,exportedAt:invalid}).listCups(0,10).exportedAt,null)
  }
  assert.equal(read({...backup,exportedAt:'2024-02-29T12:34:56.1Z'}).listCups(0,10).exportedAt,'2024-02-29T12:34:56.100Z')
  assert.equal(read({...backup,exportedAt:'2024-02-29T12:34:56Z'}).listCups(0,10).exportedAt,'2024-02-29T12:34:56.000Z')
})
test('Windows loader URL preserves reserved path characters and not an unsupported drive scheme', () => {
  assert.equal(pathToFileURL('F:\\Coffee #1\\node_modules\\tsx\\dist\\loader.mjs',{windows:true}).href,
    'file:///F:/Coffee%20%231/node_modules/tsx/dist/loader.mjs')
})
test('startup flags are strict: one file and optional single --include-notes', async () => {
  const dir = await mkdtemp(join(tmpdir(),'bm-mcp-flags-'))
  const file = join(dir,'coffee copy #1 – тест.json')
  await writeFile(file,wrapper(backup))
  const root = fileURLToPath(new URL('.',import.meta.url))
  const loader = pathToFileURL(join(root,'node_modules/tsx/dist/loader.mjs')).href
  try {
    for (const args of [[],[file,file],['--unknown',file],['--include-notes','--include-notes',file],[file,'--include-notes']]) {
      const result = spawnSync(process.execPath,['--import',loader,join(root,'server.ts'),...args],{encoding:'utf8',input:'',timeout:5000})
      assert.equal(result.error,undefined)
      assert.equal(result.status,1,JSON.stringify(args))
      assert.equal(result.stdout,'')
      assert.match(result.stderr,/could not open a supported static backup/)
      assert.ok(!result.stderr.includes(file))
    }
    assert.equal(await readFile(file,'utf8'),wrapper(backup))
  } finally { await rm(dir,{recursive:true,force:true}) }
})
test('real SDK subprocess: discover tools, read data, reject other file paths and writes; bytes unchanged', {timeout:20000}, async () => {
  const dir = await mkdtemp(join(tmpdir(),'bm-mcp-test-'))
  const file = join(dir,'coffee copy #1 – тест.json')
  const bytes = wrapper(backup)
  await writeFile(file,bytes)
  const root = fileURLToPath(new URL('.',import.meta.url))
  const client = new Client({name:'bm-mcp-smoke',version:'1.0.0'})
  const loader = pathToFileURL(join(root,'node_modules/tsx/dist/loader.mjs')).href
  const transport = new StdioClientTransport({command:process.execPath, args:['--import',loader,join(root,'server.ts'),file]})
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
    for (const sensory of [
      (await decoded('get_cup',{cupId:cup.id})).cup.sensory,
      (await decoded('list_cups',{beanId:'bean-a'})).items[0].sensory,
    ]) {
      assert.equal(Object.hasOwn(sensory,'notes'),false)
      assert.equal(Object.hasOwn(sensory.sourceKinds,'notes'),false)
    }
    assert.equal((await call('get_cup',{cupId:cup.id,path:'other-file'})).isError,true)
    assert.equal((await call('list_cups',{limit:100})).isError,true)
    assert.equal((await call('get_cup',{cupId:'missing'})).isError,true)
    await assert.rejects(async()=>{ const result=await call('create_brew',{}); if(result.isError) throw Error('rejected') })
    const notesClient = new Client({name:'bm-mcp-notes',version:'1.0.0'})
    const notesTransport = new StdioClientTransport({command:process.execPath, args:['--import',loader,join(root,'server.ts'),'--include-notes',file]})
    try {
      await notesClient.connect(notesTransport)
      const answer = await notesClient.callTool({name:'get_cup',arguments:{cupId:cup.id}})
      assert.notEqual(answer.isError,true)
      const content = answer.content?.[0]
      assert.equal(content?.type,'text')
      assert.equal(JSON.parse(content.text).cup.sensory.notes,'Synthetic observation')
      const list = await notesClient.callTool({name:'list_cups',arguments:{beanId:'bean-a'}})
      assert.notEqual(list.isError,true)
      const listContent = list.content?.[0]
      assert.equal(listContent?.type,'text')
      assert.equal(JSON.parse(listContent.text).items[0].sensory.notes,'Synthetic observation')
    } finally { await notesClient.close() }
    assert.equal(await readFile(file,'utf8'),bytes)
  } finally { await client.close(); await rm(dir,{recursive:true,force:true}) }
})
