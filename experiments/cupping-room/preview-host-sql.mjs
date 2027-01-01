// Render a fixed, ephemeral Google-host preview namespace. No database calls,
// no secrets, no arbitrary namespace or command-line substitutions.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const previewHostNamespace = 'bm_cupping_preview_host'
const source = [
  ['deployment-storage.sql','997ac28853e883b440dc5a998f6fd97e0034903365e5f8260734e9c1ae5d8578'],
  ['host-accounts.sql','dffc2a4e0c5ac924a768448d5b2cb7ae7296cd0afbfe431643a0ebf181b8c091'],
  ['host-self-service.sql','4c540f9e7cedfd536a2a7480f6e7fb0461457775c0aeaa28eb844074ae8e4c50'],
]
export function renderPreviewHostSql() {
  const statements=source.map(([name,expected])=>{
    const bytes=readFileSync(new URL(name,import.meta.url))
    if(createHash('sha256').update(bytes).digest('hex')!==expected)throw new Error(`Review new SQL source before preview generation: ${name}`)
    const sql=bytes.toString('utf8')
    if((sql.match(/pg_advisory_xact_lock\(284, 138\)/g)??[]).length!==1)throw new Error(`Unexpected production lock shape: ${name}`)
    const isolated=sql.replaceAll('bm_cupping_v1',previewHostNamespace).replaceAll('pg_advisory_xact_lock(284, 138)','pg_advisory_xact_lock(284, 139)').replace(/^(?:BEGIN|COMMIT);\s*$/gm,'')
    if(/bm_cupping_v1|pg_advisory_xact_lock\(284, 138\)/.test(isolated))throw new Error('Production namespace escaped transform')
    return isolated
  })
  return '-- Isolated Preview only. Apply once; existing production schema/RPC untouched.\nBEGIN;\n'+statements.join('\n')+'\nCOMMIT;\n'
}
if(process.argv[1]===fileURLToPath(import.meta.url))process.stdout.write(renderPreviewHostSql())
