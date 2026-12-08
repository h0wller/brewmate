import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { reconcileEvents } from './event-recovery.mjs';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const assignment = {version:1, runId:'00000000-0000-4000-8000-000000000001', issue:218, startedAt:'2026-01-01T00:00:00.000Z', pairId:'p1', variant:'candidate', position:2, planSha:'a'.repeat(64), variantSha:'b'.repeat(40), taskSha:'c'.repeat(40), model:'fixture', environmentSha:'d'.repeat(40), tokenLimit:1000, wallMs:1000};
const approvedAssignmentSha = hash(Object.fromEntries(Object.entries(assignment).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)));
const sessionId = 'e'.repeat(64);
const binding = {runId:assignment.runId, assignmentSha:approvedAssignmentSha, sessionId};
const event = (seq, overrides={}) => ({seq, state:'f'.repeat(64), action:'1'.repeat(64), kind:'read', outcome:'succeeded', ...overrides});
const row = e => ({...binding, event:e});
const seal = events => ({version:1, ...binding, finalSeq:events.length, eventsSha:hash(events)});
const input = (observed, recovered, end) => ({version:1, assignment, approvedAssignmentSha, sessionId, observed:observed.map(row), recovered:recovered.map(row), seal:end});
const a = event(1), b = event(2), c = event(3);
const all = [a,b,c];
const complete = reconcile => {assert.equal(reconcile.status,'COMPLETE');assert.equal(reconcile.evidence,'SUPPLIED_NOT_ATTESTED');assert.equal(reconcile.uniqueEvents,3);assert.equal(reconcile.advisory.status,'WARN');assert.equal(reconcile.advisory.repeats,3);};
const noAdvisory = (r,status) => {assert.equal(r.status,status);assert.equal(Object.hasOwn(r,'advisory'),false);};
const invalid = x => assert.throws(()=>reconcileEvents(x), /INVALID_EVENT_RECOVERY/);

test('lost middle recovered from unordered snapshot; existing detector sees all three events',()=>{
  const r = reconcileEvents(input([c,a],[b],seal(all)));complete(r);assert.equal(r.recoveredEvents,1);assert.equal(r.replayedEvents,0);
});
test('lost prefix and tail are detectable with a supplied terminal seal',()=>{
  const r = reconcileEvents(input([b],[],seal(all)));noAdvisory(r,'INCOMPLETE');assert.deepEqual(r.missingSeqs,[1,3]);
  const tail = reconcileEvents(input([a,b],[],seal(all)));noAdvisory(tail,'INCOMPLETE');assert.deepEqual(tail.missingSeqs,[3]);
});
test('without terminal evidence a contiguous snapshot cannot be declared complete',()=>{
  const r = reconcileEvents(input(all,[],null));noAdvisory(r,'UNSEALED');assert.deepEqual(r.missingSeqs,[]);
});
test('duplicates, reordered keys and full retry leave one event per sequence',()=>{
  const reversed = Object.fromEntries(Object.entries(b).reverse());
  const x = input([a,b,b],[c,reversed,a],seal(all));const r = reconcileEvents(x);complete(r);assert.equal(r.replayedEvents,3);assert.equal(r.recoveredEvents,1);assert.deepEqual(reconcileEvents(x),r);
});
test('different payload at same sequence is conflict; no first/last wins',()=>{
  const r = reconcileEvents(input(all,[event(2,{outcome:'failed'})],seal(all)));noAdvisory(r,'CONFLICT');assert.equal(r.reason,'SEQ_CONFLICT');assert.equal(r.seq,2);
});
test('a recovered intervening other action prevents a false loop warning',()=>{
  const real = [a,event(2,{kind:'other'}),c];const r = reconcileEvents(input([a,c],[real[1]],seal(real)));assert.equal(r.status,'COMPLETE');assert.deepEqual(r.advisory,{status:'NO_SIGNAL'});
});
test('correct count but altered content fails the terminal digest',()=>{
  const r = reconcileEvents(input([a,event(2,{action:'2'.repeat(64)}),c],[],seal(all)));noAdvisory(r,'CONFLICT');assert.equal(r.reason,'SEAL_DIGEST_MISMATCH');
});
test('events beyond sealed terminal sequence cannot be silently ignored',()=>{
  const r = reconcileEvents(input([...all,event(4)],[],seal(all)));noAdvisory(r,'CONFLICT');assert.equal(r.reason,'SEQ_AFTER_SEAL');
});
test('cross-run, cross-session, mismatched seal and altered assignment pin are invalid',()=>{
  for(const field of ['runId','assignmentSha','sessionId']){const x=input(all,[],seal(all));x.observed[0][field]='wrong';invalid(x);const y=input(all,[],seal(all));y.seal[field]='wrong';invalid(y);}
  const x=input(all,[],seal(all));x.assignment={...assignment,issue:219};invalid(x);
});
test('validate the full batch before reporting conflicts; malformed event cannot be masked',()=>{
  const x=input([a,event(1,{outcome:'failed'})],[event(2,{raw:'not permitted'})],seal(all));invalid(x);
  invalid(input([event(0)],[],null));invalid(input([event(257)],[],null));invalid(input([event(1,{outcome:'unknown',state:undefined})],[],null));
  invalid(input([event({toString:null,valueOf:null})],[],null));
});
test('empty sealed session differs from unknown empty session; unknown stays unknown',()=>{
  const r=reconcileEvents(input([],[],seal([])));assert.equal(r.status,'COMPLETE');assert.equal(r.uniqueEvents,0);assert.deepEqual(r.advisory,{status:'NO_SIGNAL'});noAdvisory(reconcileEvents(input([],[],null)),'UNSEALED');
  const unknown=event(2,{state:null,outcome:'unknown'});const x=reconcileEvents(input([a,c],[unknown],seal([a,unknown,c])));assert.equal(x.status,'COMPLETE');assert.deepEqual(x.advisory,{status:'NO_SIGNAL'});
});
test('bounded arrays and sequence numbers; two full 256-event copies are allowed',()=>{
  const rows=Array.from({length:256},(_,i)=>event(i+1));const r=reconcileEvents(input(rows,rows,seal(rows)));assert.equal(r.status,'COMPLETE');assert.equal(r.uniqueEvents,256);assert.equal(r.replayedEvents,256);
  invalid(input(rows,[...rows,a],seal(rows)));const x=input(all,[],seal(all));x.seal.finalSeq=257;invalid(x);const y=input(all,[],seal(all));delete y.observed[1];invalid(y);
});
