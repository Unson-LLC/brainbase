import { describe, expect, it, vi } from 'vitest';
import { createGraphRegistryView } from '../../ui/graph-registry-view.js';
import { FakeDocument, FakeElement, findAll, jsonResponse, section, visibleText } from './graph-ui-harness.mjs';

describe('Graph registry search limit', () => {
  it.each([
    { total: 49, shown: 49, truncated: false },
    { total: 50, shown: 50, truncated: false },
    { total: 51, shown: 50, truncated: true },
  ])('shows $shown rows for $total matches', async ({ total, shown, truncated }) => {
    const matches = Array.from({ length: total }, (_, index) => ({
      id: `person-${index + 1}`,
      name: `候補${index + 1}`,
      type: 'person',
      aliases: [],
      active: true,
      digest: `sha256:person-${index + 1}`,
    }));
    const fetcher = vi.fn(async (path) => {
      const limit = Number(new URL(path, 'https://graph.test').searchParams.get('limit'));
      return jsonResponse(200, {
        status: 'ok',
        results: matches.slice(0, limit),
        total,
        truncated: total > limit,
      });
    });
    const root = new FakeElement('div');
    const view = createGraphRegistryView({ root, document: new FakeDocument(), fetcher, autoLoad: false });
    await view.search();

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('/api/graph/search?limit=50');
    const results = section(root, '検索結果');
    const rows = findAll(results, (node) => node.tagName === 'BUTTON' && node.attributes['data-key']);
    expect(rows).toHaveLength(shown);
    expect(rows.map((row) => row.attributes['data-key'])).toEqual(matches.slice(0, shown).map(({ id }) => id));
    expect(visibleText(rows.at(-1))).toContain(`候補${shown}`);
    const text = visibleText(results);
    expect(text).toContain(`検索結果 ${total}件`);
    if (truncated) {
      expect(text).not.toContain('候補51');
      expect(text).toContain('一部だけ');
      expect(text).toContain('ほかに1件あります。条件を絞って探してください。');
    } else {
      expect(text).not.toMatch(/一部だけ|条件を絞って探してください/);
    }
  });
});
