import {createServer} from 'node:http'
createServer((req,res)=>{
 if(req.url==='/__health'){res.writeHead(200);res.end('ok');return}
 if(req.url!=='/'){res.writeHead(404);res.end();return}
 res.writeHead(200,{'content-type':'text/html; charset=utf-8','cache-control':'no-store'})
 res.end('<!doctype html><html lang="en"><meta charset="utf-8"><title>Synthetic lab</title><h1>Synthetic IndexedDB lab</h1></html>')
}).listen(4173,'127.0.0.1')
