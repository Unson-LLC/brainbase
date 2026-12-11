import { mkdtemp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createLocalWebHost,
  LOCAL_WEB_ONBOARDING_STATUS_PATH,
  readLocalOnboardingStatus
} from '../src/local-web-host.js';
import { initializePersonalOs } from '../src/ssot.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('GET /api/onboarding/status (read-only projection)', () => {
  it('returns uninitialized checklist without writing any files to dataDir', async () => {
    const dataDir = await makeTempDir('bb-onb-empty-');
    const homeDir = await makeTempDir('bb-onb-home-');

    const host = createLocalWebHost({ dataDir, homeDir, token: 'test-token-0123456789' });
    await new Promise<void>((resolve) => host.server.listen(0, '127.0.0.1', resolve));
    try {
      const address = host.server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const response = await fetch(`http://127.0.0.1:${port}${LOCAL_WEB_ONBOARDING_STATUS_PATH}`);
      expect(response.status).toBe(200);
      const body = await response.json();

      expect(body.graph.status).toBe('not_initialized');
      expect(body.ledger.status).toBe('not_found');
      expect(body.mcp.configured).toBe(false);
      expect(body.skills.installed).toBe(false);
      expect(body.steps.find((s: { id: string }) => s.id === 'init')?.status).toBe('waiting_for_user');
      expect(body.steps.find((s: { id: string }) => s.id === 'source')?.status).toBe('pending');
      expect(await readdir(dataDir)).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => host.server.close(() => resolve()));
    }
  });

  it('projects connected_onboarding.v1 ledger, MCP config, and skill presence accurately', async () => {
    const dataDir = await makeTempDir('bb-onb-ready-');
    const homeDir = await makeTempDir('bb-onb-home-ready-');

    await initializePersonalOs(dataDir);
    await mkdir(join(dataDir, 'runs'), { recursive: true });
    await writeFile(join(dataDir, 'runs', 'connected-onboarding.json'), JSON.stringify({
      schemaVersion: 'connected_onboarding.v1',
      runs: [
        {
          id: 'onb_test_1',
          valueTarget: 'weekly review',
          path: 'warm',
          state: 'candidates_ready',
          startedAt: '2026-12-10T00:00:00.000Z',
          updatedAt: '2026-12-10T00:05:00.000Z',
          sources: [{ id: 'src_1', mode: 'local_folder', status: 'ready', permissionScope: [] }],
          selectedSourceIds: ['src_1'],
          receipts: [],
          candidates: [
            { id: 'cand_1', kind: 'project', payload: {}, observationClass: 'observed', evidenceId: 'ev_1', ingestedPayloadHash: 'sha256:0', sourceId: 'src_1', reviewStatus: 'pending', promotedCanonicalIds: [] }
          ],
          promotedCanonicalIds: []
        }
      ]
    }), 'utf8');

    await mkdir(join(homeDir, '.codex'), { recursive: true });
    await writeFile(join(homeDir, '.codex', 'config.toml'), '[mcp_servers.brainbase]\ncommand = "brainbase"\n', 'utf8');
    await mkdir(join(homeDir, '.agents', 'skills', 'brainbase-personal-onboarding'), { recursive: true });
    await writeFile(join(homeDir, '.agents', 'skills', 'brainbase-personal-onboarding', 'SKILL.md'), '# skill\n', 'utf8');

    const status = await readLocalOnboardingStatus(dataDir, homeDir);
    expect(status.graph.status).toBe('ready');
    expect(status.ledger.status).toBe('ready');
    expect(status.ledger.latest_run?.pending_candidates).toBe(1);
    expect(status.mcp).toEqual({ configured: true, detected_targets: ['codex'] });
    expect(status.skills).toEqual({ installed: true, detected_targets: ['codex'] });

    const byId = Object.fromEntries(status.steps.map((step) => [step.id, step]));
    expect(byId.init.status).toBe('done');
    expect(byId.source.status).toBe('done');
    expect(byId.candidates.status).toBe('waiting_for_user');
    expect(byId.candidates.summary).toContain('1 件');
    expect(byId.mcp_config.status).toBe('done');
    expect(byId.public_skills.status).toBe('done');
    expect(byId.first_value.status).toBe('pending');
  });

  it('reports unreadable ledger loudly instead of treating it as not_found', async () => {
    const dataDir = await makeTempDir('bb-onb-bad-');
    const homeDir = await makeTempDir('bb-onb-home-bad-');
    await mkdir(join(dataDir, 'runs'), { recursive: true });
    await writeFile(join(dataDir, 'runs', 'connected-onboarding.json'), '{not-valid-json', 'utf8');

    const status = await readLocalOnboardingStatus(dataDir, homeDir);
    expect(status.ledger.status).toBe('unreadable');
    expect(status.ledger.error).toBeTruthy();
  });
});
