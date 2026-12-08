import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('Harness loop advisory standalone Node suite passes in project CI', () => {
  const suite = fileURLToPath(new URL('./detect.node-check.mjs', import.meta.url));
  const output = execFileSync(process.execPath, ['--test', '--test-reporter=tap', suite], {
    encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024,
  });
  expect(output).toMatch(/^# tests 12\r?$/m);
  expect(output).toMatch(/^# pass 12\r?$/m);
  expect(output).toMatch(/^# fail 0\r?$/m);
  expect(output).toMatch(/^# skipped 0\r?$/m);
}, 30000);
