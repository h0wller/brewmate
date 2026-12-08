// #221 C3b1: actual HTTP ingress to actual PostgREST/PG receipt writer.
// Independent opaque test assertions, not a production authentication scheme.
import assert from 'node:assert/strict'
import { createHash,createHmac,randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { request as httpRequest } from 'node:http'
import { createProtectedGateway } from './protected_gateway_http.mjs'
const upstream=process.env.POSTGREST_URL
const container=process.env.DB_CONTAINER
const dbSigningKey=process.env.PGRST_JWT_SECRET
assert.equal(upstream,'http://127.0.0.1:3000')
assert.ok(container?.startsWith('brewmate-sync-cas-db-'))
assert.ok(dbSigningKey)
const A='QA-C2C2-A'
const alice='11111111-1111-4111-8111-111111111111'
const bob='22222222-2222-4222-8222-222222222222'
const tokens=new Map()
function assertion(subject,overrides={}){
  const token=randomBytes(32).toString('base64url')
  tokens.set(token,{subject,role:'authenticated',audience:'protected-test',expires:Date.now()+60000,...overrides})
  return 'Bearer '+token
}
const aliceAuth=assertion(alice),bobAuth=assertion(bob)
function verifyUser(header){
  if(typeof header!=='string'||!/^Bearer [A-Za-z0-9_-]{43}$/.test(header))return null
  const claim=tokens.get(header.slice(7))
  return claim?.role==='authenticated'&&claim.audience==='protected-test'&&claim.expires>Date.now()?claim.subject:null
}
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
function dbToken(subject,role='brewmate_protected_gateway'){
  const body=encode({alg:'HS256',typ:'JWT'})+'.'+encode({role,sub:subject,exp:Math.floor(Date.now()/1000)+60})
  return body+'.'+createHmac('sha256',dbSigningKey).update(body).digest('base64url')
}
const sql=q=>execFileSync('docker',['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','brewmate'],{input:q,encoding:'utf8'}).trim()
const rows=()=>JSON.parse(sql("SELECT jsonb_agg(to_jsonb(d) ORDER BY code) FROM public.protected_dataset d;"))
const receipts=()=>JSON.parse(sql("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY code,operation_id),'[]'::jsonb) FROM protected_contract_test.operation_receipts r;"))
const snapshot=()=>({rows:rows(),receipts:receipts()})
const row=()=>rows().find(r=>r.code===A)
const same=(a,b)=>{try{assert.deepEqual(a,b);return true}catch{return false}}
const op=n=>'55555555-5555-4555-8555-'+String(n).padStart(12,'0')
function args(n,current=row()){
  return {p_code:A,p_contract_version:1,p_expected_generation:current.generation,
    p_expected_updated_at:current.updated_at,p_operation_id:op(n),p_data:current.data}
}
const bytes=x=>Buffer.from(JSON.stringify(x),'utf8')
function opaque(n,lexeme){
  const raw=JSON.stringify(args(n))
  return Buffer.from(raw.replace('"p_data":{','"p_data":{"opaqueC3b":'+lexeme+','),'utf8')
}
let forwards=0,last=null,dropNext=false,rawReceiptMode=false
async function forward(subject,raw){
  forwards++
  last={subject,raw:Buffer.from(raw)}
  const endpoint=rawReceiptMode?'protected_write_raw_receipt_probe':'protected_write_receipt_probe'
  const r=await fetch(upstream+'/rpc/'+endpoint,{
    method:'POST',headers:{Authorization:'Bearer '+dbToken(subject),
      'Content-Type':rawReceiptMode?'application/octet-stream':'application/json'},
    body:raw,signal:AbortSignal.timeout(4000)})
  const body=await r.json()
  last.upstreamStatus=r.status
  last.upstreamCode=typeof body?.code==='string'?body.code:null
  // Simulate loss AFTER the actual upstream committed response.
  if(dropNext){dropNext=false;throw new Error('simulated lost acknowledgement')}
  return {status:r.status,body}
}
const gateway=createProtectedGateway({verifyUser,forward})
gateway.listen(0,'127.0.0.1')
await once(gateway,'listening')
const port=gateway.address().port
function call(raw,auth=aliceAuth,options={}){
  return new Promise((resolve,reject)=>{
    const req=httpRequest({host:'127.0.0.1',port,path:options.path??'/protected-write',method:options.method??'POST',
      headers:{...(auth?{Authorization:auth}:{}),'Content-Type':'application/json',...(!options.chunked?{'Content-Length':raw.length}:{}),...options.headers}},
      res=>{
        const parts=[]
        res.on('data',c=>parts.push(c))
        res.on('end',()=>{try{resolve({status:res.statusCode,body:JSON.parse(Buffer.concat(parts).toString('utf8'))})}catch(e){reject(e)}})
        res.on('error',reject)
      })
    req.setTimeout(8000,()=>req.destroy(new Error('test HTTP timeout')))
    req.on('error',reject)
    if(options.chunked){for(let i=0;i<raw.length;i+=65536)req.write(raw.subarray(i,i+65536));req.end()}
    else req.end(raw)
  })
}
let checks=0,failures=0
function check(label,pass){
  checks++
  if(pass)console.log('PASS #221 C3b1 '+label)
  else{failures++;console.log('FAIL #221 C3b1 '+label)}
}
async function unchanged(label,raw,auth,status,code,expectedForwards=0,options={}){
  const before=snapshot(),count=forwards
  const response=await call(raw,auth,options)
  check(label,response.status===status&&response.body.status===code&&forwards-count===expectedForwards&&same(before,snapshot()))
}
try{
  await unchanged('missing assertion',bytes(args(1)),null,401,'not_authorized')
  await unchanged('unknown opaque assertion',bytes(args(2)),'Bearer '+randomBytes(32).toString('base64url'),401,'not_authorized')
  await unchanged('expired assertion',bytes(args(3)),assertion(alice,{expires:Date.now()-1}),401,'not_authorized')
  await unchanged('wrong audience',bytes(args(4)),assertion(alice,{audience:'other'}),401,'not_authorized')
  await unchanged('wrong user role',bytes(args(5)),assertion(alice,{role:'service_role'}),401,'not_authorized')
  await unchanged('PostgREST credential not a user assertion',bytes(args(6)),'Bearer '+dbToken(alice,'authenticated'),401,'not_authorized')
  await unchanged('wrong method',Buffer.alloc(0),aliceAuth,404,'not_found',0,{method:'GET'})
  await unchanged('wrong media type',bytes(args(7)),aliceAuth,415,'unsupported_media',0,{headers:{'Content-Type':'text/plain'}})
  await unchanged('encoded body refused',bytes(args(8)),aliceAuth,415,'unsupported_media',0,{headers:{'Content-Encoding':'gzip'}})
  await unchanged('foreign owner despite forged headers',bytes(args(9)),bobAuth,200,'not_found',1,{headers:{'x-user-id':alice,'x-role':'brewmate_protected_gateway'}})
  await unchanged('client supplied subject rejected',bytes({...args(10),subject:alice}),aliceAuth,400,'invalid_request')
  await unchanged('missing operation ID',bytes({...args(11),p_operation_id:undefined}),aliceAuth,400,'invalid_request')
  await unchanged('unsafe generation',bytes({...args(12),p_expected_generation:2147483648}),aliceAuth,400,'invalid_request')
  await unchanged('malformed JSON',Buffer.from('{"x":1,}'),aliceAuth,400,'invalid_json')
  await unchanged('duplicate request key',Buffer.from(JSON.stringify(args(13)).replace('{"p_code":','{"p_code":"discarded","p_code":')),aliceAuth,400,'ambiguous_json')
  await unchanged('duplicate nested opaque keys',opaque(14,'{"x":1,"\\u0078":2}'),aliceAuth,400,'ambiguous_json')
  await unchanged('precision loss',opaque(15,'26548748360841792'),aliceAuth,400,'numeric_fidelity')
  await unchanged('underflow',opaque(16,'1e-400'),aliceAuth,400,'numeric_fidelity')
  await unchanged('negative zero',opaque(17,'-0'),aliceAuth,400,'numeric_fidelity')
  await unchanged('invalid UTF8',Buffer.concat([Buffer.from(JSON.stringify(args(18)).replace('"p_data":{','"p_data":{"bad":"')),Buffer.from([0xff])]),aliceAuth,400,'invalid_encoding')
  await unchanged('BOM rejected',Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),bytes(args(19))]),aliceAuth,400,'invalid_json')
  await unchanged('declared body bound',Buffer.alloc(1024*1024+1,32),aliceAuth,413,'raw_json_limit')
  await unchanged('streamed body bound',Buffer.alloc(1024*1024+1,32),aliceAuth,413,'raw_json_limit',0,{chunked:true})
  const before=snapshot(),previous=row(),intent=Buffer.from(' '+JSON.stringify(args(20,previous))+' ')
  const count=forwards,committed=await call(intent)
  const after=row(),afterAll=snapshot()
  check('original bytes and subject reach receipt writer',committed.status===200&&committed.body.status==='committed'&&
    forwards===count+1&&last.subject===alice&&last.raw.equals(intent)&&after.generation===previous.generation+1&&
    afterAll.receipts.length===before.receipts.length+1&&same(before.rows.filter(r=>r.code!==A),afterAll.rows.filter(r=>r.code!==A)))
  await unchanged('exact replay no additional receipt',intent,aliceAuth,200,'committed',1)
  await unchanged('stale fresh operation',bytes({...JSON.parse(intent),p_operation_id:op(21)}),aliceAuth,200,'conflict',1)
  const lost=bytes(args(22)),beforeLost=snapshot(),lostGeneration=row().generation
  dropNext=true
  const missing=await call(lost),afterLost=snapshot()
  check('upstream committed but acknowledgement lost',missing.status===502&&missing.body.status==='upstream_failure'&&
    row().generation===lostGeneration+1&&afterLost.receipts.length===beforeLost.receipts.length+1)
  await unchanged('lost acknowledgement retry no extra write',lost,aliceAuth,200,'committed',1)
  const parallel=bytes(args(23)),beforeParallel=snapshot(),g=row().generation
  const results=await Promise.all([call(parallel),call(parallel)])
  check('concurrent exact retries commit once',results.every(r=>r.status===200&&r.body.status==='committed')&&
    same(results[0],results[1])&&row().generation===g+1&&receipts().length===beforeParallel.receipts.length+1)
  console.log('#221 C3b1 gateway checks '+(checks-failures)+'/'+checks)
  assert.equal(failures,0,'gateway HTTP boundary mismatches')

  // #221 C3b2a: field arithmetic must be checked before invoking the writer.
  // Independent of lexical decimal fidelity and SQL transition semantics.
  checks=0
  failures=0
  const max=Number.MAX_SAFE_INTEGER
  const unsafe=max+1
  const base=row().data
  // Use one existing or new synthetic record without removing live IDs.
  const appendField=(key,fields)=>({[key]:[...(base[key]??[]),{id:'clock-test-'+key,...fields}]})
  const clockCases=[
    ['recipe successor exhausted',appendField('recipes',{updatedAt:max})],
    ['recipe unsafe revision',appendField('recipes',{updatedAt:unsafe})],
    ['recipe fractional revision',appendField('recipes',{updatedAt:1.5})],
    ['recipe negative creation',appendField('recipes',{createdAt:-1})],
    ['recipe string revision',appendField('recipes',{updatedAt:'100'})],
    ['bean unsafe revision',appendField('beans',{updatedAt:unsafe})],
    ['session fractional creation',appendField('sessions',{createdAt:100.5})],
    ['log unsafe identity',appendField('logs',{createdAt:unsafe,startedAt:90})],
    ['log fractional start',appendField('logs',{createdAt:100,startedAt:90.5})],
    ['grind unsafe fallback',appendField('grindChecks',{at:unsafe,updatedAt:10})],
    ['grind fractional revision',appendField('grindChecks',{at:100,updatedAt:10.5})],
    ['dial-in unsafe savedAt',appendField('dialInProfiles',{savedAt:unsafe})],
    ['photo profile unsafe revision',appendField('photoProfiles',{updatedAt:unsafe})],
    ['marker unsafe', {deleted:{...base.deleted,'clock-marker':unsafe}}],
    ['marker fractional', {deleted:{...base.deleted,'clock-marker':0.5}}],
    ['marker negative', {deleted:{...base.deleted,'clock-marker':-1}}],
    ['extraction anchor unsafe',appendField('extractionRecords',{cupAnchor:{createdAt:unsafe,startedAt:90}})],
    ['retirement anchor fractional',{retiredExtractionIds:{...base.retiredExtractionIds,'clock-retired':{logId:'retired-log',cupAnchor:{createdAt:100,startedAt:90.5},deletedAt:100}}}],
    ['retirement deletion unsafe',{retiredExtractionIds:{...base.retiredExtractionIds,'clock-retired':{logId:'retired-log',cupAnchor:{createdAt:100,startedAt:90},deletedAt:unsafe}}}],
  ]
  let n=100
  for(const [label,patch] of clockCases){
    // Re-read before each case: RED may commit a synthetic unsafe write.
    // Restore the original snapshot only after the experiment ends via
    // existing disposable fixture cleanup; do not overwrite DB in tests.
    const current=row()
    await unchanged(label,bytes({...args(n++,current),p_data:{...current.data,...patch}}),aliceAuth,400,'unsafe_timestamp')
  }
  // Separate positive control on a pristine second owner row to avoid
  // contamination from any RED writes on the first owner.
  const other=rows().find(r=>r.code==='QA-C2C2-B')
  const goodData={...other.data,recipes:[...other.data.recipes,{
    id:'clock-control',createdAt:0,updatedAt:max-1,doseG:15.5,tempC:93.5,
    opaque:{updatedAt:0.125,startedAt:-1,createdAt:unsafe,tds:9.18,finalG:35.25}
  }]}
  const good={...args(200,other),p_code:other.code,p_data:goodData}
  const goodBefore=snapshot(),goodCount=forwards
  const result=await call(bytes(good),bobAuth)
  const goodAfter=snapshot(),stored=goodAfter.rows.find(r=>r.code===other.code)
  check('ordinary fractions and opaque metadata preserved',result.status===200&&result.body.status==='committed'&&
    forwards===goodCount+1&&stored.generation===other.generation+1&&same(stored.data,goodData)&&
    goodAfter.receipts.length===goodBefore.receipts.length+1&&
    same(goodBefore.rows.filter(r=>r.code!==other.code),goodAfter.rows.filter(r=>r.code!==other.code)))
  console.log('#221 C3b2a wire clock checks '+(checks-failures)+'/'+checks)
  assert.equal(failures,0,'wire clock admission mismatches')

  // #221 C3b2b-1: characterize the current, legacy JSONB receipt digest.
  // These are observations of a disposable contract, not authorization
  // to treat changed bytes as an exact retry in a future implementation.
  checks=0
  failures=0
  const identityPrior=row()
  const identityArgs={...args(300,identityPrior),p_data:{
    ...identityPrior.data,opaqueReceipt:{dose:15.5,tds:9.18,label:'synthetic'},
  }}
  const identityRaw=bytes(identityArgs)
  const identityBefore=snapshot(),identityCount=forwards
  const identityCommit=await call(identityRaw)
  const identityAfter=snapshot(),identityStored=row()
  check('receipt identity baseline commit',identityCommit.status===200&&identityCommit.body.status==='committed'&&
    forwards===identityCount+1&&last.raw.equals(identityRaw)&&identityStored.generation===identityPrior.generation+1&&
    same(identityStored.data,identityArgs.p_data)&&identityAfter.receipts.length===identityBefore.receipts.length+1&&
    same(identityBefore.rows.filter(r=>r.code!==A),identityAfter.rows.filter(r=>r.code!==A)))
  const storedDigest=identityAfter.receipts.find(r=>r.operation_id===op(300)&&r.code===A)?.payload_digest
  const rawDigest=createHash('sha256').update(identityRaw).digest('hex')
  const jsonbDigest=sql("SELECT encode(sha256(convert_to(data::text,'UTF8')),'hex') FROM public.protected_dataset WHERE code='QA-C2C2-A';")
  check('receipt stores JSONB digest not whole request bytes',storedDigest==='\\x'+jsonbDigest&&jsonbDigest!==rawDigest)

  // Each variant must reach the database unchanged, return its expected
  // historical outcome and leave both rows and receipts unchanged.
  async function identityVariant(label,raw,auth,expected){
    const before=snapshot(),count=forwards
    const response=await call(raw,auth)
    const historical=expected==='committed'?same(response,identityCommit):response.body.status===expected
    check(label,response.status===200&&historical&&forwards===count+1&&
      last.raw.equals(raw)&&same(before,snapshot()))
  }
  await identityVariant('exact original request replay',identityRaw,aliceAuth,'committed')
  const whitespace=Buffer.concat([Buffer.from(' \n'),identityRaw,Buffer.from('\t ')])
  assert.ok(!whitespace.equals(identityRaw))
  await identityVariant('outer whitespace is ignored by legacy identity',whitespace,aliceAuth,'committed')
  const reordered=bytes({...identityArgs,p_data:{...identityArgs.p_data,
    opaqueReceipt:{label:'synthetic',tds:9.18,dose:15.5}}})
  assert.ok(!reordered.equals(identityRaw))
  await identityVariant('object member order is ignored by legacy identity',reordered,aliceAuth,'committed')
  const exponent=Buffer.from(identityRaw.toString('utf8').replace('"tds":9.18','"tds":918e-2'))
  assert.ok(!exponent.equals(identityRaw))
  await identityVariant('equivalent exponent with same JSONB scale replays',exponent,aliceAuth,'committed')
  const scaled=Buffer.from(identityRaw.toString('utf8').replace('"tds":9.18','"tds":9.1800'))
  assert.ok(!scaled.equals(identityRaw))
  await identityVariant('equivalent decimal with changed JSONB scale mismatches',scaled,aliceAuth,'operation_mismatch')
  const originalTime=identityArgs.p_expected_updated_at
  const alternateTime=originalTime.endsWith('Z')?originalTime.slice(0,-1)+'+00:00':originalTime.replace(/\+00:00$/,'Z')
  assert.notEqual(alternateTime,originalTime)
  assert.equal(Date.parse(alternateTime),Date.parse(originalTime))
  await identityVariant('equivalent UTC token spelling replays',bytes({...identityArgs,p_expected_updated_at:alternateTime}),aliceAuth,'committed')
  await identityVariant('changed measurement mismatches',bytes({...identityArgs,p_data:{...identityArgs.p_data,
    opaqueReceipt:{...identityArgs.p_data.opaqueReceipt,tds:9.19}}}),aliceAuth,'operation_mismatch')
  await identityVariant('changed CAS generation mismatches',bytes({...identityArgs,p_expected_generation:identityStored.generation}),aliceAuth,'operation_mismatch')
  await identityVariant('foreign owner cannot obtain historical receipt',identityRaw,bobAuth,'not_found')
  console.log('#221 C3b2b-1 receipt identity checks '+(checks-failures)+'/'+checks)
  assert.equal(failures,0,'legacy receipt identity characterization mismatches')

  // Force a real receipt INSERT failure in the disposable DB. The guarded
  // row UPDATE precedes INSERT in the same RPC transaction. The exact
  // SQLSTATE and unchanged full snapshot are required, not just HTTP 502.
  checks=0
  failures=0
  const rollbackPrior=row()
  const rollbackArgs={...args(310,rollbackPrior),p_data:{
    ...rollbackPrior.data,opaqueRollback:{dose:15.5,tds:9.18},
  }}
  const rollbackRaw=bytes(rollbackArgs),rollbackBefore=snapshot()
  const rollbackCount=forwards
  sql("ALTER TABLE protected_contract_test.operation_receipts ADD CONSTRAINT c3b2b_test_reject_receipt CHECK (operation_id <> '55555555-5555-4555-8555-000000000310'::uuid);")
  try{
    const failed=await call(rollbackRaw)
    check('actual receipt constraint failure rolls back dataset and receipt',failed.status===502&&
      failed.body.status==='upstream_failure'&&last.upstreamCode==='23514'&&
      forwards===rollbackCount+1&&last.raw.equals(rollbackRaw)&&same(rollbackBefore,snapshot()))
  }finally{
    sql("ALTER TABLE protected_contract_test.operation_receipts DROP CONSTRAINT c3b2b_test_reject_receipt;")
  }
  const retried=await call(rollbackRaw),rollbackAfter=snapshot(),rollbackStored=row()
  check('retry after rollback commits exactly once',retried.status===200&&retried.body.status==='committed'&&
    rollbackStored.generation===rollbackPrior.generation+1&&same(rollbackStored.data,rollbackArgs.p_data)&&
    rollbackAfter.receipts.length===rollbackBefore.receipts.length+1&&
    rollbackAfter.receipts.some(r=>r.code===A&&r.operation_id===op(310))&&
    same(rollbackBefore.rows.filter(r=>r.code!==A),rollbackAfter.rows.filter(r=>r.code!==A)))
  await unchanged('retry after successful rollback recovery returns receipt',rollbackRaw,aliceAuth,200,'committed',1)
  check('temporary failure constraint removed',sql("SELECT count(*) FROM pg_constraint WHERE conrelid='protected_contract_test.operation_receipts'::regclass AND conname='c3b2b_test_reject_receipt';")==='0')
  console.log('#221 C3b2b-1 rollback checks '+(checks-failures)+'/'+checks)
  assert.equal(failures,0,'receipt atomicity mismatches')


  // #221 C3b2b-2: RED against legacy transport, then explicitly switch
  // final disposable phase to versioned raw-byte receipt identity.
  // Never reinterpret an old digest or retry a mismatched operation.
  checks=0
  failures=0
  // Activate the new endpoint exclusively after all historical checks.
  // This is a disposable privilege change, not a production migration.
  sql("BEGIN; REVOKE EXECUTE ON FUNCTION public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb) FROM brewmate_protected_gateway; GRANT EXECUTE ON FUNCTION public.protected_write_raw_receipt_probe(bytea) TO brewmate_protected_gateway; COMMIT;")
  rawReceiptMode=true
  const legacyReceipts=receipts()
  await unchanged('raw contract cannot replay legacy digest',identityRaw,aliceAuth,200,'receipt_version_mismatch',1)
  const rawPrior=row()
  const rawArgs={...args(400,rawPrior),p_data:{...rawPrior.data,
    opaqueRawReceipt:{tds:9.18,dose:15.5,label:'synthetic'},
  }}
  const rawIntent=Buffer.from(' '+JSON.stringify(rawArgs)+'\n','utf8')
  const rawHash=createHash('sha256').update(rawIntent).digest('hex')
  const rawBefore=snapshot(),rawCount=forwards
  const rawCommit=await call(rawIntent)
  const rawAfter=snapshot(),rawStored=row()
  const rawReceipt=rawAfter.receipts.find(r=>r.code===A&&r.operation_id===op(400))
  check('raw contract commits exactly one receipt',rawCommit.status===200&&rawCommit.body.status==='committed'&&
    forwards===rawCount+1&&last.raw.equals(rawIntent)&&rawStored.generation===rawPrior.generation+1&&
    same(rawStored.data,rawArgs.p_data)&&rawAfter.receipts.length===rawBefore.receipts.length+1&&
    same(rawBefore.rows.filter(r=>r.code!==A),rawAfter.rows.filter(r=>r.code!==A)))
  check('receipt version two binds SHA-256 of exact whole body',rawReceipt?.digest_version===2&&
    rawReceipt?.payload_digest==='\\x'+rawHash)
  check('previous receipts preserved and explicitly version one',
    legacyReceipts.every(r=>r.digest_version===1)&&
    same(rawAfter.receipts.filter(r=>r.operation_id!==op(400)),legacyReceipts))
  await unchanged('raw exact replay has no extra write',rawIntent,aliceAuth,200,'committed',1)
  const variants=[
    ['raw whitespace change',Buffer.concat([rawIntent,Buffer.from(' ')])],
    ['raw member order change',bytes({...rawArgs,p_data:{...rawArgs.p_data,
      opaqueRawReceipt:{label:'synthetic',dose:15.5,tds:9.18}}})],
    ['raw same-scale exponent change',Buffer.from(rawIntent.toString('utf8').replace('"tds":9.18','"tds":918e-2'))],
    ['raw decimal scale change',Buffer.from(rawIntent.toString('utf8').replace('"tds":9.18','"tds":9.1800'))],
    ['raw UTC spelling change',bytes({...rawArgs,p_expected_updated_at:
      rawArgs.p_expected_updated_at.endsWith('Z')?rawArgs.p_expected_updated_at.slice(0,-1)+'+00:00':
        rawArgs.p_expected_updated_at.replace(/\+00:00$/,'Z')})],
    ['raw measurement change',bytes({...rawArgs,p_data:{...rawArgs.p_data,
      opaqueRawReceipt:{...rawArgs.p_data.opaqueRawReceipt,tds:9.19}}})],
    ['raw CAS generation change',bytes({...rawArgs,p_expected_generation:rawStored.generation})],
  ]
  for(const [label,variant] of variants){
    assert.ok(!variant.equals(rawIntent))
    await unchanged(label,variant,aliceAuth,200,'operation_mismatch',1)
  }
  await unchanged('raw foreign owner cannot replay',rawIntent,bobAuth,200,'not_found',1)
  const rawLost=bytes(args(401)),lostRawBefore=snapshot(),rawLostGen=row().generation
  dropNext=true
  const rawMissing=await call(rawLost)
  check('raw receipt survives lost acknowledgement',rawMissing.status===502&&rawMissing.body.status==='upstream_failure'&&
    row().generation===rawLostGen+1&&receipts().length===lostRawBefore.receipts.length+1)
  await unchanged('raw retry after lost acknowledgement',rawLost,aliceAuth,200,'committed',1)
  const rawParallel=bytes(args(402)),parallelRawBefore=snapshot(),rawG=row().generation
  const rawResults=await Promise.all([call(rawParallel),call(rawParallel)])
  check('raw concurrent exact retries commit once',rawResults.every(r=>r.status===200&&r.body.status==='committed')&&
    same(rawResults[0],rawResults[1])&&row().generation===rawG+1&&receipts().length===parallelRawBefore.receipts.length+1)
  console.log('#221 C3b2b-2 raw receipt checks '+(checks-failures)+'/'+checks)
  assert.equal(failures,0,'versioned raw receipt identity mismatches')

}finally{
  await new Promise(resolve=>gateway.close(resolve))
}
