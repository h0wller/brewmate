// C2c2: real PostgREST HTTP with synthetic signed JWTs and trusted
// SQL inspection of committed rows. No external service or real account.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const url = process.env.POSTGREST_URL
const secret = process.env.PGRST_JWT_SECRET
const container = process.env.DB_CONTAINER
assert.equal(url,'http://127.0.0.1:3000')
assert.ok(container?.startsWith('brewmate-sync-cas-db-'))
assert.ok(secret?.startsWith('ci-only-'))
const A='QA-C2C2-A', B='QA-C2C2-B'
const alice='11111111-1111-4111-8111-111111111111'
const bob='22222222-2222-4222-8222-222222222222'
const endpoint='/rpc/protected_write_probe'
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
function token(role,sub,key=secret){
  const payload={role,exp:Math.floor(Date.now()/1000)+3600}
  if(sub!==undefined)payload.sub=sub
  const body=encode({alg:'HS256',typ:'JWT'})+'.'+encode(payload)
  return body+'.'+createHmac('sha256',key).update(body).digest('base64url')
}
const a=token('authenticated',alice), b=token('authenticated',bob)
const sql=query=>execFileSync('docker',['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','brewmate'],{input:query,encoding:'utf8'}).trim()
const rows=()=>JSON.parse(sql("SELECT jsonb_agg(to_jsonb(d) ORDER BY code) FROM public.protected_dataset d;"))
const read=code=>rows().find(r=>r.code===code)
const args=(row,data=row.data)=>({p_code:row.code,p_contract_version:1,p_expected_generation:row.generation,p_expected_updated_at:row.updated_at,p_data:data})
async function request(path,auth,method='POST',data,extra={}){
  const response=await fetch(url+path,{method,headers:{...(auth?{Authorization:'Bearer '+auth}:{}),
    ...(data===undefined?{}:{'Content-Type':'application/json'}),...extra},...(data===undefined?{}:{body:JSON.stringify(data)})})
  const raw=await response.text()
  let body
  try{body=JSON.parse(raw)}catch{body=raw}
  return {status:response.status,body}
}
async function rpc(auth,input,headers={}){
  return request(endpoint,auth,'POST',input,headers)
}
function denied(result,label){
  assert.ok([400,401,403,404,405].includes(result.status),label+': '+JSON.stringify(result))
}
let checked=0
async function unchanged(label,operation,check){
  const before=rows()
  const response=await operation()
  check(response)
  assert.deepEqual(rows(),before,label+' changed stored rows')
  checked++
  console.log('PASS C2c2 '+label)
}
function status(expected){return result=>assert.deepEqual(result,{status:200,body:expected})}
const original=read(A), other=read(B)
const edited={...original.data,recipes:[{id:'fresh',updatedAt:100,title:'synthetic'}]}
await unchanged('anonymous RPC denied',()=>rpc(undefined,args(original)),r=>denied(r,'anonymous'))
await unchanged('service role RPC denied',()=>rpc(token('service_role',alice),args(original)),r=>denied(r,'service role'))
await unchanged('bad signature denied',()=>rpc(token('authenticated',alice,'wrong-ci-secret'),args(original)),r=>assert.equal(r.status,401))
await unchanged('missing subject denied',()=>rpc(token('authenticated'),args(original)),status('not_found'))
await unchanged('foreign owner denied',()=>rpc(b,args(original)),status('not_found'))
await unchanged('unknown code indistinguishable from foreign',()=>rpc(a,{...args(original),p_code:'QA-C2C2-UNKNOWN'}),status('not_found'))
await unchanged('spoofed headers do not authorize foreign subject',()=>rpc(b,args(original),{'x-protected-code':A,'x-user-id':alice,'request.jwt.claims':JSON.stringify({role:'authenticated',sub:alice})}),status('not_found'))
await unchanged('legacy ownerless row not writable',()=>rpc(a,args(read('QA-PROTECTED-DATASET'))),status('not_found'))
await unchanged('GET cannot invoke volatile writer',()=>request(endpoint+'?p_code='+A,a,'GET'),r=>denied(r,'GET'))
await unchanged('private guarded helper not exposed',()=>request('/rpc/guarded_protected_write',a,'POST',args(original)),r=>denied(r,'private helper'))
await unchanged('caller-supplied owner argument rejected',()=>rpc(b,{...args(original),owner_subject:alice}),r=>denied(r,'extra argument'))
await unchanged('legacy anon header cannot read owned row',()=>request('/protected_dataset?code=eq.'+A,undefined,'GET',undefined,{'x-protected-code':A}),r=>assert.deepEqual(r,{status:200,body:[]}))
for(const [method,path,data,headers] of [
  ['PATCH','/protected_dataset?code=eq.'+A,{data:edited},{}],
  ['POST','/protected_dataset',{code:'QA-C2C2-ILLEGAL',generation:1,data:edited},{}],
  ['POST','/protected_dataset?on_conflict=code',{code:A,generation:2,data:edited},{Prefer:'resolution=merge-duplicates'}],
  ['DELETE','/protected_dataset?code=eq.'+A,undefined,{}],
  ['PUT','/protected_dataset?code=eq.'+A,{code:A,generation:2,data:edited},{}],
]){
  await unchanged('authenticated direct '+method+' '+path,()=>request(path,a,method,data,headers),r=>denied(r,method))
}
await unchanged('unsupported version refused',()=>rpc(a,{...args(original),p_contract_version:0}),status('unsupported_contract'))
await unchanged('retired ID refused with fresh token',()=>rpc(a,args(original,{...edited,recipes:[{id:'old-recipe',updatedAt:999}]})),status('live_retired_id'))
const valid=await rpc(a,args(original,edited))
assert.deepEqual(valid,{status:200,body:'ok'},'authorized write through real HTTP')
const committed=read(A)
assert.deepEqual(committed.data,edited)
assert.equal(committed.generation,original.generation+1)
assert.equal(committed.owner_subject,alice)
assert.notEqual(committed.updated_at,original.updated_at)
assert.deepEqual(read(B),other)
checked++
console.log('PASS C2c2 authorized owner write committed')
await unchanged('stale HTTP replay cannot change row',()=>rpc(a,args(original,edited)),status('conflict'))
await unchanged('foreign owner with fresh token denied',()=>rpc(b,args(committed)),status('not_found'))
await unchanged('fresh CAS cannot drop tombstones',()=>rpc(a,args(committed,{...edited,deleted:{}})),status('retired_marker_removed'))
const bWrite=await rpc(b,args(other,{...other.data,beans:[{id:'bob-bean',updatedAt:10}]}))
assert.deepEqual(bWrite,{status:200,body:'ok'})
assert.deepEqual(read(A),committed)
assert.equal(read(B).generation,other.generation+1)
checked++
console.log('PASS C2c2 second subject writes only own row')
console.log('PASS: C2c2 authenticated HTTP boundary '+checked+' checks')


