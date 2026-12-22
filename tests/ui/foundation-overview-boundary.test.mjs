import { strict as assert } from 'node:assert';
import { afterEach, test, vi } from 'vitest';
import {
  FOUNDATION_OVERVIEW_CONTRACT_VERSION,
  createFoundationOverview,
} from '../../ui/foundation-overview.js';
import { FakeDocument } from './world-canvas-harness.mjs';

afterEach(() => { vi.useRealTimers(); });

const emptyMessages = ['目的', '哲学', '世界モデル'].map(
  topic => `この対象範囲には登録された${topic}がありません。`,
);

test.each([
  ['absence is unconfirmed', { absence_confirmed: false }],
  ['the read failed despite an absence flag', { read_status: 'unknown' }],
])('clears all confirmed empty messages on reload when %s', async (_, override) => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) });
  const document = new FakeDocument();
  const root = document.createElement('main');
  const empty = {
    contractVersion: FOUNDATION_OVERVIEW_CONTRACT_VERSION,
    scopeId: 'test-project',
    read_status: 'complete',
    status: 'empty',
    absence_confirmed: true,
    objectives: [],
    variables: [],
    models: [],
    philosophies: [],
    philosophies_without_applicability: [],
  };
  const readCatalog = vi.fn()
    .mockResolvedValueOnce(empty)
    .mockResolvedValueOnce({ ...empty, ...override });
  const overview = createFoundationOverview({
    root, document, scopeId: empty.scopeId, port: { readCatalog }, autoLoad: false,
  });

  assert.equal((await overview.load()).status, 'ready');
  for (const message of emptyMessages) assert.ok(root.textContent.includes(message), message);
  assert.doesNotMatch(root.textContent, /取得失敗|再試行/);

  const failed = await overview.load();
  assert.equal(failed.status, 'unavailable');
  assert.equal(failed.catalog, null);
  assert.match(root.textContent, /取得状態を確認できません/);
  assert.match(root.textContent, /再試行/);
  for (const message of emptyMessages) assert.ok(!root.textContent.includes(message), message);
  overview.destroy();
});
