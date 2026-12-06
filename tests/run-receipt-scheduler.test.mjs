import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const { it } = process.env.VITEST ? await import('vitest') : await import('node:test');

it('passes the dependency-free receipt sender fixtures', () => {
  const sourceLoader = process.allowedNodeEnvironmentFlags.has('--experimental-strip-types')
    ? ['--experimental-strip-types']
    : ['--import', 'tsx'];
  const result = spawnSync(process.execPath, [
    ...sourceLoader,
    '--test',
    'tests/fixtures/run-receipt-scheduler-node-test.mjs'
  ], { encoding: 'utf8', timeout: 15_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