// C2c3: client obtains token through HTTP, never via trusted SQL.
// SQL only inspects test effects and injects a disposable failure.
const readEndpoint='/rpc/protected_read_probe'
const receiptEndpoint='/rpc/protected_write_receipt_probe'
const readRpc=(auth,code,version=1)=>request(readEndpoint,auth,'POST',{p_code:code,p_contract_version:version})
const receipts=()=>JSON.parse(sql("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY code,operation_id),'[]'::jsonb) FROM protected_contract_test.operation_receipts r;"))
const readExpected=row=>({status:200,body:{status:'ok',data:row.data,generation:row.generation,updated_at:row.updated_at}})
const receiptStatus=expected=>result=>assert.deepEqual(result,{status:200,body:{status:expected}})
let receiptChecks=0
async function noChange(label,operation,check){
 const before=rows(), beforeReceipts=receipts()
 check(await operation())
 assert.deepEqual(rows(),before,label+' changed rows')
 assert.deepEqual(receipts(),beforeReceipts,label+' changed receipts')
 receiptChecks++
 console.log('PASS C2c3 '+label)
}
const operation=(n)=>'33333333-3333-4333-8333-'+String(n).padStart(12,'0')
const writeArgs=(snapshot,code,id,data)=>({p_code:code,p_contract_version:1,p_expected_generation:snapshot.generation,p_expected_updated_at:snapshot.updated_at,p_operation_id:id,p_data:data})
const writeReceipt=(auth,input)=>request(receiptEndpoint,auth,'POST',input)
await noChange('anonymous read denied',()=>readRpc(undefined,A),r=>denied(r,'anonymous read'))
await noChange('service role read denied',()=>readRpc(token('service_role',alice),A),r=>denied(r,'service read'))
await noChange('foreign read returns no snapshot or token',()=>readRpc(b,A),receiptStatus('not_found'))
await noChange('unknown read indistinguishable from foreign',()=>readRpc(a,'QA-C2C2-UNKNOWN'),receiptStatus('not_found'))
await noChange('ownerless legacy read denied',()=>readRpc(a,'QA-PROTECTED-DATASET'),receiptStatus('not_found'))
await noChange('owner read returns exact snapshot and token',()=>readRpc(a,A),r=>assert.deepEqual(r,readExpected(read(A))))
await noChange('unsupported read contract refused',()=>readRpc(a,A,2),receiptStatus('unsupported_contract'))
await noChange('second owner sees only own snapshot',()=>readRpc(b,B),r=>assert.deepEqual(r,readExpected(read(B))))
const snapshot=(await readRpc(a,A)).body
const firstPayload={...snapshot.data,recipes:[{...snapshot.data.recipes[0],title:'receipt-write',updatedAt:101}]}
const firstRequest=writeArgs(snapshot,A,operation(1),firstPayload)
await noChange('foreign receipt write denied',()=>writeReceipt(b,firstRequest),receiptStatus('not_found'))
await noChange('invalid operation ID denied',()=>writeReceipt(a,{...firstRequest,p_operation_id:null}),receiptStatus('invalid_operation'))
await noChange('invalid transition leaves no receipt',()=>writeReceipt(a,{...firstRequest,p_data:{...firstPayload,deleted:{}}}),receiptStatus('retired_marker_removed'))
await noChange('stale request leaves no receipt',()=>writeReceipt(a,{...firstRequest,p_expected_generation:snapshot.generation-1}),receiptStatus('conflict'))
// Simulate lost response by discarding response body after HTTP completion.
// This is not a physical network disconnect.
const lost=await fetch(url+receiptEndpoint,{method:'POST',headers:{Authorization:'Bearer '+a,'Content-Type':'application/json'},body:JSON.stringify(firstRequest)})
assert.equal(lost.status,200)
await lost.arrayBuffer()
const afterLost=read(A)
assert.equal(afterLost.generation,snapshot.generation+1)
assert.deepEqual(afterLost.data,firstPayload)
assert.equal(receipts().length,1)
receiptChecks++
console.log('PASS C2c3 response discarded after committed write')
const expectedReceipt={status:200,body:{status:'committed',committed_generation:afterLost.generation,committed_updated_at:afterLost.updated_at}}
await noChange('exact retry returns historical committed token',()=>writeReceipt(a,firstRequest),r=>assert.deepEqual(r,expectedReceipt))
await noChange('same operation ID changed payload rejected',()=>writeReceipt(a,{...firstRequest,p_data:snapshot.data}),receiptStatus('operation_mismatch'))
await noChange('same operation ID changed token rejected',()=>writeReceipt(a,{...firstRequest,p_expected_generation:afterLost.generation,p_expected_updated_at:afterLost.updated_at}),receiptStatus('operation_mismatch'))
await noChange('foreign owner cannot retrieve receipt',()=>writeReceipt(b,firstRequest),receiptStatus('not_found'))
const refreshed=(await readRpc(a,A)).body
assert.deepEqual(refreshed,readExpected(afterLost).body)
const nextPayload={...refreshed.data,recipes:[{...refreshed.data.recipes[0],title:'later-write',updatedAt:102}]}
const nextRequest=writeArgs(refreshed,A,operation(2),nextPayload)
const concurrent=await Promise.all([writeReceipt(a,nextRequest),writeReceipt(a,nextRequest)])
const afterRace=read(A)
assert.deepEqual(afterRace.data,nextPayload)
assert.equal(afterRace.generation,refreshed.generation+1)
assert.equal(receipts().length,2)
for(const result of concurrent)assert.deepEqual(result,{status:200,body:{status:'committed',committed_generation:afterRace.generation,committed_updated_at:afterRace.updated_at}})
receiptChecks++
console.log('PASS C2c3 concurrent identical requests commit one generation and receipt')
await noChange('old receipt after later commit does not overwrite',()=>writeReceipt(a,firstRequest),r=>assert.deepEqual(r,expectedReceipt))
await noChange('read refresh returns newest revision not historical receipt',()=>readRpc(a,A),r=>assert.deepEqual(r,readExpected(afterRace)))
await noChange('private receipt table not exposed',()=>request('/operation_receipts',a,'GET'),r=>denied(r,'private receipt table'))
// Fail the receipt insertion after the guarded UPDATE. The whole request
// must roll back, rather than reporting committed without a receipt.
sql("CREATE FUNCTION protected_contract_test.fail_receipt_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic receipt failure'; END; $$; CREATE TRIGGER fail_receipt_insert BEFORE INSERT ON protected_contract_test.operation_receipts FOR EACH ROW EXECUTE FUNCTION protected_contract_test.fail_receipt_insert();")
const failedRequest=writeArgs((await readRpc(a,A)).body,A,operation(3),{...afterRace.data,beans:[{id:'fault-test',updatedAt:1}]})
try {
 await noChange('receipt failure rolls back guarded write',()=>writeReceipt(a,failedRequest),r=>assert.ok(r.status>=400))
} finally {
 sql("DROP TRIGGER fail_receipt_insert ON protected_contract_test.operation_receipts; DROP FUNCTION protected_contract_test.fail_receipt_insert();")
}
const retry=await writeReceipt(a,failedRequest)
assert.equal(retry.body.status,'committed')
assert.equal(read(A).generation,afterRace.generation+1)
assert.equal(receipts().length,3)
receiptChecks++
console.log('PASS C2c3 retry after rollback commits exactly once')
console.log('PASS: C2c3 authenticated read and receipts '+receiptChecks+' checks')

