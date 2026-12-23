// #221 C3b1: loopback-only disposable HTTP gateway experiment.
// Not a deployed route or production auth implementation.
import { createServer } from 'node:http'
import { inspectBufferedRawRequest, MAX_BUFFERED_BYTES as MAX_BYTES } from './protected_raw_admission.mjs'
import { safeWireClocks } from '../../../src/migration/protectedClockInspection.ts'
const KEYS = ['p_code','p_contract_version','p_expected_generation','p_expected_updated_at','p_operation_id','p_data']
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

function validEnvelope(value) {
  return object(value) && Object.keys(value).length === KEYS.length &&
    KEYS.every(k=>Object.hasOwn(value,k)) &&
    typeof value.p_code === 'string' && value.p_code.length>=1 && value.p_code.length<=128 &&
    value.p_contract_version === 1 &&
    Number.isInteger(value.p_expected_generation) && value.p_expected_generation>=1 && value.p_expected_generation<=2147483647 &&
    typeof value.p_expected_updated_at === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value.p_expected_updated_at) &&
    Number.isFinite(Date.parse(value.p_expected_updated_at)) &&
    typeof value.p_operation_id === 'string' && UUID.test(value.p_operation_id) &&
    object(value.p_data)
}
function send(res,status,body) {
  res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Connection':'close'})
  res.end(JSON.stringify(body))
}
async function boundedBody(req) {
  const size=req.headers['content-length']
  if(size!==undefined && (!/^\d+$/.test(size)||Number(size)>MAX_BYTES))return null
  let total=0
  const chunks=[]
  for await(const chunk of req.iterator({destroyOnReturn:false})){
    total+=chunk.length
    if(total>MAX_BYTES)return null
    chunks.push(chunk)
  }
  return Buffer.concat(chunks,total)
}
const refused = new Set([
  'unsupported_contract','invalid_token','not_found','conflict','generation_exhausted',
  'invalid_snapshot','invalid_collection','invalid_markers','invalid_id','duplicate_id',
  'live_retired_id','retired_marker_removed','retired_marker_rollback','missing_retirement',
  'collection_changed','invalid_extraction','duplicate_extraction_id','unverified_cup',
  'extraction_collection_removed','extraction_removed','immutable_extraction_changed',
  'invalid_retirement_ledger','live_retired_extraction','retirement_ledger_removed',
  'retirement_entry_removed','retirement_entry_changed','extraction_removed_without_parent_retirement',
  'invalid_parent_revision','stale_parent_retirement','missing_observation_retirement',
  'retirement_witness_mismatch','fabricated_observation_retirement','invalid_operation','operation_mismatch',
  'receipt_version_mismatch','invalid_json','ambiguous_json','invalid_encoding','unsupported_jsonb','raw_json_limit',
])
export function createProtectedGateway({verifyUser,forward}) {
  const server=createServer({requestTimeout:5000,headersTimeout:5000,connectionsCheckingInterval:1000},async(req,res)=>{
    try{
      if(req.method!=='POST'||req.url!=='/protected-write')return send(res,404,{status:'not_found'})
      if(req.headers['content-type']!=='application/json'||req.headers['content-encoding']!==undefined)
        return send(res,415,{status:'unsupported_media'})
      const subject=await verifyUser(req.headers.authorization)
      if(typeof subject!=='string'||!UUID.test(subject))return send(res,401,{status:'not_authorized'})
      const raw=await boundedBody(req)
      if(raw===null)return send(res,413,{status:'raw_json_limit'})
      // Validate original bytes before any full JSON decoding. Only the
      // owned, validated snapshot may reach the trusted receipt transport.
      const admission=inspectBufferedRawRequest(raw)
      if(admission.status!=='ok')
        return send(res,admission.status==='raw_json_limit'?413:400,{status:admission.status})
      let value
      try{value=JSON.parse(admission.decoded)}catch{return send(res,400,{status:'invalid_json'})}
      if(!validEnvelope(value))return send(res,400,{status:'invalid_request'})
      if(!safeWireClocks(value.p_data))return send(res,400,{status:'unsafe_timestamp'})
      const response=await forward(subject,admission.snapshot)
      const body=response?.body
      if(response?.status!==200||!object(body))return send(res,502,{status:'upstream_failure'})
      if(body.status==='committed'&&Number.isSafeInteger(body.committed_generation)&&body.committed_generation>=1&&
        typeof body.committed_updated_at==='string'&&Number.isFinite(Date.parse(body.committed_updated_at)))
        return send(res,200,{status:'committed',committed_generation:body.committed_generation,committed_updated_at:body.committed_updated_at})
      if(refused.has(body.status))return send(res,200,{status:body.status})
      return send(res,502,{status:'upstream_failure'})
    }catch{
      if(!res.headersSent&&!res.destroyed)send(res,502,{status:'upstream_failure'})
      else res.destroy()
    }
  })
  server.setTimeout(5000,socket=>socket.destroy())
  return server
}
