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