// Judge P2 shared fixtures: same exact JSON blob as the client diagnostics.
// Test final retirement predicate in both directions and fresh HTTP refusal.
const { readFile } = await import('node:fs/promises')
const judgeCases = JSON.parse(await readFile(new URL('../../../experiments/adr-t0-t1-prototype/protected-contract-fixtures.json',import.meta.url),'utf8'))
const judgeEmpty = {recipes:[],sessions:[],beans:[],logs:[],grindChecks:[],dialInProfiles:[],deleted:{}}
const literal = value => "'" + JSON.stringify(value).replaceAll("'","''") + "'::jsonb"
let judgeFailures=0
for(const f of judgeCases){
  const before = {...judgeEmpty}
  const out = sql("SELECT protected_contract_test.validate_retirement_transition("+literal(before)+","+literal(f.snapshot)+");")
  const self = sql("SELECT protected_contract_test.validate_retirement_transition("+literal(f.snapshot)+","+literal(f.snapshot)+");")
  if(out!==f.expected||self!==f.expected){
    judgeFailures++
    console.log('FAIL Judge P2 '+f.label+' expected '+f.expected+' got '+out+'/'+self)
  }else console.log('PASS Judge P2 '+f.label)
}
assert.equal(judgeFailures,0,'shared B+C fixture mismatches')
const judgeDeep = judgeCases.find(f=>f.label==='array-130').snapshot
const judgeCurrent = (await readRpc(a,A)).body
const judgePayload = {...judgeCurrent.data,logs:[...judgeCurrent.data.logs,...judgeDeep.logs],
  extractionRecords:[...(judgeCurrent.data.extractionRecords??[]),...judgeDeep.extractionRecords]}
