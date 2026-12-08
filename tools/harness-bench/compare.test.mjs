import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect, test } from 'vitest';

test('BrewMateBench standalone Node suite passes in project CI', () => {
  const suite = fileURLToPath(new URL('./compare.node-check.mjs', import.meta.url));
  const resources = fileURLToPath(new URL('./resource.node-check.mjs', import.meta.url));
  const output = execFileSync(process.execPath, ['--test', '--test-reporter=tap', suite, resources], {
    encoding: 'utf8', timeout: 20000, maxBuffer: 1024 * 1024,
  });
  expect(output).toMatch(/^# tests 24\r?$/m);
  expect(output).toMatch(/^# pass 24\r?$/m);
  expect(output).toMatch(/^# fail 0\r?$/m);
  expect(output).toMatch(/^# skipped 0\r?$/m);
}, 30000);
