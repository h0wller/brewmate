import { readSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const hash = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const fields = ['seq', 'state', 'action', 'kind', 'outcome'];
const invalid = () => { throw new Error('INVALID_EVENTS'); };
const eligible = e => e.state !== null && (e.kind === 'read' && e.outcome !== 'unknown' || e.kind === 'test' && e.outcome === 'failed');
const same = (a, b) => a.action === b.action && a.kind === b.kind && a.outcome === b.outcome;

export function analyze(events) {
  if (!Array.isArray(events) || events.length > 256) invalid();
  let previous = 0;
  for (const e of events) {
    if (!e || typeof e !== 'object' || Object.keys(e).length !== fields.length || !fields.every(k => Object.hasOwn(e, k)) || !Number.isSafeInteger(e.seq) || e.seq <= previous || !(e.state === null || hash(e.state)) || !hash(e.action) || !['read', 'test', 'other'].includes(e.kind) || !['succeeded', 'failed', 'unknown'].includes(e.outcome)) invalid();
    previous = e.seq;
  }
  const end = events.length - 1;
  if (end < 0 || !eligible(events[end])) return { status: 'NO_SIGNAL' };
  let start = end;
  while (start > 0 && eligible(events[start - 1]) && events[start - 1].state === events[end].state && events[start - 1].seq + 1 === events[start].seq) start--;
  for (let period = 1; period <= 3; period++) {
    let repeats = 1;
    while (end + 1 - (repeats + 1) * period >= start) {
      const offset = end + 1 - (repeats + 1) * period;
      if (!events.slice(offset, offset + period).every((e, i) => same(e, events[end + 1 - period + i]))) break;
      repeats++;
    }
    if (repeats >= 3) return { status: 'WARN', period, repeats, firstSeq: events[end + 1 - repeats * period].seq, lastSeq: events[end].seq };
  }
  return { status: 'NO_SIGNAL' };
}

function readInput() {
  const max = 128 * 1024;
  const bytes = Buffer.alloc(max + 1);
  let used = 0;
  while (used < bytes.length) {
    const n = readSync(0, bytes, used, bytes.length - used, null);
    if (n === 0) return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used));
    used += n;
  }
  invalid();
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const input = readInput();
    console.log(JSON.stringify(analyze(JSON.parse(input))));
  } catch {
    console.log(JSON.stringify({ status: 'ERROR', reason: 'INVALID_EVENTS_OR_INPUT' }));
    process.exitCode = 2;
  }
}