await noChange('Judge P2 fresh HTTP rejects deep record with no receipt',()=>writeReceipt(a,writeArgs(judgeCurrent,A,operation(190),judgePayload)),receiptStatus('invalid_extraction'))
console.log('PASS: Judge P2 shared fixtures '+judgeCases.length+'/'+judgeCases.length+' and HTTP refusal')


// #221 C1: send exact raw bytes rather than JSON.stringify(parsedObject).
// Check only a diagnostic; successful probe is NOT authorization to write.
const rawEndpoint='/rpc/protected_raw_probe'
const rawRequest=async (bytes,auth=a,method='POST',contentType='application/octet-stream')=>{
  const response=await fetch(url+rawEndpoint,{method,headers:{
    ...(auth?{Authorization:'Bearer '+auth}:{}),
    ...(bytes===undefined?{}:{'Content-Type':contentType}),
  },...(bytes===undefined?{}:{body:bytes})})
  const raw=await response.text()
  let body
  try{body=JSON.parse(raw)}catch{body=raw}
  return {status:response.status,body}
}
const bytes=text=>Buffer.from(text,'utf8')
const atLimit='{"x":"'+'a'.repeat(1048576-8)+'"}'
assert.equal(Buffer.byteLength(atLimit),1048576)
const rawCases=[
  ['ordinary',bytes('{"dose":15.5,"tds":9.18}'),'ok'],
  ['spaces and distinct scopes',bytes(' {"x":1,"nested":{"x":2},"items":[{"x":3},{"x":4}]} '),'ok'],
  ['json-like string',bytes('{"text":"{\\"x\\":1,\\"x\\":2}"}'),'ok'],
  ['distinct Unicode normalization',bytes('{"é":1,"e\\u0301":2}'),'ok'],
  ['distinct prototype names',bytes('{"__proto__":1,"constructor":2}'),'ok'],
  ['exact duplicate',bytes('{"x":1,"x":2}'),'ambiguous_json'],
  ['same value duplicate',bytes('{"x":1,"x":1}'),'ambiguous_json'],
  ['escaped duplicate',bytes('{"x":1,"\\u0078":2}'),'ambiguous_json'],
  ['nested duplicate',bytes('{"p_data":{"opaque":[{"x":1,"x":2}]}}'),'ambiguous_json'],
  ['escaped astral duplicate',bytes('{"🫘":1,"\\ud83e\\uded8":2}'),'ambiguous_json'],
  ['escaped quote duplicate',bytes('{"a\\"b":1,"a\\u0022b":2}'),'ambiguous_json'],
  ['prototype duplicate',bytes('{"__proto__":1,"__proto__":2}'),'ambiguous_json'],
  ['duplicate request parameter',bytes('{"p_data":{},"p_data":{"recipes":[]}}'),'ambiguous_json'],
  ['invalid UTF-8',Buffer.from([0x7b,0x22,0xff,0x22,0x3a,0x31,0x7d]),'invalid_encoding'],
  ['raw NUL byte',Buffer.from([0x7b,0x22,0,0x22,0x3a,0x31,0x7d]),'invalid_encoding'],
  ['malformed syntax',bytes('{"x":1,}'),'invalid_json'],
  ['non-object root',bytes('[{"x":1}]'),'invalid_json'],
  ['empty body',bytes(''),'invalid_json'],
  ['escaped NUL',bytes('{"x":"\\u0000"}'),['invalid_json','ambiguous_json','unsupported_jsonb']],
  ['lone surrogate',bytes('{"x":"\\ud800"}'),['invalid_json','ambiguous_json','unsupported_jsonb']],
  ['exact byte limit',bytes(atLimit),'ok'],
  ['over byte limit',bytes(atLimit+' '),'raw_json_limit'],
  ['multibyte exceeds byte limit',bytes('{"x":"'+'é'.repeat(524285)+'"}'),'raw_json_limit'],
  // C1 does not claim JS number fidelity; later C2 must reject this case.
  ['numeric fidelity not covered',bytes('{"x":9007199254740993}'),'ok'],
]
let rawFailures=0
let rawChecks=0
for(const [label,payload,expected] of rawCases){
  const before=rows(), beforeReceipts=receipts()
  const response=await rawRequest(payload)
  const expectedCodes=Array.isArray(expected)?expected:[expected]
  const valid=response.status===200 && expectedCodes.includes(response.body)
  assert.deepEqual(rows(),before,label+' changed stored rows')
  assert.deepEqual(receipts(),beforeReceipts,label+' changed receipts')
  rawChecks++
  // Never print body or bytes; even unexpected responses are untrusted.
  if(!valid){rawFailures++;console.log('FAIL #221 C1 '+label+' HTTP '+response.status)}
  else console.log('PASS #221 C1 '+label)
}
for(const [label,call,check] of [
  ['anonymous',()=>rawRequest(bytes('{}'),null),r=>[400,401,403,404,405].includes(r.status)],
  ['service role',()=>rawRequest(bytes('{}'),token('service_role',alice)),r=>[400,401,403,404,405].includes(r.status)],
  ['missing subject',()=>rawRequest(bytes('{}'),token('authenticated')),r=>r.status===200&&r.body==='not_authorized'],
  ['GET',()=>rawRequest(undefined,a,'GET'),r=>[400,401,403,404,405].includes(r.status)],
  ['second authenticated subject read-only',()=>rawRequest(bytes('{}'),b),r=>r.status===200&&r.body==='ok'],
]){
  const before=rows(), beforeReceipts=receipts()
  const response=await call()
  assert.deepEqual(rows(),before,label+' changed stored rows')
  assert.deepEqual(receipts(),beforeReceipts,label+' changed receipts')
  rawChecks++
  if(!check(response)){rawFailures++;console.log('FAIL #221 C1 '+label+' HTTP '+response.status)}
  else console.log('PASS #221 C1 '+label)
}
console.log('#221 C1 raw HTTP checks '+(rawChecks-rawFailures)+'/'+rawChecks)
assert.equal(rawFailures,0,'raw HTTP boundary mismatches')


