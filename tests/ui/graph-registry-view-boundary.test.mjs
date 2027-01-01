import { describe, expect, it, vi } from 'vitest';
import { createGraphRegistryView } from '../../ui/graph-registry-view.js';
import { collectText, FakeDocument, FakeElement, findAll, jsonResponse, section } from './graph-ui-harness.mjs';

const person = { id: 'person-a', type: 'person', name: '青木', summary: '担当', active: true, aliases: [], digest: 'a1' };
const company = { id: 'org-b', type: 'org', name: '青空社', summary: '取引先', active: true, aliases: [], digest: 'b1' };

function response(results) {
  return jsonResponse(200, { status: 'ok', results, total: results.length, absenceConfirmed: true });
}

async function mount(nextResults) {
  const root = new FakeElement('div');
  const fetcher = vi.fn()
    .mockResolvedValueOnce(response([company, person]))
    .mockResolvedValueOnce(response(nextResults));
  const view = createGraphRegistryView({
    root, document: new FakeDocument(), fetcher, autoLoad: false,
    now: () => new Date('2026-09-20T12:00:00Z'),
  });
  const rows = () => findAll(section(root, '検索結果'), (node) => node.tagName === 'BUTTON' && node.attributes['data-key'])
    .map((row) => [row.attributes['data-key'], collectText(row), row.attributes['aria-label']]);

  await view.search();
  expect(rows()).toEqual([
    ['org-b', '青空社会社取引先', '青空社（会社）を開く'],
    ['person-a', '青木人担当', '青木（人）を開く'],
  ]);
  return { root, view, rows };
}

describe('情報と関係: refreshResults', () => {
  it('removes missing rows and redraws the surviving ID once with its new name and description', async () => {
    const { root, view, rows } = await mount([{ ...person, name: '青木 花', summary: '責任者', digest: 'a2' }]);

    await view.refreshResults();

    expect(rows()).toEqual([['person-a', '青木 花人責任者', '青木 花（人）を開く']]);
    expect(collectText(section(root, '検索結果'))).toContain('検索結果 1件');
  });

  it('clears every previous row when the refreshed search confirms no matches', async () => {
    const { root, view, rows } = await mount([]);

    await view.refreshResults();

    expect(rows()).toEqual([]);
    const text = collectText(section(root, '検索結果'));
    expect(text).toContain('検索結果 0件');
    expect(text).toContain('条件に合う記録はありません。');
  });
});
