// Run from this directory. Never synthesize or shorten a response.
import assert from 'node:assert/strict'
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {join} from 'node:path'

const json=file=>JSON.parse(readFileSync(file,'utf8'))
assert.equal(execFileSync('sha256sum',['evidence.json'],{encoding:'utf8'}).split(' ')[0],
  '8aaed83d61b23e3a3089c19583ac700bace269590001d76312d43d57524e9511')
const freeze='871c801fd3b537098a911b40c977eb07b7682aff'
for(const file of ['README.md','cases.json','generic.jsonl','freeze.sha256']){
  assert.deepEqual(readFileSync(file),execFileSync('git',['show',freeze+':experiments/enso-holdout16/'+file]))
}
const corpus=json('cases.json'), evidence=json('evidence.json')
const generic=readFileSync('generic.jsonl','utf8').trim().split('\n').map(s=>JSON.parse(s))
assert.equal(evidence.freeze,freeze)
assert.equal(evidence.base,execFileSync('git',['rev-parse',freeze+'^'],{encoding:'utf8'}).trim())
assert.deepEqual(generic,corpus.cases.map(({id,prompt})=>({id,prompt})))
assert.equal(new Set(generic.map(r=>r.id)).size,16)
assert.equal(new Set(generic.map(r=>r.prompt)).size,16)
assert.deepEqual(evidence.rows.map(r=>r.id),generic.map(r=>r.id))
for(const m of ['v60','hario-switch','moccamaster','espresso'])assert.equal(corpus.cases.filter(c=>c.method===m).length,4)
const eligible=new Set()
for(const row of evidence.rows){
  if(row.text!==undefined)assert.equal(row.words,row.text.match(/\S+/gu)?.length??0)
  if(row.status==='NOT EVALUABLE'){
    assert.ok(row.issues.length)
    console.log(row.id,row.issues)
    continue
  }
  assert.equal(row.status,'captured')
  assert.deepEqual(row.issues,[])
  assert.ok(row.words>0&&row.words<=corpus.wordBudget)
  assert.ok(row.before&&row.before===row.after)
  assert.deepEqual(row.writes,[])
  eligible.add(row.id)
}
console.log('Candidate inputs:',eligible.size,'of',generic.length)
// Optional local export for the prior packet builder. No answers from a generic model are bundled.
if(process.argv[2]){
  const dir=process.argv[2]
  mkdirSync(dir)
  const save=(name,value)=>writeFileSync(join(dir,name),JSON.stringify(value,null,2)+'\n',{flag:'wx'})
  save('subset.json',{wordBudget:corpus.wordBudget,cases:generic.filter(c=>eligible.has(c.id))})
  save('product.json',{scope:'full-ui',answers:evidence.rows.filter(r=>eligible.has(r.id)).map(({id,text})=>({id,text:text.replace(/^Enso · следующая чашка\n/u,'Следующая чашка\n')}))})
}