// #221 C2a: characterize, do not authorize a numeric server contract.
// All tokens are synthetic strings. No JSON.parse of numeric fixture values
// before inspection. Compare actual B1 against one candidate SQL approach.
const fixedTokens = [
  '0','-0','-0.00e5','0.0','0e+999','0e-999','0e+999999','0e-999999',
  '0.1','9.18','35.0','1.50e+1','-1.2500','1000e-3',
  '9007199254740991','9007199254740992','9007199254740993',
  '-9007199254740993','0.10000000000000001','1.0000000000000001',
  '1e-400','-1e-400','4e-324','5e-324','1e-323',
  '2.2250738585072014e-308','2.225073858507201e-308',
  '1.7976931348623157e308','1.7976931348623158e308','1e309','-1e400',
  '1e20','1e21','1e23','1e-6','1e-7','1000000000000000100',
  '1e9999999999999999999999999999999999',
  '1e-9999999999999999999999999999999999',
  '1e+'+'0'.repeat(100)+'1',
  '1.'+'0'.repeat(1022),
]
let state = 0x221c2a
const nextWord = () => {
  state ^= state << 13; state ^= state >>> 17; state ^= state << 5
  return state >>> 0
}
const view = new DataView(new ArrayBuffer(8))
const generatedTokens = []
for(let i=0;i<2048;i++){
  view.setUint32(0,nextWord())
  view.setUint32(4,nextWord())
  const n = view.getFloat64(0)
  if(!Number.isFinite(n))continue
  generatedTokens.push(JSON.stringify(n),n.toPrecision(17))
}
const tokens = [...fixedTokens,...generatedTokens]
// Synthetic corpus only. Enforce grammar before interpolation into the local
// SQL session; hex encoding prevents SQL-string quoting issues.
assert.ok(tokens.every(t=>/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(t)&&t.length<=1024))
const scannerUrl = new URL('../../../src/migration/rawJsonInspection.ts',import.meta.url).href
const oracle = JSON.parse(execFileSync(process.execPath,[
  '--experimental-strip-types','--input-type=module','-e',
  "import {readFileSync} from 'node:fs'; const {inspectRawJsonFidelity}=await import(process.argv[1]); process.stdout.write(JSON.stringify(JSON.parse(readFileSync(0,'utf8')).map(t=>inspectRawJsonFidelity(t))))",
  scannerUrl,
],{input:JSON.stringify(tokens),encoding:'utf8',maxBuffer:2*1024*1024}))
assert.equal(oracle.length,tokens.length)
assert.ok(oracle.every(x=>x==='ok'||x==='numeric_fidelity'))
const beforeC2=rows(), beforeReceiptsC2=receipts()
const payloadHex=Buffer.from(JSON.stringify(tokens),'utf8').toString('hex')
const observations=JSON.parse(sql(
  "BEGIN;\nSET LOCAL extra_float_digits=3;\n"+
  "CREATE TEMP TABLE c2_session_anchor (unused integer);\n"+
  "CREATE FUNCTION pg_temp.c2_float_probe(t text) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $c2$\n"+
  "DECLARE lexeme text; rendered text; v double precision; equal_decimal boolean;\n"+
  "BEGIN\n"+
  "  lexeme := (('{' || '\"n\":' || t || '}')::json -> 'n')::text;\n"+
  "  BEGIN\n"+
  "    v := lexeme::double precision;\n"+
  "    rendered := v::text;\n"+
  "    equal_decimal := lexeme::numeric = rendered::numeric AND NOT (left(lexeme,1)='-' AND v=0);\n"+
  "    RETURN jsonb_build_object('lexeme',lexeme,'rendered',rendered,'accepted',equal_decimal,'error',false);\n"+
  "  EXCEPTION WHEN data_exception THEN\n"+
  "    RETURN jsonb_build_object('lexeme',lexeme,'rendered',rendered,'accepted',false,'error',true);\n"+
  "  END;\n"+
  "END;\n$c2$;\n"+
  "SELECT jsonb_agg(pg_temp.c2_float_probe(t) ORDER BY i) FROM json_array_elements_text(convert_from(decode('"+payloadHex+"','hex'),'UTF8')::json) WITH ORDINALITY AS corpus(t,i);\nROLLBACK;"
))
assert.equal(observations.length,tokens.length)
assert.deepEqual(rows(),beforeC2,'C2 characterization changed rows')
assert.deepEqual(receipts(),beforeReceiptsC2,'C2 characterization changed receipts')
let falseAccept=0,falseRefuse=0,lexemeChanges=0,pgErrors=0
const examples=[]
for(let i=0;i<tokens.length;i++){
  const observed=observations[i]
  assert.equal(typeof observed.accepted,'boolean')
  assert.equal(typeof observed.error,'boolean')
  if(observed.lexeme!==tokens[i])lexemeChanges++
  if(observed.error)pgErrors++
  const expected=oracle[i]==='ok'
  if(observed.accepted!==expected){
    if(observed.accepted)falseAccept++;else falseRefuse++
    if(examples.length<12)examples.push({token:tokens[i],js:oracle[i],pg:observed.accepted?'ok':'refused',rendered:observed.rendered,error:observed.error})
  }
}
assert.equal(lexemeChanges,0,'PostgreSQL json extraction changed synthetic raw number tokens')
// Verify harness controls, without asserting unproven engine parity.
for(const t of ['0','0.1','9.18','35.0']){
  const i=tokens.indexOf(t)
  assert.equal(oracle[i],'ok')
  assert.equal(observations[i].accepted,true)
}
for(const t of ['-0','9007199254740993','1e-400','1e309']){
  const i=tokens.indexOf(t)
  assert.equal(oracle[i],'numeric_fidelity')
  assert.equal(observations[i].accepted,false)
}
console.log('#221 C2a CHARACTERIZATION '+JSON.stringify({
  count:tokens.length,fixed:fixedTokens.length,generated:generatedTokens.length,
  jsAccepted:oracle.filter(x=>x==='ok').length,
  pgAccepted:observations.filter(x=>x.accepted).length,
  falseAccept,falseRefuse,lexemeChanges,pgErrors,
}))
for(const example of examples)console.log('#221 C2a SYNTHETIC MISMATCH '+JSON.stringify(example))
// This is deliberately not a parity assertion. The next design must account
// for every observed mismatch and cannot treat this experiment as admission.


