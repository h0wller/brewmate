import {test} from 'node:test'
import assert from 'node:assert/strict'
import {summarizePrivate} from './summarize-private.mjs'
import {fields} from './metrics.mjs'
const label={id:'secret-label-name',script:'mixed',conditions:['glare'],fieldStates:Object.fromEntries(fields.map(f=>[f,f==='name'?'ambiguous':'present'])),textComplete:true};
function report(){const rows=[];for(const engine of ['fresh','retained'])for(const phase of ['cold','warm','offline'])rows.push({impl:'chromium',engine,phase,repeat:0,id:label.id,status:'ok',totalMs:100,jpegHash:'secret-hash',rawResult:{text:'private raw text'},fields:{name:'private value'},fieldScores:Object.fromEntries(fields.map(f=>[f,{grade:f==='name'?'false-fill':'correct',actual:'private value'}])),textScore:{chars:100,edits:2}});return {corpus:{kind:'synthetic',count:1,labels:[label]},rows,browser:[{impl:'chromium',offlineServerRequests:[],pageErrors:[]}],warmRepeats:1,outside:[]}}
test('aggregate preserves ambiguous failures and paired exactness but omits labels, values, hashes',()=>{const r=summarizePrivate(report());assert.equal(r.paired,3);assert.equal(r.mismatched,0);assert.equal(r.groups[0].fieldCounts.ambiguousFilled,1);assert.equal(r.groups[0].cer,.02);const str=JSON.stringify(r);for(const value of [label.id,'private raw text','private value','secret-hash'])assert(!str.includes(value));assert.match(r.releaseGate,/NOT EVALUATED/)});
test('missing or failed readings not counted as successful comparisons',()=>{const r=report();r.rows.pop();r.rows[0].status='error';const out=summarizePrivate(r);assert.equal(out.missing,1);assert.equal(out.unpaired,2);assert.equal(out.paired,1);assert.equal(out.groups[0].failed,1);assert.equal(out.groups[0].medianMs,null)});
test('duplicate observations rejected',()=>{const r=report();r.rows.push(r.rows[0]);assert.throws(()=>summarizePrivate(r),/Duplicate trial/)});

test('missing requested browser remains missing, not excluded',()=>{const r=report();r.requestedBrowsers=['chromium','webkit'];const out=summarizePrivate(r);assert.equal(out.missing,6);assert.equal(out.unpaired,3)});
