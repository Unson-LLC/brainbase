import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { evidenceProblems } from '../scripts/lib/swap-evidence.mjs';

// ADR-003 D1 consumer contract for the local MCP runtime and the judgment
// harness. Needs a local brainbase-unson checkout (node_modules at the root and
// in mcp/brainbase) and a tarball from `npm pack --ignore-scripts`; skipped
// otherwise. The committed result of the last run is in
// tests/fixtures/consumer-contract/adr003-d1-runtime-harness-swap.result.json.
// Only the script's --record mode writes it.
const consumer = process.env.BRAINBASE_UNSON_CHECKOUT;
const tarball = process.env.BRAINBASE_MCP_PACKED_TARBALL;

describe('ADR-003 D1 runtime / harness consumer swap', () => {
  it('recorded run shows passing, identical consumer results and passing package probes', async () => {
    const recorded = JSON.parse(await readFile(
      join(process.cwd(), 'tests/fixtures/consumer-contract/adr003-d1-runtime-harness-swap.result.json'),
      'utf8'
    ));
    const packageVersion = JSON.parse(await readFile(join(process.cwd(), 'package.json'), 'utf8')).version;
    expect(evidenceProblems(recorded, packageVersion)).toEqual([]);
    expect(recorded).toMatchObject({
      passed: true,
      tarball: { version: packageVersion },
      differing_tests: { http: [], entry: [] },
      public_package_probes: {
        ok: true,
        http_protected_resource: { metadata_status: 200, challenge_matches_consumer: true },
        host_recovery: { started: 1 },
        stdio_resolve_turn: { listed: true, call_status: 'unavailable', call_code: 'judgment_resolution_unavailable' },
        cli_turn_input: { written: true, equals_episode_request: true },
      },
    });
    for (const kind of ['http', 'entry'] as const) {
      expect(recorded.swapped[kind]).toEqual(recorded.baseline[kind]);
      expect(recorded.swapped[kind]).toMatchObject({ exit_code: 0, failed: 0 });
      expect(recorded.swapped[kind].total).toBeGreaterThan(0);
    }
  });

  // HEAD^1 is the target branch in a pull request's merge commit, and the
  // previous release-branch commit when npm-publish.yml validates a release.
  // Without it (a shallow clone) the contents are always compared. The build
  // runs in a child process and a copy, so it cannot touch this checkout's dist.
  it('recorded run belongs to the package at HEAD', async () => {
    const parent = spawnSync('git', ['rev-parse', '--verify', '--quiet', 'HEAD^1'], { encoding: 'utf8' }).stdout.trim();
    const { stdout } = await promisify(execFile)(
      process.execPath, ['scripts/check-swap-evidence.mjs', ...(parent ? ['--base', parent] : [])], { encoding: 'utf8' }
    );
    console.log(stdout.trim());
    expect(stdout).toContain('[swap-evidence] OK');
  }, 300_000);

  it.skipIf(!consumer || !tarball)('swapped consumer passes the same HTTP and Host entrypoint contracts', async () => {
    const work = await mkdtemp(join(tmpdir(), 'brainbase-d1-swap-'));
    try {
      const output = execFileSync(process.execPath, [
        'scripts/consumer-contract/adr003-d1-runtime-harness-swap.mjs',
        '--consumer', consumer as string, '--tarball', tarball as string, '--work', work
      ], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      expect(JSON.parse(output)).toMatchObject({ passed: true });
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  }, 900_000);
});
