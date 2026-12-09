import { createServer } from 'node:http'
import { readFileSync, existsSync, statSync } from 'node:fs'
import { resolve, extname, sep } from 'node:path'
import { createHash } from 'node:crypto'
const root=resolve(process.env.QA_LEGACY_DIST)
const html=readFileSync(resolve(root,'index.html'),'utf8')
const entry=html.match(/<script[^>]+src="([^"]+\.js)"[^>]*>/)?.[1]
if(!entry)throw new Error('Missing legacy entry')
const manifest={entry,sha256:createHash('sha256').update(readFileSync(resolve(root,'.'+entry))).digest('hex')}
console.log('QA131_RELEASE_BUILD',JSON.stringify(manifest))
const types={'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.webmanifest':'application/manifest+json','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2'}
createServer((req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1:4173')
 const send=(status,body,type)=>{res.writeHead(status,{'content-type':type,'cache-control':'no-store'});res.end(req.method==='HEAD'?undefined:body)}
 if(url.pathname==='/__health')return send(200,JSON.stringify(manifest),'application/json')
 if(url.pathname==='/api/qa131-recovery')return send(200,'<!doctype html><html lang="en"><meta charset="utf-8"><title>QA recovery</title><h1>QA inert recovery document</h1></html>','text/html')
 if(url.pathname==='/lab')return send(200,'<!doctype html><html lang="en"><meta charset="utf-8"><title>Capture lab</title><h1>Raw capture lab</h1></html>','text/html')
 if(url.pathname==='/')return send(200,html,'text/html')
 const file=resolve(root,'.'+url.pathname)
 if(file.startsWith(root+sep)&&existsSync(file)&&statSync(file).isFile())return send(200,readFileSync(file),types[extname(file)]??'application/octet-stream')
 return send(404,'Not found','text/plain')
}).listen(4173,'127.0.0.1')
