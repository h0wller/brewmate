import test from 'node:test'
import assert from 'node:assert/strict'
import {selectSecondaryCrops,reviewSecondReading,cancelSecondaryCrops} from './decision.mjs'

const row=(text,score=.7,cropId='c1',more={})=>({photoId:'photo-A',cropId,text,score,role:'unknown',...more})
const policy={enabled:true,available:true,aborted:false}
const select=(...rows)=>selectSecondaryCrops(rows,policy)
test('select only a bounded uncertain Cyrillic row',()=>{
  let found=select(row('РУАНДА',.7))
  assert.equal(found.length,1);assert.equal(found[0].reason,'low-cyrillic-confidence')
  assert.equal(select(row('КЕНИЯ',.99)).length,0)
  assert.equal(select(row('РУAНДА',.99))[0].reason,'mixed-cyrillic-majority')
})
test('Latin names, Latin-majority mixtures, dates, amounts and protected roles are not routed',()=>{
  for(const candidate of [row('Amber Hil'),row('FОРЕST',.5),row('РУАНДА 25.12.2026'),row('ДАТА ОБЖАРКИ'),row('ЯНВАРЬ'),row('ОБЖАРКА 250 г'),row('РУАНДА',.7,'c1',{role:'protected'}),row('РУАНДА',.7,'c1',{role:'roast-date'}),row('РУАНДА',.7,'c1',{role:'latin-name'})])assert.equal(select(candidate).length,0)
})
test('disabled, unavailable, cancelled, malformed and duplicate crops fail closed',()=>{
  const example=row('КЕНИЯ')
  for(const flags of [{...policy,enabled:false},{...policy,available:false},{...policy,aborted:true},{}])assert.deepEqual(selectSecondaryCrops([example],flags),[])
  for(const list of [[example,example],[example,row('КЕНИЯ',NaN,'c2')],[example,row('КЕНИЯ',1.1,'c2')],[example,row('КЕНИЯ',.5,'c2',{photoId:'other'})],[example,{...example,cropId:''}],[example,row('А'.repeat(513),.7,'c2')]])assert.deepEqual(select(...list),[])
  const sparse=[];sparse.length=2;sparse[1]=example;assert.deepEqual(selectSecondaryCrops(sparse,policy),[])
  assert.deepEqual(select(...Array.from({length:257},(_,i)=>row('КЕНИЯ',.7,'c'+i))),[])
})
test('candidate budget deterministic, no destructive reordering or mutation',()=>{
  const rows=Array.from({length:10},(_,i)=>Object.freeze(row('КЕНИЯ',.7,'c'+i)))
  const before=JSON.stringify(rows)
  assert.deepEqual(select(...Object.freeze(rows)).map(x=>x.cropId),['c0','c1','c2','c3'])
  assert.equal(JSON.stringify(rows),before)
})
test('different valid v6 output only creates review alternative; primary stays verbatim regardless of score',()=>{
  const primary=row('РУAНДА',.7),[ticket]=select(primary)
  const alternative={...primary,text:'РУАНДА',score:.99}
  const out=reviewSecondReading(primary,ticket,alternative,policy)
  assert.equal(out.kind,'review-only')
  assert.equal(out.primary.text,'РУAНДА');assert.equal(out.alternative.text,'РУАНДА')
  assert.equal(out.canAutoApply,false)
})
test('same text is agreement without replacing source text',()=>{
  const primary=row('КЕНИЯ',.7),[ticket]=select(primary)
  const out=reviewSecondReading(primary,ticket,{...primary,score:.99},policy)
  assert.equal(out.kind,'agreement');assert.equal(out.primary.score,.7);assert.equal(out.canAutoApply,false)
})
test('reject other photo/crop, changed primary, invalid ticket, cancellation, Latin or numeric alternative',()=>{
  const primary=row('РУАНДА',.7)
  for(const next of [{...primary,photoId:'other'},{...primary,cropId:'c2'},{...primary,text:'Rwanda'},{...primary,text:'РУАНДА 2026'},{...primary,text:'ДАТА ОБЖАРКИ'},{...primary,text:'КЕНИЯ',score:NaN}]){
    const [ticket]=select(primary)
    assert.equal(reviewSecondReading(primary,ticket,next,policy).kind,'keep-primary')
  }
  assert.equal(reviewSecondReading({...primary,text:'КЕНИЯ'},select(primary)[0],primary,policy).kind,'keep-primary')
  assert.equal(reviewSecondReading(primary,{...select(primary)[0],reason:'invented'},primary,policy).kind,'keep-primary')
  assert.equal(reviewSecondReading(primary,select(primary)[0],primary,{...policy,aborted:true}).kind,'keep-primary')
})

test('a selected crop can be reviewed once; an equivalent new ticket is not a transferable capability',()=>{
  const primary=row('КЕНИЯ'),[ticket]=select(primary)
  const next={...primary,text:'КЕНИА',score:.8}
  assert.equal(reviewSecondReading(primary,{...ticket},next,policy).kind,'keep-primary')
  assert.equal(reviewSecondReading(primary,ticket,next,policy).kind,'review-only')
  assert.equal(reviewSecondReading(primary,ticket,next,policy).kind,'keep-primary')
})

test('cancelled or invalid first review permanently consumes the issued crop ticket',()=>{
  const primary=row('КЕНИЯ'),next={...primary,text:'КЕНИА',score:.8}
  for(const first of [
    ticket=>reviewSecondReading(primary,ticket,next,{...policy,aborted:true}),
    ticket=>reviewSecondReading({...primary,text:'ДРУГОЙ'},ticket,next,policy),
    ticket=>reviewSecondReading(primary,ticket,{...next,score:NaN},policy),
  ]){
    const [ticket]=select(primary)
    assert.equal(first(ticket).kind,'keep-primary')
    assert.equal(reviewSecondReading(primary,ticket,next,policy).kind,'keep-primary')
  }
})

test('scan cancellation revokes unsubmitted tickets',()=>{
  const primary=row('КЕНИЯ'),[ticket]=select(primary)
  cancelSecondaryCrops([ticket])
  assert.equal(reviewSecondReading(primary,ticket,{...primary,text:'КЕНИА'},policy).kind,'keep-primary')
})
