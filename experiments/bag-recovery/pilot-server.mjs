import http from 'node:http'
import { readFile } from 'node:fs/promises'
import { dirname,join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripTypeScriptTypes } from 'node:module'
const root=dirname(fileURLToPath(import.meta.url))
const allow=new Map([
  ['/','pilot-index.html'],['/experiments/bag-recovery/pilot-page.mjs','pilot-page.mjs'],
  ['/experiments/bag-recovery/bagCupPilot.ts','bagCupPilot.ts'],
  ['/experiments/bag-recovery/bagRecovery','bagRecovery.ts'],
  ['/experiments/bag-recovery/bagRecovery.ts','bagRecovery.ts'],
  ['/src/beans/bagInventory','../../src/beans/bagInventory.ts'],
])
http.createServer(async(req,res)=>{
  const file=allow.get(req.url)
  if(req.method!=='GET'||!file){res.writeHead(404);res.end();return}
  try{
    let bytes=await readFile(join(root,file),'utf8')
    if(file.endsWith('.ts'))bytes=stripTypeScriptTypes(bytes)
    res.writeHead(200,{'Content-Type':file.endsWith('.html')?'text/html; charset=utf-8':'text/javascript; charset=utf-8',
      'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; connect-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",'X-Content-Type-Options':'nosniff'})
    res.end(bytes)
  }catch(error){console.error(error);res.writeHead(500);res.end()}
}).listen(43149,'127.0.0.1',()=>console.log('Synthetic cup pilot only: 127.0.0.1:43149'))
