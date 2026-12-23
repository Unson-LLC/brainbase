import { afterEach, expect, it, vi } from 'vitest';
import { createLocalWebShell, LOCAL_WEB_SCREENS } from '../../ui/local-web-shell.js';
import { sourceBearingHome } from './ux06-source-fixture.mjs';
import { FakeDocument, jsonResponse } from './world-canvas-harness.mjs';

afterEach(() => vi.useRealTimers());

it('handles Escape once on the history page and rail after repeated screen switches', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-26T00:00:00Z'));
  const document = new FakeDocument();
  const root = document.createElement('div');
  document.body.append(root);
  const fetcher = async (path) => {
    if (path === '/api/value-proofs/home') return jsonResponse(200, sourceBearingHome());
    if (path === '/api/local/status') return jsonResponse(200, { graph: { status: 'ready', format: 'v2' } });
    return jsonResponse(404, {});
  };
  const shell = createLocalWebShell({
    root, document, fetcher, token: 'synthetic-launch-token',
    screens: [
      LOCAL_WEB_SCREENS.find(({ id }) => id === 'value-proofs'),
      { id: 'other', label: '別画面', mount() {} },
    ],
    initialScreen: 'value-proofs',
  });
  const page = root.querySelector('[data-screen="value-proofs"]').querySelector('.bb-shell-page');
  const rail = root.querySelector('[data-rail="value-proofs"]');
  // Closing an already closed detail is a no-op, so rendering alone can hide extra handlers.
  const keyCounts = () => [page, rail].map((node) => node.listeners.get('keydown')?.length ?? 0);
  try {
    const checkEscape = async (target) => {
      const row = await vi.waitUntil(() => page.querySelector('button[role="row"]'));
      expect(keyCounts()).toEqual([1, 1]);
      row.click();
      expect(rail.textContent).toContain('project-atlas');
      target.dispatch('keydown', { key: 'Escape' });
      expect(rail.textContent).toContain('履歴を選択');
      expect(rail.textContent).not.toContain('project-atlas');
    };

    await checkEscape(page);
    for (const target of [rail, page]) {
      shell.show('other');
      expect(keyCounts()).toEqual([0, 0]);
      shell.show('value-proofs');
      await checkEscape(target);
    }
  } finally {
    shell.destroy();
  }
  expect(keyCounts()).toEqual([0, 0]);
});
