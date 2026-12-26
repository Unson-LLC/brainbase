import { cpSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

// An open tab may keep a kit cached from before workspaceLoadingStage existed.
it.each([
  ['judgment-history.js', 'createJudgmentHistoryUI'],
  ['foundation-overview.js', 'renderFoundationOverview'],
])('loads %s after the unqualified old kit is already cached', (file, entry) => {
  const dir = mkdtempSync(join(tmpdir(), 'loading-stage-module-cache-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}');
    writeFileSync(join(dir, 'workspace-kit.js'), 'export const oldKit = true;');
    writeFileSync(join(dir, 'fresh-kit.txt'), readFileSync(new URL('../../ui/workspace-kit.js', import.meta.url)));
    writeFileSync(join(dir, file), readFileSync(new URL(`../../ui/${file}`, import.meta.url)));
    if (file === 'judgment-history.js') {
      cpSync(new URL('../../ui/judgment-history/', import.meta.url), join(dir, 'judgment-history'), { recursive: true });
    }
    // Shared modules the screens import directly (judgment-history: W2-0B-4).
    for (const shared of ['surface-cache.js', 'optimistic-action.js']) {
      writeFileSync(join(dir, shared), readFileSync(new URL(`../../ui/${shared}`, import.meta.url)));
    }
    writeFileSync(join(dir, 'world-model-view.js'), 'export const oldWorldModel = true;');
    writeFileSync(join(dir, 'fresh-world-model.txt'), readFileSync(new URL('../../ui/world-model-view.js', import.meta.url)));
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { readFileSync, writeFileSync } from 'node:fs';
      import assert from 'node:assert/strict';
      const old = await import('./workspace-kit.js');
      assert.equal(old.oldKit, true);
      writeFileSync('workspace-kit.js', readFileSync('fresh-kit.txt'));
      const oldWorldModel = await import('./world-model-view.js');
      assert.equal(oldWorldModel.oldWorldModel, true);
      writeFileSync('world-model-view.js', readFileSync('fresh-world-model.txt'));
      const screen = await import('./${file}');
      assert.equal(typeof screen.${entry}, 'function');
      assert.equal((await import('./workspace-kit.js')).oldKit, true);
      assert.equal((await import('./world-model-view.js')).oldWorldModel, true);
      const fresh = await import('./workspace-kit.js?capability=loading-stage-v1');
      assert.equal(typeof fresh.workspaceLoadingStage, 'function');
    `], { cwd: dir, encoding: 'utf8', timeout: 15_000 });
    expect(result.error).toBeUndefined();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}, 20_000);