// #221 C2b: actual shared JS admission before the real read-only PG probe.
// No client-supplied attestation and no database mutation.
const { admitRawRequest } = await import('./protected_raw_admission.mjs')
const c2bCases = [
  ['coffee decimals',bytes(' {"dose":15.5,"tds":9.1800,"yield":35.0} '),'ok',1],
  ['ordinary Unicode',bytes('{"bean":"🫘 é","x":0.1}'),'ok',1],
  ['exact JS canonical 1',bytes('{"n":26548748360841790}'),'ok',1],
  ['exact JS canonical 2',bytes('{"n":27267853023724470}'),'ok',1],
  ['PG false accept 1',bytes('{"n":26548748360841792}'),'numeric_fidelity',0,'ok'],
  ['PG false accept 2',bytes('{"n":27267853023724472}'),'numeric_fidelity',0,'ok'],
  ['PG float8 false refusal',bytes('{"n":1e23}'),'ok',1],
  ['unsafe integer rounded',bytes('{"n":9007199254740993}'),'numeric_fidelity',0,'ok'],
  ['nested opaque rounded',bytes('{"p_data":{"opaque":[{"v":0.10000000000000001}]}}'),'numeric_fidelity',0,'ok'],
  ['underflow',bytes('{"n":1e-400}'),'numeric_fidelity',0,'ok'],
  ['subnormal rounding',bytes('{"n":4e-324}'),'numeric_fidelity',0,'ok'],
  ['valid subnormal',bytes('{"n":5e-324}'),'ok',1],
  ['overflow',bytes('{"n":1e400}'),'numeric_fidelity',0],
  ['negative zero',bytes('{"n":-0.00e5}'),'numeric_fidelity',0,'ok'],
  ['duplicate',bytes('{"x":1,"x":2}'),'ambiguous_json',0],
  ['escaped duplicate',bytes('{"x":1,"\\u0078":2}'),'ambiguous_json',0],
  ['malformed',bytes('{"x":1,}'),'invalid_json',0],
  ['array root',bytes('[1]'),'invalid_json',0],
  ['scalar root',bytes('null'),'invalid_json',0],
  ['BOM not stripped',Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),bytes('{}')]),'invalid_json',0],
  ['invalid UTF-8',Buffer.from([0x7b,0x22,0xff,0x22,0x3a,0x31,0x7d]),'invalid_encoding',0],
  ['raw NUL',Buffer.from([0x7b,0x22,0,0x22,0x3a,0x31,0x7d]),'invalid_encoding',0],
  ['byte limit',bytes(atLimit+' '),'raw_json_limit',0],
  ['exact byte limit',bytes(atLimit),'ok',1],
  ['token limit',bytes('{"n":1.'+'0'.repeat(1023)+'}'),'raw_json_limit',0],
  ['depth limit',bytes('{"x":'+'['.repeat(256)+'0'+']'.repeat(256)+'}'),'raw_json_limit',0],
  ['depth boundary',bytes('{"x":'+'['.repeat(255)+'0'+']'.repeat(255)+'}'),'ok',1],
  ['PG Unicode refusal',bytes('{"x":"\\ud800"}'),['invalid_json','ambiguous_json','unsupported_jsonb'],1],
  ['PG escaped NUL refusal',bytes('{"x":"\\u0000"}'),['invalid_json','ambiguous_json','unsupported_jsonb'],1],
  ['PG numeric range refusal',bytes('{"n":0e-999999}'),['invalid_json','ambiguous_json','unsupported_jsonb','raw_json_limit'],1],
  ['not bytes',{},'invalid_json',0],
]
let c2bFailures=0,c2bChecks=0,c2bForwarded=0
const checkC2b=(label,valid)=>{
  c2bChecks++
  if(valid)console.log('PASS #221 C2b '+label)
  else{c2bFailures++;console.log('FAIL #221 C2b '+label)}
}
for(const [label,payload,expected,calls,directExpected] of c2bCases){
  const before=rows(),beforeReceipts=receipts()
  let forwarded=0,exact=true,result
  const original=payload instanceof Uint8Array?Buffer.from(payload):null
  try{
    result=await admitRawRequest(payload,async raw=>{
      forwarded++
      exact &&= original!==null && Buffer.isBuffer(raw) && raw!==payload && raw.equals(original)
      return rawRequest(raw)
    })
  }catch{result='thrown'}
  const directOk=directExpected===undefined||
    (await rawRequest(original)).body===directExpected
  const expectedCodes=Array.isArray(expected)?expected:[expected]
  c2bForwarded+=forwarded
  assert.deepEqual(rows(),before,label+' changed stored rows')
  assert.deepEqual(receipts(),beforeReceipts,label+' changed receipts')
  checkC2b(label,expectedCodes.includes(result)&&forwarded===calls&&exact&&directOk&&
    (original===null||Buffer.from(payload).equals(original)))
}
// Transport failure must never become an admission or expose raw responses.
for(const [label,forward,expected] of [
  ['unexpected upstream code',async()=>({status:200,body:'private-body'}),'upstream_failure'],
  ['non-200 upstream',async()=>({status:503,body:'ok'}),'upstream_failure'],
  ['transport exception',async()=>{throw new Error('private-error')},'upstream_failure'],
  ['upstream refusal',async()=>({status:200,body:'not_authorized'}),'not_authorized'],
]){
  let result,calls=0
  try{result=await admitRawRequest(bytes('{}'),async raw=>{calls++;return forward(raw)})}catch{result='thrown'}
  checkC2b(label,result===expected&&calls===1)
}
const mutable=bytes('{"n":1}')
let sawOriginal=false
let snapshotResult
try{
  snapshotResult=await admitRawRequest(mutable,async raw=>{
    mutable.fill(0)
    await Promise.resolve()
    sawOriginal=raw.equals(bytes('{"n":1}'))
    return {status:200,body:'ok'}
  })
}catch{snapshotResult='thrown'}
checkC2b('caller mutation cannot change validated snapshot',sawOriginal&&snapshotResult==='ok')
console.log('#221 C2b admission checks '+(c2bChecks-c2bFailures)+'/'+c2bChecks+'; actual PG forwards '+c2bForwarded)
assert.equal(c2bFailures,0,'raw admission boundary mismatches')
