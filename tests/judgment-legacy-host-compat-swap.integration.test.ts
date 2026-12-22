import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// AC-2 consumer contract. Needs a local brainbase-unson checkout (with
// node_modules) and a tarball from `npm pack --ignore-scripts`; it is skipped
// otherwise. The committed result of the last run is in
// tests/fixtures/consumer-contract/judgment-legacy-host-compat-swap.result.json.
const consumer = process.env.BRAINBASE_UNSON_CHECKOUT;
const tarball = process.env.BRAINBASE_MCP_PACKED_TARBALL;

describe('legacy Host / outbox consumer swap (AC-2)', () => {
  it('recorded run shows identical consumer results', async () => {
    const recorded = JSON.parse(await readFile(
      join(process.cwd(), 'tests/fixtures/consumer-contract/judgment-legacy-host-compat-swap.result.json'),
      'utf8'
    ));
    expect(recorded).toMatchObject({ identical: true, differing_tests: [], differing_cli: [] });
    expect(recorded.baseline.total).toBe(recorded.swapped.total);
    expect(recorded.baseline.cli).toEqual(recorded.swapped.cli);
  });

  it.skipIf(!consumer || !tarball)('swapped consumer gives identical audit/repair readback and delivery CLI results', async () => {
    const work = await mkdtemp(join(tmpdir(), 'brainbase-legacy-swap-'));
    try {
      const output = execFileSync(process.execPath, [
        'scripts/consumer-contract/judgment-legacy-host-compat-swap.mjs',
        '--consumer', consumer as string, '--tarball', tarball as string, '--work', work
      ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      expect(JSON.parse(output)).toMatchObject({ identical: true });
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }, 600_000);
});
