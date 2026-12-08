// Vitest setupFiles entry for tests/digital-twin: it runs before each test file's static imports, so the
// guard covers module evaluation as well as the tests. A file fails if anything was refused.
import { afterAll, expect } from 'vitest';
import { installLoopbackGuard, takeRefused, uninstallLoopbackGuard } from '../../scripts/digital-twin/loopback-guard.mjs';

installLoopbackGuard();
afterAll(() => {
  const refused = takeRefused();
  uninstallLoopbackGuard();
  expect(refused, 'connections outside loopback').toEqual([]);
});
