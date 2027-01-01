import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { describe, it, expect } from 'vitest';

// The served world imports the kit at the site root. Resolve that path to the
// real UI module in memory, keeping the circular work-rail import intact.
const uiPath = (path) => fileURLToPath(new URL(`../../ui/${path}`, import.meta.url));
const { outputFiles } = await build({
  entryPoints: [uiPath('world/world-exits.js')],
  bundle: true,
  write: false,
  format: 'esm',
  plugins: [{
    name: 'workspace-kit',
    setup(builder) {
      builder.onResolve({ filter: /^\.\.\/\.\.\/workspace-kit\.js$/ }, () => ({ path: uiPath('workspace-kit.js') }));
    },
  }],
});
const {
  WORLD_EXITS_CONTRACT_VERSION, EXIT_READ_STATUSES, EXIT_STATES,
  exitHrefKind, normalizeBusinessExits, exitStateLabel, attentionText, attentionSignText,
} = await import(/* @vite-ignore */ `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

const tool = { id: 'notes', label: 'Notes', href: '/notes' };

describe('exitHrefKind', () => {
  it.each([
    ['https://example.test/path', 'external'],
    ['HTTPS://example.test', 'external'],
    ['/', 'internal'],
    ['?view=notes', 'internal'],
  ])('classifies %s as %s', (href, kind) => {
    expect(exitHrefKind(href)).toBe(kind);
  });

  it.each([
    null, 42, '', 'notes', '//example.test', 'http://example.test', 'https://',
    ' /notes', '/notes ', '/a\\b', '?a\nb', '/a\u007fb',
  ])('rejects %j', (href) => {
    expect(exitHrefKind(href)).toBeNull();
  });
});

describe('normalizeBusinessExits', () => {
  it('identifies the read contract', () => {
    expect(WORLD_EXITS_CONTRACT_VERSION).toBe('brainbase.world-exits.v0');
    expect(EXIT_READ_STATUSES).toEqual(['complete', 'partial', 'failed', 'not_connected']);
  });

  it.each(['complete', 'partial'])('preserves an empty %s result', (status) => {
    expect(normalizeBusinessExits({ status, exits: [] })).toStrictEqual({
      status, read_at: null, reason: null, exits: [], dropped: { exits: 0, actions: 0 },
    });
  });

  it.each([null, { status: 'other', exits: [] }, { status: 'complete' }, { status: 'partial', exits: {} }])(
    'reports an invalid answer for %j', (answer) => {
      expect(normalizeBusinessExits(answer)).toStrictEqual({
        status: 'failed', read_at: null, reason: 'invalid_answer', exits: [], dropped: { exits: 0, actions: 0 },
      });
    },
  );

  it.each(['failed', 'not_connected'])('ignores stale exits when %s', (status) => {
    expect(normalizeBusinessExits({ status, reason: ' offline ', exits: [tool] })).toStrictEqual({
      status, read_at: null, reason: 'offline', exits: [], dropped: { exits: 0, actions: 0 },
    });
  });

  it('keeps the first valid id and counts missing fields, invalid links and duplicates', () => {
    const result = normalizeBusinessExits({
      status: 'complete',
      exits: [
        { ...tool, id: ' ' }, { ...tool, label: null }, { ...tool, href: '//example.test' },
        tool, { ...tool, id: ' notes ', label: 'Duplicate' },
      ],
    });
    expect(result.dropped).toEqual({ exits: 4, actions: 0 });
    expect(result.exits).toStrictEqual([{
      ...tool, target: 'internal', state: 'unknown', note: null, action: null, attention: null,
    }]);
  });

  it('drops only the invalid action and normalizes the other action independently', () => {
    const result = normalizeBusinessExits({
      status: 'partial',
      exits: [
        { ...tool, state: 'other', action: { label: 'Open', href: 'http://example.test' } },
        { id: ' docs ', label: ' Docs ', href: 'https://example.test', state: 'restricted',
          note: ' Read only ', action: { label: ' View ', href: '?view=docs' } },
      ],
    });
    expect(result.dropped).toEqual({ exits: 0, actions: 1 });
    expect(result.exits).toMatchObject([
      { id: 'notes', state: 'unknown', action: null },
      { id: 'docs', label: 'Docs', target: 'external', state: 'restricted', note: 'Read only',
        action: { label: 'View', href: '?view=docs', target: 'internal' } },
    ]);
  });
});

describe('exitStateLabel', () => {
  it('uses the four default labels and falls back to unknown', () => {
    expect(EXIT_STATES).toEqual([
      { key: 'available', label: '使える' },
      { key: 'restricted', label: '権限が必要' },
      { key: 'unknown', label: '未確認' },
      { key: 'unavailable', label: '読めない' },
    ]);
    for (const { key, label } of EXIT_STATES) expect(exitStateLabel(key)).toBe(label);
    expect(exitStateLabel('other')).toBe('未確認');
  });

  it('uses only nonblank matching labels from the vocabulary', () => {
    const vocabulary = { exit_states: [null, { key: 'available', label: ' 利用可 ' }, { key: 'restricted', label: ' ' }] };
    expect(exitStateLabel('available', vocabulary)).toBe('利用可');
    expect(exitStateLabel('restricted', vocabulary)).toBe('権限が必要');
    expect(exitStateLabel('unknown', { exit_states: {} })).toBe('未確認');
  });
});

describe('attentionText and attentionSignText', () => {
  it('omits both messages without attention', () => {
    expect(attentionText(null)).toBeNull();
    expect(attentionSignText(null)).toBeNull();
  });

  it.each([undefined, -1, 1.5, '0'])('treats count %j as unconfirmed', (count) => {
    const { exits } = normalizeBusinessExits({
      status: 'complete', exits: [{ ...tool, attention: { count, label: ' ', as_of: 'invalid' } }],
    });
    expect(exits[0].attention).toStrictEqual({ count: null, label: null, as_of: 'invalid' });
    expect(attentionText(exits[0].attention)).toBe('知らせ 件数は未確認（時点不明）');
    expect(attentionSignText(exits[0].attention)).toBe('件数未確認');
  });

  it.each([0, 3])('preserves %i and shows the date in Japan only in the full message', (count) => {
    const { exits } = normalizeBusinessExits({
      status: 'complete', exits: [{ ...tool, attention: { count, label: ' 未読 ', as_of: '2026-01-31T15:05:00Z' } }],
    });
    expect(attentionText(exits[0].attention)).toBe(`未読 ${count}件（2/1 00:05時点）`);
    expect(attentionSignText(exits[0].attention)).toBe(`${count}件`);
  });
});
