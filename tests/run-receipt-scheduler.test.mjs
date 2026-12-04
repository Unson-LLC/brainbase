import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('passes the dependency-free receipt sender fixtures', () => {
  const sourceLoader = process.allowedNodeEnvironmentFlags.has('--experimental-strip-types')
    ? ['--experimental-strip-types']
    : ['--import', 'tsx'];
  const result = spawnSync(process.execPath, [
    ...sourceLoader,
    '--test',
    'tests/fixtures/run-receipt-scheduler-node-test.mjs'
  ], { encoding: 'utf8', timeout: 15_000 });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stdout + result.stderr).toBe(0);
});
