import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { describe, it } from 'vitest';
import { readCorePackageVersion, readRuntimeVersion } from '../src/runtime-version.js';

const core = { package: '@unson/brainbase-mcp' as const, version: '0.8.0', git_head: 'c'.repeat(40) };

describe('MCP runtime version readback', () => {
  it('reports the launcher-captured process SHA, clean state, and the loaded common core', () => {
    const readback = readRuntimeVersion({
      BRAINBASE_RUNTIME_GIT_SHA: 'a'.repeat(40),
      BRAINBASE_RUNTIME_GIT_DIRTY: 'false',
      BRAINBASE_RUNTIME_STARTED_AT: '2026-09-02T00:00:00.000Z',
    }, 1234, core);

    assert.deepEqual(readback, {
      status: 200,
      body: {
        ready: true,
        runtime: {
          git: { sha: 'a'.repeat(40), dirty: false },
          pid: 1234,
          started_at: '2026-09-02T00:00:00.000Z',
          core,
        },
      },
    });
  });

  it('fails closed when the runtime identity was not captured by the launcher', () => {
    assert.deepEqual(readRuntimeVersion({}, 1234, core), {
      status: 503,
      body: { ready: false, reason: 'runtime_version_unavailable' },
    });
  });
});

describe('common core version (ADR-009 V2)', () => {
  it('reads the version of the installed package this process loads', async () => {
    // Resolve the manifest the way the server does: mcp/brainbase first, then the repository root.
    const installed = JSON.parse(await readFile(
      createRequire(new URL('../src/runtime-version.ts', import.meta.url)).resolve('@unson/brainbase-mcp/package.json'),
      'utf8',
    )) as { version: string };

    assert.deepEqual(
      { package: readCorePackageVersion().package, version: readCorePackageVersion().version },
      { package: '@unson/brainbase-mcp', version: installed.version },
    );
  });

  it('reports the release commit of an npm version and null for any other install', () => {
    assert.deepEqual(
      readCorePackageVersion(() => ({ name: '@unson/brainbase-mcp', version: '0.8.0', gitHead: 'd'.repeat(40) })),
      { package: '@unson/brainbase-mcp', version: '0.8.0', git_head: 'd'.repeat(40) },
    );
    assert.equal(readCorePackageVersion(() => ({ name: '@unson/brainbase-mcp', version: '0.8.0' })).git_head, null);
    assert.equal(
      readCorePackageVersion(() => ({ name: '@unson/brainbase-mcp', version: '0.8.0', gitHead: 'not-a-sha' })).git_head,
      null,
    );
  });

  it('refuses a manifest that is not the common core', () => {
    assert.throws(() => readCorePackageVersion(() => ({ name: 'other', version: '1.0.0' })), /missing its name or version/);
    assert.throws(() => readCorePackageVersion(() => ({ name: '@unson/brainbase-mcp' })), /missing its name or version/);
  });
});
