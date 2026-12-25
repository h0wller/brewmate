import {test} from 'node:test'
import assert from 'node:assert/strict'
import {decodeCTC,components,mergeRows,scoreText,scoreFields} from './core.mjs'
test('CTC blank separates identical glyphs; duplicates collapse',()=>{
 // classes blank, A, B, space.
 const scores=[0,1,1,0,1,2,3].flatMap(k=>[.01,.01,.01,.01].map((x,i)=>i===k?.97:x))
 assert.equal(decodeCTC(scores,[1,7,4],['A','B']).text,'AAB ')
})
test('CTC mismatch and nonfinite fail closed',()=>{
 assert.throws(()=>decodeCTC([0,1],[1,1,2],['A','B']),/SHAPE/)
 assert.throws(()=>decodeCTC([0,1,NaN,0],[1,1,4],['A','B']),/NONFINITE/)
})
test('DB connected component boxes, unclip bounds, reject low scores',()=>{
 const w=30,h=20,map=new Float32Array(w*h)
 for(let y=2;y<7;y++)for(let x=2;x<15;x++)map[y*w+x]=.9
 for(let y=12;y<16;y++)for(let x=2;x<15;x++)map[y*w+x]=.4
 const b=components(map,w,h)
 assert.equal(b.length,1);assert(b[0].x0>=0&&b[0].y0>=0&&b[0].x1<=w&&b[0].y1<=h)
 assert.throws(()=>components(map,1,h),/BAD_MAP/)
})
test('merge aligned fragments, not separate rows or distant columns',()=>{
 const b=mergeRows([{x0:1,x1:10,y0:2,y1:8,score:.8},{x0:13,x1:20,y0:1,y1:8,score:.9},{x0:60,x1:70,y0:2,y1:8,score:.9},{x0:1,x1:10,y0:20,y1:28,score:.9}],100,100)
 assert.equal(b.length,3); assert.equal(b[0].x1,20)
})
test('CER ignores whitespace runs, not confusable glyphs or punctuation',()=>{
 assert.equal(scoreText('Я  А','Я\nА').cer,0)
 assert.equal(scoreText('Я А','Я A').edits,1)
 assert.equal(scoreText('a','').cer,1)
 assert.equal(scoreText('','noise').cer,null)
})
test('strict fields distinguish correct, wrong, missing, false fill and known missing',()=>{
 const s=scoreFields({name:'Luna',origin:'Peru',variety:'Bourbon'},{name:'Lu',origin:'Peru',process:'washed'})
 assert.equal(s.name.grade,'wrong');assert.equal(s.origin.grade,'correct');assert.equal(s.variety.grade,'missing');assert.equal(s.process.grade,'false-fill');assert.equal(s.roastDate.grade,'absent-correct')
})
