import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('synthetic event reconciliation withholds advisory until the sealed sequence matches', () => {
  const suite = fileURLToPath(new URL('./event-recovery.node-check.mjs', import.meta.url));
  const output = execFileSync(process.execPath, ['--test', '--test-reporter=tap', suite], {
    encoding:'utf8', timeout:30000, maxBuffer:1024*1024,
  });
  expect(output).toMatch(/^# tests 12\r?$/m);
  expect(output).toMatch(/^# pass 12\r?$/m);
  expect(output).toMatch(/^# fail 0\r?$/m);
  expect(output).toMatch(/^# skipped 0\r?$/m);
}, 40000);
