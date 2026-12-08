import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('offline Meta-Harness cross-component acceptance suite passes', () => {
  const suite = fileURLToPath(new URL('./acceptance.node-check.mjs', import.meta.url));
  const binding = fileURLToPath(new URL('./run-binding.node-check.mjs', import.meta.url));
  const output = execFileSync(process.execPath, ['--test', '--test-reporter=tap', suite, binding], {
    encoding:'utf8', timeout:30000, maxBuffer:1024*1024,
  });
  expect(output).toMatch(/^# tests 18\r?$/m);
  expect(output).toMatch(/^# pass 18\r?$/m);
  expect(output).toMatch(/^# fail 0\r?$/m);
  expect(output).toMatch(/^# skipped 0\r?$/m);
}, 40000);
