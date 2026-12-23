// #221 C3a: disposable late-phase gateway role fence, not a real gateway.
// Synthetic CI issuer only. Direct HTTP, real DB effects, no production data.
import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { execFileSync } from 'node:child_process'
const url=process.env.POSTGREST_URL
const container=process.env.DB_CONTAINER
const key=process.env.PGRST_JWT_SECRET
assert.equal(url,'http://127.0.0.1:3000')
assert.ok(container?.startsWith('brewmate-sync-cas-db-'))
assert.ok(key)
const A='QA-C2C2-A'
const alice='11111111-1111-4111-8111-111111111111'
const bob='22222222-2222-4222-8222-222222222222'
const gatewayRole='brewmate_protected_gateway'
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url')
function token(role,sub,signingKey=key){
  const payload={role,exp:Math.floor(Date.now()/1000)+3600}
  if(sub!==undefined)payload.sub=sub
  const body=encode({alg:'HS256',typ:'JWT'})+'.'+encode(payload)
  return body+'.'+createHmac('sha256',signingKey).update(body).digest('base64url')
}
const client=token('authenticated',alice)
const gateway=token(gatewayRole,alice)
const foreignGateway=token(gatewayRole,bob)
const sql=q=>execFileSync('docker',['exec','-i',container,'psql','-X','-qAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','brewmate'],{input:q,encoding:'utf8'}).trim()
const rows=()=>JSON.parse(sql("SELECT jsonb_agg(to_jsonb(d) ORDER BY code) FROM public.protected_dataset d;"))
const receipts=()=>JSON.parse(sql("SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY code,operation_id),'[]'::jsonb) FROM protected_contract_test.operation_receipts r;"))
const row=()=>rows().find(r=>r.code===A)
const snapshot=()=>({rows:rows(),receipts:receipts()})
const same=(a,b)=>{try{assert.deepEqual(a,b);return true}catch{return false}}
const operation=n=>'44444444-4444-4444-8444-'+String(n).padStart(12,'0')
function args(n,current=row()){
  return {p_code:A,p_contract_version:1,p_expected_generation:current.generation,
    p_expected_updated_at:current.updated_at,p_operation_id:operation(n),p_data:current.data}
}
const oldArgs=n=>{const {p_operation_id,...rest}=args(n);return rest}
async function request(name,auth,data,headers={}){
  const r=await fetch(url+'/rpc/'+name,{method:'POST',headers:{
    ...(auth?{Authorization:'Bearer '+auth}:{}),'Content-Type':'application/json',...headers},
    body:JSON.stringify(data)})
  const raw=await r.text()
  let body
  try{body=JSON.parse(raw)}catch{body=raw}
  return {status:r.status,body}
}
const legacy='protected_write_probe',writer='protected_write_receipt_probe'
const denied=r=>[400,401,403,404,405].includes(r.status)
let failures=0,checks=0
function check(label,pass){
  checks++
  if(pass)console.log('PASS #221 C3a '+label)
  else{failures++;console.log('FAIL #221 C3a '+label)}
}
async function unchanged(label,call,predicate){
  const before=snapshot()
  const response=await call()
  check(label,predicate(response)&&same(before,snapshot()))
}
const acl=JSON.parse(sql("SELECT jsonb_build_object("+
  "'client_legacy',has_function_privilege('authenticated','public.protected_write_probe(text,integer,integer,timestamptz,jsonb)','EXECUTE'),"+
  "'client_receipt',has_function_privilege('authenticated','public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb)','EXECUTE'),"+
  "'gateway_receipt',has_function_privilege('brewmate_protected_gateway','public.protected_write_receipt_probe(text,integer,integer,timestamptz,uuid,jsonb)','EXECUTE'),"+
  "'gateway_legacy',has_function_privilege('brewmate_protected_gateway','public.protected_write_probe(text,integer,integer,timestamptz,jsonb)','EXECUTE'),"+
  "'client_member',pg_has_role('authenticated','brewmate_protected_gateway','MEMBER'),"+
  "'anon_member',pg_has_role('anon','brewmate_protected_gateway','MEMBER'),"+
  "'service_member',pg_has_role('service_role','brewmate_protected_gateway','MEMBER'),"+
  "'gateway_table',has_any_column_privilege('brewmate_protected_gateway','public.protected_dataset','SELECT,INSERT,UPDATE') OR has_table_privilege('brewmate_protected_gateway','public.protected_dataset','DELETE,TRUNCATE'),"+
  "'gateway_private',has_schema_privilege('brewmate_protected_gateway','protected_contract_test','USAGE') OR has_table_privilege('brewmate_protected_gateway','protected_contract_test.operation_receipts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE'),"+
  "'gateway_elevated',EXISTS(SELECT 1 FROM pg_roles WHERE rolname='brewmate_protected_gateway' AND (rolcanlogin OR rolinherit OR rolbypassrls OR rolsuper OR rolcreatedb OR rolcreaterole)))"))
