import { DatabaseSync } from 'node:sqlite';
import { closeSync, lstatSync, openSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { compare } from '../harness-bench/compare.mjs';
import { exact } from '../harness-v2/run-binding.mjs';
import { convertBound } from './metric-to-run.mjs';

const LIMIT = 1024 * 1024;
const APP_ID = 0x42524d31;
const requireValid = ok => { if (!ok) throw new Error('INVALID_REGISTRY_INPUT'); };
const evidence = 'SUPPLIED_NOT_ATTESTED';
function readInput() {
  const chunks = []; let size = 0;
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    let done = false;
    const finish = error => {
      if (done) return;
      done = true; clearTimeout(timer);
      stdin.removeListener('data', data); stdin.removeListener('end', end);
      if (error) { stdin.destroy(); reject(error); return; }
      try { resolve(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch (err) { reject(err); }
    };
    const data = chunk => {
      size += chunk.length;
      if (size > LIMIT) finish(new Error('INPUT_TOO_LARGE'));
      else chunks.push(chunk);
    };
    const end = () => finish();
    const timer = setTimeout(() => finish(new Error('INPUT_TIMEOUT')), 5000);
    stdin.once('error', finish); stdin.once('end', end); stdin.on('data', data);
  });
}
function validateRecord(plan, approvedDigest, supplied) {
  requireValid(exact(supplied, ['assignment', 'approvedAssignmentSha', 'metric', 'identity']));
  const envelope = convertBound({ plan, approvedDigest, ...supplied });
  // Normalize the validated JSON numeric representation (including -0) before storage
  // and replay comparison, so the first process and the restarted one agree.
  supplied = JSON.parse(JSON.stringify(supplied));
  return { runId: envelope.runId, slot: `${envelope.row.pairId}:${envelope.row.variant}`, row: envelope.row, supplied };
}
function transact(db, operation) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = operation(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
function initialize(path, approvedDigest) {
  // Never replace an existing journal or silently recreate a missing journal on ingest/report.
  closeSync(openSync(path, 'wx', 0o600));
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA synchronous=FULL');
    return transact(db, () => {
      db.exec(`PRAGMA application_id=${APP_ID}; PRAGMA user_version=1;
        CREATE TABLE registry (id INTEGER PRIMARY KEY CHECK(id=1), plan_sha TEXT NOT NULL, conflict TEXT) STRICT;
        CREATE TABLE runs (run_id TEXT PRIMARY KEY NOT NULL, slot TEXT UNIQUE NOT NULL, supplied TEXT NOT NULL) STRICT;`);
      db.prepare('INSERT INTO registry (id,plan_sha) VALUES (1,?)').run(approvedDigest);
      return { status:'INITIALIZED', planSha:approvedDigest, evidence };
    });
  } finally { db.close(); }
}
function registry(path, command, plan, approvedDigest, incoming) {
  requireValid(lstatSync(path).isFile());
  // QA owns a trusted local directory; this is not a race-proof path sandbox.
  const db = new DatabaseSync(path);
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL');
    return transact(db, () => {
      requireValid(db.prepare('PRAGMA application_id').get().application_id === APP_ID && db.prepare('PRAGMA user_version').get().user_version === 1);
      const meta = db.prepare('SELECT plan_sha, conflict FROM registry WHERE id=1').get();
      requireValid(meta?.plan_sha === approvedDigest);
      if (meta.conflict !== null) {
        const conflict = JSON.parse(meta.conflict);
        requireValid(exact(conflict,['status','reason','runIds','planSha','evidence']) && conflict.status === 'CONFLICT' && conflict.planSha === approvedDigest && conflict.evidence === evidence && ['RUN_ID_CONFLICT','SLOT_CONFLICT'].includes(conflict.reason) && Array.isArray(conflict.runIds));
        return conflict;
      }
      const byId = new Map(), bySlot = new Map();
      for (const stored of db.prepare('SELECT run_id, slot, supplied FROM runs').iterate()) {
        const record = validateRecord(plan, approvedDigest, JSON.parse(stored.supplied));
        requireValid(record.runId === stored.run_id && record.slot === stored.slot && !byId.has(record.runId) && !bySlot.has(record.slot));
        byId.set(record.runId, record); bySlot.set(record.slot, record);
      }
      if (command === 'report') return compare(plan, [...byId.values()].map(r=>r.row), approvedDigest);
      const added = []; let replayedRuns = 0;
      const quarantine = (reason, runIds) => {
        // No incoming rows have been written yet. Persist only the conflict latch.
        const result = { status:'CONFLICT', reason, runIds:[...new Set(runIds)].sort(), planSha:approvedDigest, evidence };
        db.prepare('UPDATE registry SET conflict=? WHERE id=1').run(JSON.stringify(result));
        return result;
      };
      for (const record of incoming) {
        const seen = byId.get(record.runId);
        if (seen) {
          if (!isDeepStrictEqual(seen.supplied, record.supplied)) return quarantine('RUN_ID_CONFLICT',[record.runId]);
          replayedRuns++; continue;
        }
        const occupied = bySlot.get(record.slot);
        if (occupied) return quarantine('SLOT_CONFLICT',[occupied.runId,record.runId]);
        byId.set(record.runId,record); bySlot.set(record.slot,record); added.push(record);
      }
      // Reject any unreportable snapshot (e.g. overflowing totals) before writes.
      compare(plan,[...byId.values()].map(r=>r.row),approvedDigest);
      const insert = db.prepare('INSERT INTO runs (run_id,slot,supplied) VALUES (?,?,?)');
      for (const r of added) insert.run(r.runId,r.slot,JSON.stringify(r.supplied));
      return { status:'RECORDED', planSha:approvedDigest, insertedRuns:added.length, replayedRuns, storedRuns:byId.size, evidence };
    });
  } finally { db.close(); }
}
try {
  const [command,path,...extra] = process.argv.slice(2);
  requireValid(['init','ingest','report'].includes(command) && typeof path === 'string' && isAbsolute(path) && extra.length === 0);
  const input = await readInput();
  requireValid(exact(input,command === 'ingest' ? ['plan','approvedDigest','runs'] : ['plan','approvedDigest']));
  const {plan,approvedDigest,runs} = input;
  compare(plan,[],approvedDigest);
  let incoming = [];
  if (command === 'ingest') {
    requireValid(Array.isArray(runs) && runs.length > 0 && runs.length <= 64);
    // Validate the entire incoming batch even if an earlier record conflicts.
    incoming = runs.map(r=>validateRecord(plan,approvedDigest,r));
  }
  const result = command === 'init' ? initialize(path,approvedDigest) : registry(path,command,plan,approvedDigest,incoming);
  console.log(JSON.stringify(result));
  process.exitCode = ['INITIALIZED','RECORDED','COMPLETE_NO_OBSERVED_REGRESSION'].includes(result.status) ? 0 : 1;
} catch {
  console.log(JSON.stringify({status:'ERROR',reason:'INVALID_REGISTRY_INPUT_OR_STATE'})); process.exitCode=2;
}