check('client legacy EXECUTE revoked',acl.client_legacy===false)
check('client receipt EXECUTE revoked',acl.client_receipt===false)
check('gateway narrow privileges',acl.gateway_receipt===true&&!acl.gateway_legacy&&!acl.client_member&&!acl.anon_member&&!acl.service_member&&!acl.gateway_table&&!acl.gateway_private&&!acl.gateway_elevated)
await unchanged('direct client legacy blocked',()=>request(legacy,client,oldArgs(1)),denied)
await unchanged('direct client receipt blocked',()=>request(writer,client,args(2)),denied)
await unchanged('spoofed role header blocked',()=>request(writer,client,args(3),{'x-role':gatewayRole,'x-user-id':alice,'request.jwt.claims':JSON.stringify({role:gatewayRole,sub:alice})}),denied)
await unchanged('wrong signature blocked',()=>request(writer,token(gatewayRole,alice,'synthetic-wrong-signature'),args(4)),denied)
await unchanged('anonymous writer blocked',()=>request(writer,null,args(5)),denied)
await unchanged('service role writer blocked',()=>request(writer,token('service_role',alice),args(6)),denied)
await unchanged('gateway legacy blocked',()=>request(legacy,gateway,oldArgs(7)),denied)
await unchanged('gateway foreign subject blocked',()=>request(writer,foreignGateway,args(8)),r=>r.status===200&&r.body.status==='not_found')
await unchanged('gateway missing subject blocked',()=>request(writer,token(gatewayRole),args(9)),r=>r.status===200&&r.body.status==='not_found')
await unchanged('client retains owner read',()=>request('protected_read_probe',client,{p_code:A,p_contract_version:1}),r=>r.status===200&&r.body.status==='ok'&&same(r.body.data,row().data))
await unchanged('foreign client cannot read',()=>request('protected_read_probe',token('authenticated',bob),{p_code:A,p_contract_version:1}),r=>r.status===200&&r.body.status==='not_found')

const before=snapshot(), previous=row(), intent=args(10,previous)
const committed=await request(writer,gateway,intent)
const after=row(),afterAll=snapshot()
check('gateway CAS and receipt commit exactly once',committed.status===200&&committed.body.status==='committed'&&
  after.generation===previous.generation+1&&same(after.data,previous.data)&&
  committed.body.committed_generation===after.generation&&committed.body.committed_updated_at===after.updated_at&&
  afterAll.receipts.length===before.receipts.length+1&&
  same(before.rows.filter(r=>r.code!==A),afterAll.rows.filter(r=>r.code!==A)))
await unchanged('gateway exact replay returns historical receipt',()=>request(writer,gateway,intent),r=>same(r,committed))
await unchanged('gateway stale token leaves no receipt',()=>request(writer,gateway,{...intent,p_operation_id:operation(11)}),r=>r.status===200&&r.body.status==='conflict')
await unchanged('gateway operation ID cannot change token',()=>request(writer,gateway,{...intent,p_expected_generation:after.generation,p_expected_updated_at:after.updated_at}),r=>r.status===200&&r.body.status==='operation_mismatch')
await unchanged('gateway operation ID cannot change payload',()=>request(writer,gateway,{...intent,p_data:{...intent.p_data,recipes:[]}}),r=>r.status===200&&r.body.status==='operation_mismatch')
console.log('#221 C3a fence checks '+(checks-failures)+'/'+checks)
assert.equal(failures,0,'gateway privilege fence mismatches')
