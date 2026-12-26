import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  countInboxWaiting,
  createLocalInboxDispositions,
  createInboxUI,
  INBOX_TODAY_SECTIONS,
  inboxDueLabel,
  inboxLaterChoices,
  inboxRouteTarget,
  parseInboxRoute,
  sortInboxItems,
  withLocalInboxDispositions,
} from '../../ui/inbox.js';
import { collectText, FakeDocument, FakeElement, findAll, waitFor } from './graph-ui-harness.mjs';

const NOW = new Date('2026-10-18T03:00:00.000Z');

const SOURCES = [
  { kind: 'assigned_task', label: '新しく割り当てられたタスク', group: 'task', status: 'ok' },
  { kind: 'memory_candidates', label: '取り込み待ち', group: 'triage', status: 'ok' },
  { kind: 'meeting_triage', label: '振り分け待ちの会議', group: 'triage', status: 'ok' },
];

function item(id, overrides = {}) {
  return {
    id,
    kind: 'assigned_task',
    group: 'task',
    title: `題名 ${id}`,
    detail: null,
    href: `#tasks?task=${id}`,
    receivedAt: '2026-10-17T00:00:00.000Z',
    dueAt: null,
    blocking: false,
    units: 1,
    revision: 'r1',
    ...overrides,
  };
}

const ITEMS = [
  item('task-a', { title: '見積もりを確認する', receivedAt: '2026-10-17T01:00:00.000Z', clearOnOpen: true }),
  item('task-b', { title: '契約書を読む', dueAt: '2026-10-20T00:00:00.000Z', clearOnOpen: true }),
  item('candidates', { kind: 'memory_candidates', group: 'triage', title: '取り込み待ち 12件', units: 12, href: '#candidates', revision: '12' }),
  item('triage', { kind: 'meeting_triage', group: 'triage', title: '振り分け待ちの会議 3件', units: 3, href: '#meeting-triage', revision: '3', blocking: true }),
];

function okResult(overrides = {}) {
  return { status: 'ok', sources: SOURCES, items: ITEMS, dispositions: [], uncollected: ['AIからの質問', 'ゲストの操作の承認'], ...overrides };
}

function fakePort(overrides = {}) {
  return {
    readInbox: vi.fn(async () => okResult()),
    setDisposition: vi.fn(async () => ({ status: 'ok' })),
    ...overrides,
  };
}

async function mount(options = {}) {
  const document = new FakeDocument();
  const root = document.createElement('div');
  const routes = [];
  const navigations = [];
  const counts = [];
  const view = createInboxUI({
    root,
    document,
    port: options.port ?? fakePort(),
    route: options.route,
    layout: options.layout,
    undoWindowMs: options.undoWindowMs,
    doneShownMs: options.doneShownMs,
    timers: options.timers,
    waitingTabLabel: options.waitingTabLabel,
    onRouteChange: (route) => { routes.push(route); view.applyRoute(route); },
    onNavigate: (href) => navigations.push(href),
    onCount: (count) => counts.push(count),
    now: () => options.now ?? NOW,
  });
  await view.load();
  return { view, root, routes, navigations, counts };
}

const text = (root) => collectText(root);
const sections = (root) => findAll(root, (node) => node.tagName === 'SECTION' && node.attributes?.['data-group']);
const todaySections = (root) => findAll(root, (node) => node.tagName === 'SECTION' && node.attributes?.['data-section']);
const rowsOf = (node) => findAll(node, (child) => child.attributes?.['data-inbox-item']);
const isHidden = (node) => node.hidden === true
  || Object.hasOwn(node.attributes ?? {}, 'hidden')
  || node.attributes?.['aria-hidden'] === 'true';
function findVisible(node, predicate, result = []) {
  if (!node || isHidden(node)) return result;
  if (predicate(node)) result.push(node);
  for (const child of node.children ?? []) findVisible(child, predicate, result);
  return result;
}
const accessibleText = (node) => {
  if (!node || isHidden(node)) return '';
  return `${node.textContent ?? ''}${(node.children ?? []).map(accessibleText).join('')}`;
};
const buttonIn = (node, label) => findVisible(node, (child) => child.tagName === 'BUTTON'
  && (child.attributes?.['aria-label'] === label || (child.textContent ?? '').trim() === label))[0];
const linkIn = (node) => findAll(node, (child) => child.tagName === 'A')[0];

function fakeTimers() {
  let nextId = 1;
  const scheduled = new Map();
  return {
    scheduled,
    set(fn, ms) {
      const id = nextId++;
      scheduled.set(id, { fn, ms });
      return id;
    },
    clear(id) {
      scheduled.delete(id);
    },
    run(id) {
      const entry = scheduled.get(id);
      scheduled.delete(id);
      entry?.fn();
    },
    size: () => scheduled.size,
  };
}

const TODAY_SOURCES = [
  { kind: 'question', label: 'AIからの質問', group: 'answer', status: 'ok' },
  { kind: 'automation_step', label: '自動化の人の手順', group: 'approve', status: 'ok' },
  { kind: 'memory_candidates', label: '取り込み待ち', group: 'triage', status: 'ok' },
  { kind: 'assigned_task', label: '新しく割り当てられたタスク', group: 'task', status: 'ok' },
];

function todayItems() {
  return [
    item('answer-a', { kind: 'question', group: 'answer', title: '方針を決める', units: 2, receivedAt: '2026-10-14T00:00:00.000Z' }),
    item('approve-a', { kind: 'automation_step', group: 'approve', title: '経費を承認する', receivedAt: '2026-10-18T00:00:00.000Z', actions: [{ id: 'approve', label: '承認', tone: 'primary' }] }),
    item('triage-a', { kind: 'memory_candidates', group: 'triage', title: '候補を取り込む', units: 4, receivedAt: '2026-10-15T00:00:00.000Z' }),
    item('task-a', { kind: 'assigned_task', group: 'task', title: '資料を読む', receivedAt: '2026-10-18T00:00:00.000Z' }),
  ];
}

function todayResult(overrides = {}) {
  return {
    status: 'ok',
    sources: TODAY_SOURCES,
    items: todayItems(),
    dispositions: [],
    uncollected: ['ゲストの操作の承認'],
    ...overrides,
  };
}

describe('routes', () => {
  it('タブと一覧の切り替えだけをアドレスに残し、待っているものの中身を載せない', () => {
    expect(inboxRouteTarget({})).toBe('inbox');
    expect(inboxRouteTarget({ tab: 'notices' })).toBe('inbox?tab=notices');
    expect(inboxRouteTarget({ view: 'later' })).toBe('inbox?view=later');
    expect(inboxRouteTarget({ view: 'cleared', title: '見積もり', itemId: 'task-a' })).toBe('inbox?view=cleared');
    expect(parseInboxRoute(new URLSearchParams('tab=notices'))).toEqual({ tab: 'notices', view: 'waiting' });
    expect(parseInboxRoute(new URLSearchParams('tab=nope&view=nope'))).toEqual({ tab: 'waiting', view: 'waiting' });
  });
});

describe('sortInboxItems', () => {
  it('止めているもの、期限の近いもの、届いた新しいものの順に並べる', () => {
    const sorted = sortInboxItems([
      item('old', { receivedAt: '2026-10-10T00:00:00.000Z' }),
      item('new', { receivedAt: '2026-10-17T00:00:00.000Z' }),
      item('due-late', { dueAt: '2026-10-30T00:00:00.000Z' }),
      item('due-soon', { dueAt: '2026-10-19T00:00:00.000Z' }),
      item('blocking', { blocking: true, receivedAt: '2026-10-01T00:00:00.000Z' }),
    ]);
    expect(sorted.map((entry) => entry.id)).toEqual(['blocking', 'due-soon', 'due-late', 'new', 'old']);
  });
});

describe('countInboxWaiting', () => {
  it('見えている行の件数（まとめの行はその件数）を足す', () => {
    expect(countInboxWaiting(okResult(), NOW)).toEqual({ count: 17, unreadable: [] });
  });

  it('片付けた・あとでの行を数えず、時刻を過ぎた・版の変わったものは数える', () => {
    const result = okResult({
      dispositions: [
        { itemId: 'task-a', revision: 'r1', state: 'cleared', at: '2026-10-17T02:00:00.000Z' },
        { itemId: 'candidates', revision: '12', state: 'later', until: '2026-10-19T00:00:00.000Z', at: '2026-10-17T02:00:00.000Z' },
        { itemId: 'triage', revision: '2', state: 'cleared', at: '2026-10-17T02:00:00.000Z' },
        { itemId: 'task-b', revision: 'r1', state: 'later', until: '2026-10-18T00:00:00.000Z', at: '2026-10-17T02:00:00.000Z' },
      ],
    });
    // task-b's later has passed and triage's clear was for an older revision.
    expect(countInboxWaiting(result, NOW)).toEqual({ count: 4, unreadable: [] });
  });

  it('読めなかった種類は数えずに名前を返し、全体が読めないときは件数を出さない', () => {
    const result = okResult({
      sources: [...SOURCES.slice(0, 2), { ...SOURCES[2], status: 'unavailable', reason: 'upstream_unavailable' }],
      items: ITEMS.filter((entry) => entry.kind !== 'meeting_triage'),
    });
    expect(countInboxWaiting(result, NOW)).toEqual({ count: 14, unreadable: ['振り分け待ちの会議'] });
    expect(countInboxWaiting({ status: 'unavailable', reason: 'x' }, NOW)).toEqual({ count: null, unreadable: [] });
  });
});

describe('inboxLaterChoices', () => {
  it('今日の夕方・明日の朝・来週の月曜の朝を出し、過ぎた夕方は出さない', () => {
    const morning = new Date(2026, 9, 18, 10, 0); // Sunday
    expect(inboxLaterChoices(morning).map((choice) => [choice.label, choice.until.getDate(), choice.until.getHours()])).toEqual([
      ['今日の夕方', 18, 18], ['明日の朝', 19, 9], ['来週の月曜の朝', 19, 9],
    ]);
    const night = new Date(2026, 9, 15, 20, 0); // Thursday
    expect(inboxLaterChoices(night).map((choice) => [choice.label, choice.until.getDate()])).toEqual([['明日の朝', 16], ['来週の月曜の朝', 19]]);
  });
});

describe('inboxLaterChoices today', () => {
  it('style today は21時前だけ今夜21時を出し、明日の朝9時と来週の月曜9時を出す', () => {
    const morning = new Date(2026, 9, 18, 10, 0); // Sunday
    expect(inboxLaterChoices(morning, { style: 'today' }).map((choice) => [choice.label, choice.until.getDate(), choice.until.getHours()])).toEqual([
      ['今夜 21:00', 18, 21], ['明日の朝 9:00', 19, 9], ['来週の月曜 9:00', 19, 9],
    ]);
    const night = new Date(2026, 9, 15, 21, 30); // Thursday
    expect(inboxLaterChoices(night, { style: 'today' }).map((choice) => [choice.label, choice.until.getDate()])).toEqual([['明日の朝 9:00', 16], ['来週の月曜 9:00', 19]]);
  });
});

describe('対応待ち', () => {
  it('初回読込中は共通スケルトンを出し、取得した行に置き換える', async () => {
    const document = new FakeDocument();
    const root = document.createElement('div');
    const { promise, resolve } = Promise.withResolvers();
    const view = createInboxUI({ root, document, port: fakePort({ readInbox: () => promise }) });

    const pending = view.load();
    const skeletons = () => findAll(root, (node) => node.className.split(' ').includes('bb-ws-skeleton--rows'));
    expect(skeletons()).toHaveLength(1);
    expect(skeletons()[0].attributes).toMatchObject({ role: 'group', 'aria-busy': 'true', 'aria-label': '受信箱を読み込み中' });

    resolve(okResult());
    await pending;
    expect(skeletons()).toHaveLength(0);
    expect(text(root)).toContain('見積もりを確認する');
  });

  it('タブを2つ出し、することごとの区画を決まった順に並べ、行の無い区画を出さない', async () => {
    const { root } = await mount();
    const tabs = findAll(root, (node) => node.attributes?.role === 'tab').map(collectText);
    expect(findAll(root, node => node.attributes?.role === 'tablist')[0].className.split(' ')).not.toContain('bb-ws-tabs--prominent');
    expect(tabs[0]).toMatch(/^対応待ち/u);
    expect(tabs[1]).toBe('お知らせ');
    expect(sections(root).map((node) => node.attributes['data-group'])).toEqual(['triage', 'task']);
    expect(text(root)).not.toContain('答える・決める');
    const [triage, task] = sections(root);
    expect(rowsOf(triage).map((row) => row.attributes['data-inbox-item'])).toEqual(['triage', 'candidates']);
    expect(rowsOf(task).map((row) => row.attributes['data-inbox-item'])).toEqual(['task-b', 'task-a']);
    expect(text(root)).toContain('止めています');
    expect(text(root)).not.toContain('待っているものはありません');
  });

  it('タブに対応待ちの件数を付ける', async () => {
    const { root } = await mount();
    const tab = findAll(root, (node) => node.attributes?.role === 'tab')[0];
    expect(collectText(tab)).toBe('対応待ち17');
  });

  it('読めなかった種類は区画に理由を出し、0件に見せない', async () => {
    const port = fakePort({
      readInbox: vi.fn(async () => okResult({
        sources: [SOURCES[0], { ...SOURCES[1], status: 'unavailable', reason: 'upstream_unavailable' }, { ...SOURCES[2], status: 'unavailable', reason: 'forbidden' }],
        items: ITEMS.filter((entry) => entry.kind === 'assigned_task'),
      })),
    });
    const { root } = await mount({ port });
    const triage = sections(root).find((node) => node.attributes['data-group'] === 'triage');
    expect(collectText(triage)).toContain('取り込み待ちを読めませんでした');
    expect(collectText(triage)).toContain('振り分け待ちの会議を読めませんでした');
    expect(collectText(triage)).toContain('0件ではありません');
  });

  it('全部読めて0件のときだけ「待っているものはありません」と出し、まだ集めていない種類を件数に数えずに添える', async () => {
    const { root } = await mount({ port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [] })) }) });
    expect(text(root)).toContain('待っているものはありません');
    expect(text(root)).toContain('まだ集めていない種類があります');
    expect(text(root)).toContain('AIからの質問');
    const unread = await mount({
      port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [], sources: [{ ...SOURCES[0], status: 'unavailable', reason: 'x' }] })) }),
    });
    expect(text(unread.root)).not.toContain('待っているものはありません');
  });

  it('接続の無い種類は「未接続」と出す', async () => {
    const { root } = await mount({
      port: fakePort({ readInbox: vi.fn(async () => okResult({ sources: [...SOURCES, { kind: 'meeting_source', label: '会議の取り込み元', group: 'triage', status: 'not_connected' }] })) }),
    });
    expect(text(root)).toContain('会議の取り込み元は未接続です');
  });

  it('全体が読めないときは理由と再試行を出し、再試行で読み直す', async () => {
    const readInbox = vi.fn(async () => ({ status: 'unavailable', reason: 'upstream_unavailable' }));
    const { root } = await mount({ port: fakePort({ readInbox }) });
    expect(text(root)).toContain('受信箱を読めませんでした');
    expect(text(root)).toContain('0件ではありません');
    // 一覧の代わりに置く失敗なので、理由を開かずに読める。
    expect(findAll(root, (node) => node.tagName === 'DETAILS').map((node) => node.open)).toEqual([true]);
    readInbox.mockResolvedValueOnce(okResult());
    buttonIn(root, '再試行').dispatch('click');
    await waitFor(() => text(root).includes('見積もりを確認する'));
  });

  it('読み込みの途中は前の表示を保つ', async () => {
    let release;
    const readInbox = vi.fn(async () => okResult());
    const { root, view } = await mount({ port: fakePort({ readInbox }) });
    readInbox.mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
    const pending = view.load();
    expect(findAll(root, (node) => node.className.split(' ').includes('bb-ws-skeleton'))).toHaveLength(0);
    expect(text(root)).toContain('見積もりを確認する');
    release(okResult({ items: [] }));
    await pending;
    expect(text(root)).toContain('待っているものはありません');
  });
});

describe('今日決めること（layout: today）', () => {
  it('タブを出さず、3段を決まった順に並べ、件数見出しに決めることの units 合計を出す', async () => {
    const { root } = await mount({
      layout: 'today',
      port: fakePort({ readInbox: vi.fn(async () => todayResult()), runAction: vi.fn(async () => ({ status: 'ok' })) }),
    });
    expect(findAll(root, (node) => node.attributes?.role === 'tab')).toEqual([]);
    expect(todaySections(root).map((node) => node.attributes['data-section'])).toEqual(INBOX_TODAY_SECTIONS.map((section) => section.id));
    expect(todaySections(root).map((node) => collectText(node.children[0]))).toEqual(['決めること', 'まとめて片付くもの', '見るだけ']);
    expect(text(root)).toContain('今日決めること 3件');
    expect(root.children[0].className).toBe('bb-inbox is-today');
  });

  it('決めることが0件なら今日決めることはありませんと出す', async () => {
    const { root } = await mount({
      layout: 'today',
      port: fakePort({ readInbox: vi.fn(async () => okResult()) }),
    });
    expect(text(root)).toContain('今日決めることはありません');
    expect(text(root)).not.toContain('今日決めること 0件');
  });

  it('決めることの取得元が読めないときは0件に見せず、読めなかったことを件数に出す', async () => {
    const { root } = await mount({
      layout: 'today',
      port: fakePort({
        readInbox: vi.fn(async () => todayResult({
          sources: [
            { ...TODAY_SOURCES[0], status: 'unavailable', reason: 'upstream_unavailable' },
            { ...TODAY_SOURCES[1], status: 'unavailable', reason: 'request_failed' },
            TODAY_SOURCES[2],
            TODAY_SOURCES[3],
          ],
          items: todayItems().filter((entry) => !['answer', 'approve'].includes(entry.group)),
        })),
      }),
    });
    const count = findAll(root, (node) => node.className === 'bb-inbox-today-count is-unreadable')[0];
    expect(count).toBeDefined();
    expect(collectText(count)).toContain('今日決めることを読めませんでした');
    expect(collectText(count)).toContain('0件ではありません');
    expect(count.attributes.role).toBe('status');
    expect(text(root)).not.toContain('今日決めることはありません');
  });

  it('取得元が未接続なだけなら今日決めることはありませんのまま出す', async () => {
    const { root } = await mount({
      layout: 'today',
      port: fakePort({
        readInbox: vi.fn(async () => todayResult({
          sources: [
            { ...TODAY_SOURCES[0], status: 'not_connected' },
            { ...TODAY_SOURCES[1], status: 'not_connected' },
            TODAY_SOURCES[2],
            TODAY_SOURCES[3],
          ],
          items: todayItems().filter((entry) => !['answer', 'approve'].includes(entry.group)),
        })),
      }),
    });
    expect(text(root)).toContain('今日決めることはありません');
    expect(text(root)).not.toContain('今日決めることを読めませんでした');
  });

  it('段の中は sortInboxItems のまま並べ、待ち日数と3日超の is-long を出す', async () => {
    const { root } = await mount({
      layout: 'today',
      port: fakePort({ readInbox: vi.fn(async () => todayResult()), runAction: vi.fn(async () => ({ status: 'ok' })) }),
    });
    const [decide] = todaySections(root);
    expect(rowsOf(decide).map((row) => row.attributes['data-inbox-item'])).toEqual(['approve-a', 'answer-a']);
    const approveRow = rowsOf(decide).find((row) => row.attributes['data-inbox-item'] === 'approve-a');
    const answerRow = rowsOf(decide).find((row) => row.attributes['data-inbox-item'] === 'answer-a');
    expect(collectText(findAll(approveRow, (node) => node.className === 'bb-inbox-wait')[0])).toBe('今日');
    const long = findAll(answerRow, (node) => node.className === 'bb-inbox-wait is-long')[0];
    expect(collectText(long)).toBe('待ち 4日');
    expect(text(root)).not.toContain('時間前');
  });

  it('主ボタンのある行には片付けたを出さず、あとでは出す', async () => {
    const { root } = await mount({
      layout: 'today',
      port: fakePort({ readInbox: vi.fn(async () => todayResult()), runAction: vi.fn(async () => ({ status: 'ok' })) }),
    });
    const approveRow = rowsOf(todaySections(root)[0]).find((row) => row.attributes['data-inbox-item'] === 'approve-a');
    const answerRow = rowsOf(todaySections(root)[0]).find((row) => row.attributes['data-inbox-item'] === 'answer-a');
    expect(buttonIn(approveRow, '承認')).toBeDefined();
    expect(buttonIn(approveRow, 'あとで')).toBeDefined();
    expect(buttonIn(approveRow, '片付けた')).toBeUndefined();
    expect(buttonIn(answerRow, '片付けた')).toBeDefined();
  });

  it('あとでの選択肢を today の言葉にし、21時前だけ今夜を出す', async () => {
    const { root } = await mount({
      layout: 'today',
      now: new Date(2026, 9, 18, 10, 0),
      port: fakePort({ readInbox: vi.fn(async () => todayResult()) }),
    });
    const answerRow = () => rowsOf(todaySections(root)[0]).find((row) => row.attributes['data-inbox-item'] === 'answer-a');
    buttonIn(answerRow(), 'あとで').dispatch('click');
    expect(buttonIn(answerRow(), '今夜 21:00')).toBeDefined();
    expect(buttonIn(answerRow(), '明日の朝 9:00')).toBeDefined();
    expect(buttonIn(answerRow(), '来週の月曜 9:00')).toBeDefined();
    expect(buttonIn(answerRow(), '今日の夕方')).toBeUndefined();
  });

  it('読めない種類を、その group が属する段に出す', async () => {
    const { root } = await mount({
      layout: 'today',
      port: fakePort({
        readInbox: vi.fn(async () => todayResult({
          sources: [
            { ...TODAY_SOURCES[0], status: 'unavailable', reason: 'upstream_unavailable' },
            { ...TODAY_SOURCES[1], status: 'unavailable', reason: 'forbidden' },
            { ...TODAY_SOURCES[2], status: 'unavailable', reason: 'upstream_unavailable' },
            { ...TODAY_SOURCES[3], status: 'not_connected' },
          ],
          items: [],
        })),
      }),
    });
    const [decide, batch, look] = todaySections(root);
    expect(collectText(decide)).toContain('AIからの質問を読めませんでした');
    expect(collectText(decide)).toContain('自動化の人の手順を読めませんでした');
    expect(collectText(batch)).toContain('取り込み待ちを読めませんでした');
    expect(collectText(look)).toContain('新しく割り当てられたタスクは未接続です');
    expect(text(root)).not.toContain('待っているものはありません');
    expect(text(root)).toContain('まだ集めていない種類があります');
  });

  it('お知らせの読み手があるときだけ見るだけの段の下に出し、無ければ何も出さない', async () => {
    const withNotices = await mount({
      layout: 'today',
      port: fakePort({ readInbox: vi.fn(async () => todayResult()), readNotices: vi.fn(async () => ({ status: 'ok', items: [] })) }),
    });
    expect(text(withNotices.root)).toContain('お知らせはありません');
    expect(text(withNotices.root).indexOf('見るだけ')).toBeLessThan(text(withNotices.root).indexOf('お知らせはありません'));
    const without = await mount({
      layout: 'today',
      port: fakePort({ readInbox: vi.fn(async () => todayResult()) }),
    });
    expect(text(without.root)).not.toContain('お知らせはまだ集めていません');
    expect(text(without.root)).not.toContain('お知らせはありません');
  });

  it('お知らせが返らなくても受信箱の行と件数を出し、後から届いたお知らせを足す', async () => {
    let releaseNotices;
    const readNotices = vi.fn(() => new Promise((resolve) => { releaseNotices = resolve; }));
    const { root, counts } = await mount({
      layout: 'today',
      port: fakePort({ readInbox: vi.fn(async () => todayResult()), readNotices }),
    });
    expect(readNotices).toHaveBeenCalledTimes(1);
    expect(todaySections(root)).toHaveLength(3);
    expect(rowsOf(root).map((row) => row.attributes['data-inbox-item'])).toContain('answer-a');
    expect(text(root)).toContain('今日決めること 3件');
    expect(counts.at(-1)).toEqual({ count: 8, unreadable: [] });
    expect(text(root)).not.toContain('お知らせはありません');
    releaseNotices({ status: 'ok', items: [] });
    await waitFor(() => text(root).includes('お知らせはありません'));
    expect(findAll(root, (node) => node.className === 'bb-inbox-notices')).toHaveLength(1);
    expect(text(root).indexOf('見るだけ')).toBeLessThan(text(root).indexOf('お知らせはありません'));
    expect(counts.at(-1)).toEqual({ count: 8, unreadable: [] });
  });

  it('route.tab が notices でも、あとでへ移るときは tab を waiting に戻して view を残す', async () => {
    const { root, routes } = await mount({
      layout: 'today',
      route: { tab: 'notices' },
      now: new Date(2026, 9, 18, 10, 0),
      port: fakePort({
        readInbox: vi.fn(async () => todayResult({
          dispositions: [{ itemId: 'task-a', revision: 'r1', state: 'later', until: '2026-10-19T00:00:00.000Z', at: '2026-10-18T00:00:00.000Z' }],
        })),
      }),
    });
    buttonIn(root, 'あとで 1件').dispatch('click');
    expect(routes.at(-1)).toEqual({ tab: 'waiting', view: 'later' });
    expect(inboxRouteTarget(routes.at(-1))).toBe('inbox?view=later');
  });

  it('route.tab を無視して常に対応待ち側を描く', async () => {
    const { root } = await mount({
      layout: 'today',
      route: { tab: 'notices' },
      port: fakePort({ readInbox: vi.fn(async () => todayResult()), runAction: vi.fn(async () => ({ status: 'ok' })) }),
    });
    expect(todaySections(root)).toHaveLength(3);
    expect(text(root)).not.toContain('お知らせはまだ集めていません');
  });
});

describe('あとで・片付けた', () => {
  it('片付けたを押すと行を隠してホストへ伝え、片付けたの一覧から戻せる', async () => {
    const port = fakePort();
    const { root, routes } = await mount({ port });
    const row = rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'task-b');
    buttonIn(row, '片付けた').dispatch('click');
    expect(rowsOf(root).map((node) => node.attributes['data-inbox-item'])).not.toContain('task-b');
    expect(port.setDisposition).toHaveBeenCalledWith('task-b', { state: 'cleared', revision: 'r1' });
    await waitFor(() => text(root).includes('片付けた 1件'));
    buttonIn(root, '片付けた 1件').dispatch('click');
    expect(routes.at(-1)).toEqual({ tab: 'waiting', view: 'cleared' });
    const cleared = rowsOf(root);
    expect(cleared.map((node) => node.attributes['data-inbox-item'])).toEqual(['task-b']);
    buttonIn(cleared[0], '対応待ちに戻す').dispatch('click');
    expect(port.setDisposition).toHaveBeenLastCalledWith('task-b', { state: 'open' });
    await waitFor(() => rowsOf(root).length === 0);
  });

  it('あとでは選んだ時刻まで隠し、あとでの一覧に戻る時刻を出す', async () => {
    const port = fakePort();
    const { root } = await mount({ port, now: new Date(2026, 9, 18, 10, 0) });
    const candidates = () => rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'candidates');
    buttonIn(candidates(), 'あとで').dispatch('click');
    expect(buttonIn(candidates(), 'あとで').attributes['aria-expanded']).toBe('true');
    buttonIn(candidates(), '明日の朝').dispatch('click');
    const [, change] = port.setDisposition.mock.calls.at(-1);
    expect(change.state).toBe('later');
    expect(change.revision).toBe('12');
    expect(new Date(change.until).getHours()).toBe(9);
    expect(rowsOf(root).map((node) => node.attributes['data-inbox-item'])).not.toContain('candidates');
    expect(collectText(findAll(root, (node) => node.attributes?.role === 'tab')[0])).toBe('対応待ち5');
    buttonIn(root, 'あとで 1件').dispatch('click');
    expect(text(root)).toContain('10/19 9:00に戻ります');
  });

  it('ホストが失敗したら行を戻して理由を出す', async () => {
    const port = fakePort({ setDisposition: vi.fn(async () => ({ status: 'unavailable', reason: 'store_unavailable' })) });
    const { root } = await mount({ port });
    const row = rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'task-a');
    buttonIn(row, '片付けた').dispatch('click');
    await waitFor(() => text(root).includes('片付けられませんでした'));
    expect(rowsOf(root).map((node) => node.attributes['data-inbox-item'])).toContain('task-a');
  });

  it('開いたら外す行は、開いたときに片付けたへ移し、移動は止めない', async () => {
    const port = fakePort({ setDisposition: vi.fn(async () => ({ status: 'unavailable', reason: 'store_unavailable' })) });
    const { root, navigations } = await mount({ port });
    const row = rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'task-a');
    expect(linkIn(row).attributes.href).toBe('#tasks?task=task-a');
    linkIn(row).dispatch('click');
    expect(port.setDisposition).toHaveBeenCalledWith('task-a', { state: 'cleared', revision: 'r1' });
    expect(navigations).toEqual(['#tasks?task=task-a']);
    const aggregate = rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'candidates');
    linkIn(aggregate).dispatch('click');
    expect(port.setDisposition).toHaveBeenCalledTimes(1);
  });
});

describe('行のボタン', () => {
  it('ホストが付けた操作を行に出し、押すとホストの操作を呼んで読み直す', async () => {
    const runAction = vi.fn(async () => ({ status: 'ok' }));
    const readInbox = vi.fn(async () => okResult({
      items: [item('approval', { group: 'approve', kind: 'automation_step', title: '自動化の人の手順', actions: [{ id: 'approve', label: '承認', tone: 'primary' }, { id: 'reject', label: '却下', tone: 'danger' }] })],
      sources: [{ kind: 'automation_step', label: '自動化の人の手順', group: 'approve', status: 'ok' }],
    }));
    const { root } = await mount({ port: fakePort({ readInbox, runAction }) });
    const row = rowsOf(root)[0];
    buttonIn(row, '承認').dispatch('click');
    expect(runAction).toHaveBeenCalledWith('approval', 'approve');
    await waitFor(() => readInbox.mock.calls.length === 2);
  });

  it('runAction を渡さないホストでは操作のボタンを出さない', async () => {
    const readInbox = vi.fn(async () => okResult({
      items: [item('approval', { group: 'approve', actions: [{ id: 'approve', label: '承認' }] })],
    }));
    const { root } = await mount({ port: fakePort({ readInbox }) });
    expect(buttonIn(rowsOf(root)[0], '承認')).toBeUndefined();
  });
});

describe('元に戻す（undoWindowMs）', () => {
  const ACTION_SOURCES = [{ kind: 'automation_step', label: '自動化の人の手順', group: 'approve', status: 'ok' }];
  const ACTION_ITEMS = [item('approval', {
    kind: 'automation_step',
    group: 'approve',
    title: '自動化の人の手順',
    actions: [{ id: 'approve', label: '承認', tone: 'primary' }],
  })];

  function actionPort(overrides = {}) {
    return fakePort({
      readInbox: vi.fn(async () => okResult({ sources: ACTION_SOURCES, items: ACTION_ITEMS, uncollected: [] })),
      runAction: vi.fn(async () => ({ status: 'ok' })),
      ...overrides,
    });
  }

  it('押すとすぐ行と件数から外し、元に戻すと runAction を呼ばずに戻す', async () => {
    const timers = fakeTimers();
    const port = actionPort();
    const { root, counts } = await mount({ port, undoWindowMs: 5000, timers });
    expect(counts.at(-1)).toEqual({ count: 1, unreadable: [] });
    buttonIn(rowsOf(root)[0], '承認').dispatch('click');
    expect(port.runAction).not.toHaveBeenCalled();
    expect(rowsOf(root)).toEqual([]);
    expect(counts.at(-1)).toEqual({ count: 0, unreadable: [] });
    expect(text(root)).toContain('「承認」を実行します。');
    expect(timers.size()).toBe(1);
    buttonIn(root, '元に戻す').dispatch('click');
    expect(port.runAction).not.toHaveBeenCalled();
    expect(rowsOf(root).map((row) => row.attributes['data-inbox-item'])).toEqual(['approval']);
    expect(counts.at(-1)).toEqual({ count: 1, unreadable: [] });
    expect(text(root)).not.toContain('「承認」を実行します。');
    expect(timers.size()).toBe(0);
  });

  it('元に戻す待ちの間に再読み込みが走り、同じ id の units が 2→5 に変わっても、一覧は0行・onCount は 0（他の行が無いとき）になる', async () => {
    const timers = fakeTimers();
    const approval = (units) => item('approval', {
      kind: 'automation_step',
      group: 'approve',
      title: '自動化の人の手順',
      units,
      actions: [{ id: 'approve', label: '承認', tone: 'primary' }],
    });
    const readInbox = vi.fn()
      .mockResolvedValueOnce(okResult({ sources: ACTION_SOURCES, items: [approval(2)], uncollected: [] }))
      .mockResolvedValueOnce(okResult({ sources: ACTION_SOURCES, items: [approval(5)], uncollected: [] }));
    const port = actionPort({ readInbox });
    const { root, view, counts } = await mount({ port, undoWindowMs: 5000, timers });
    expect(counts.at(-1)).toEqual({ count: 2, unreadable: [] });
    buttonIn(rowsOf(root)[0], '承認').dispatch('click');
    expect(counts.at(-1)).toEqual({ count: 0, unreadable: [] });
    await view.load();
    expect(rowsOf(root)).toEqual([]);
    expect(counts.at(-1)).toEqual({ count: 0, unreadable: [] });
  });

  it('送信が始まったら元に戻すを出さず、二重に送らない', async () => {
    const timers = fakeTimers();
    let release;
    const runAction = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    const port = actionPort({ runAction });
    const { root } = await mount({ port, undoWindowMs: 5000, timers });
    buttonIn(rowsOf(root)[0], '承認').dispatch('click');
    const [id] = [...timers.scheduled.keys()];
    timers.run(id);
    expect(runAction).toHaveBeenCalledTimes(1);
    expect(text(root)).toContain('「承認」を実行しています。');
    expect(buttonIn(root, '元に戻す')).toBeUndefined();
    expect(rowsOf(root)).toEqual([]);
    timers.run(id);
    expect(runAction).toHaveBeenCalledTimes(1);
    release({ status: 'ok' });
    await waitFor(() => text(root).includes('自動化の人の手順'));
  });

  it('時間が過ぎたら1回だけ runAction を呼び、成功で読み直す', async () => {
    const timers = fakeTimers();
    const port = actionPort();
    const { root } = await mount({ port, undoWindowMs: 5000, timers });
    buttonIn(rowsOf(root)[0], '承認').dispatch('click');
    const [id] = [...timers.scheduled.keys()];
    timers.run(id);
    await waitFor(() => port.readInbox.mock.calls.length === 2);
    expect(port.runAction).toHaveBeenCalledTimes(1);
    expect(port.runAction).toHaveBeenCalledWith('approval', 'approve');
    await waitFor(() => text(root).includes('自動化の人の手順'));
    expect(text(root)).not.toContain('「承認」を実行します。');
  });

  it('送信が成功してから再取得が終わるまでは行もボタンも出さず、再クリックで二重送信しない', async () => {
    const timers = fakeTimers();
    let releaseRead;
    const readInbox = vi.fn()
      .mockResolvedValueOnce(okResult({ sources: ACTION_SOURCES, items: ACTION_ITEMS, uncollected: [] }))
      .mockImplementationOnce(() => new Promise((resolve) => { releaseRead = resolve; }));
    const port = actionPort({ readInbox });
    const { root } = await mount({ port, undoWindowMs: 5000, timers });
    buttonIn(rowsOf(root)[0], '承認').dispatch('click');
    const [id] = [...timers.scheduled.keys()];
    timers.run(id);
    await waitFor(() => readInbox.mock.calls.length === 2);
    expect(port.runAction).toHaveBeenCalledTimes(1);
    expect(rowsOf(root)).toEqual([]);
    expect(buttonIn(root, '承認')).toBeUndefined();
    expect(buttonIn(root, '元に戻す')).toBeUndefined();
    releaseRead(okResult({ sources: ACTION_SOURCES, items: [], uncollected: [] }));
    await waitFor(() => !text(root).includes('読み込んでいます'));
    expect(rowsOf(root)).toEqual([]);
    expect(port.runAction).toHaveBeenCalledTimes(1);
  });

  it('失敗したら行を戻して今と同じ文で知らせる', async () => {
    const timers = fakeTimers();
    const port = actionPort({ runAction: vi.fn(async () => ({ status: 'unavailable', reason: 'upstream_unavailable' })) });
    const { root } = await mount({ port, undoWindowMs: 5000, timers });
    buttonIn(rowsOf(root)[0], '承認').dispatch('click');
    const [id] = [...timers.scheduled.keys()];
    timers.run(id);
    await waitFor(() => text(root).includes('「承認」を実行できませんでした'));
    expect(text(root)).toContain('元の記録を読めません（upstream_unavailable）');
    expect(rowsOf(root).map((row) => row.attributes['data-inbox-item'])).toEqual(['approval']);
    expect(text(root)).not.toContain('「承認」を実行します。');
    expect(port.readInbox).toHaveBeenCalledTimes(1);
  });

  it('Aが失敗したあとBが成功しても、Aの失敗通知を消さない', async () => {
    const timers = fakeTimers();
    const items = [
      item('a', {
        kind: 'automation_step',
        group: 'approve',
        title: 'Aの手順',
        actions: [{ id: 'go', label: '実行A', tone: 'primary' }],
      }),
      item('b', {
        kind: 'automation_step',
        group: 'approve',
        title: 'Bの手順',
        actions: [{ id: 'go', label: '実行B', tone: 'primary' }],
      }),
    ];
    const readInbox = vi.fn(async () => okResult({ sources: ACTION_SOURCES, items, uncollected: [] }));
    const runAction = vi.fn(async (itemId) => (itemId === 'a'
      ? { status: 'unavailable', reason: 'upstream_unavailable' }
      : { status: 'ok' }));
    const port = actionPort({ readInbox, runAction });
    const { root } = await mount({ port, undoWindowMs: 5000, timers });
    buttonIn(rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'a'), '実行A').dispatch('click');
    buttonIn(rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'b'), '実行B').dispatch('click');
    const [first, second] = [...timers.scheduled.keys()];
    timers.run(first);
    await waitFor(() => text(root).includes('「実行A」を実行できませんでした'));
    timers.run(second);
    await waitFor(() => port.readInbox.mock.calls.length === 2);
    expect(text(root)).toContain('「実行A」を実行できませんでした');
    expect(text(root)).not.toContain('「実行B」を実行できませんでした');
  });

  it('既定（undoWindowMs 未指定）では、片付けたの失敗通知の後に別の行の action が成功すると通知が消える', async () => {
    const items = [
      item('task-a', { title: '片付ける行' }),
      ...ACTION_ITEMS,
    ];
    const port = fakePort({
      readInbox: vi.fn(async () => okResult({
        sources: [...ACTION_SOURCES, { kind: 'assigned_task', label: '新しく割り当てられたタスク', group: 'task', status: 'ok' }],
        items,
        uncollected: [],
      })),
      setDisposition: vi.fn(async (itemId) => (itemId === 'task-a'
        ? { status: 'unavailable', reason: 'store_unavailable' }
        : { status: 'ok' })),
      runAction: vi.fn(async () => ({ status: 'ok' })),
    });
    const { root, counts } = await mount({ port });
    buttonIn(rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'task-a'), '片付けた').dispatch('click');
    await waitFor(() => text(root).includes('片付けられませんでした'));
    buttonIn(rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'approval'), '承認').dispatch('click');
    await waitFor(() => port.readInbox.mock.calls.length === 2);
    expect(text(root)).not.toContain('片付けられませんでした');
    expect(counts.at(-1)).toEqual({ count: 2, unreadable: [] });
  });

  it('destroy で残っている操作はタイマーを止めてすぐ送る', async () => {
    const timers = fakeTimers();
    const port = actionPort();
    const { root, view } = await mount({ port, undoWindowMs: 5000, timers });
    buttonIn(rowsOf(root)[0], '承認').dispatch('click');
    view.destroy();
    expect(port.runAction).toHaveBeenCalledWith('approval', 'approve');
    expect(timers.size()).toBe(0);
    expect(root.children).toEqual([]);
  });

  it('pending が無いときの件数は countInboxWaiting の結果のまま', async () => {
    const { counts } = await mount({ port: fakePort() });
    expect(counts.at(-1)).toEqual(countInboxWaiting(okResult(), NOW));
  });

  it('undoWindowMs が0なら従来どおり結果を待って読み直し、帯を出さない', async () => {
    const timers = fakeTimers();
    const port = actionPort();
    const { root } = await mount({ port, undoWindowMs: 0, timers });
    buttonIn(rowsOf(root)[0], '承認').dispatch('click');
    expect(port.runAction).toHaveBeenCalledWith('approval', 'approve');
    expect(text(root)).not.toContain('「承認」を実行します。');
    expect(timers.size()).toBe(0);
    // The only timer is the one that holds the result before the rows are read again.
    await waitFor(() => timers.size() === 1);
    timers.run([...timers.scheduled.keys()][0]);
    await waitFor(() => port.readInbox.mock.calls.length === 2);
  });
});

describe('createLocalInboxDispositions', () => {
  function memoryStorage() {
    const values = new Map();
    return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), values };
  }

  function readLegacy(raw) {
    const storage = memoryStorage();
    storage.setItem('brainbase.inbox.dispositions.v1', raw);
    return createLocalInboxDispositions(storage, { now: () => NOW }).list();
  }

  it('applies an omitted revision only to an unversioned item', () => {
    const dispositions = readLegacy(JSON.stringify([{ itemId: 'a', state: 'cleared', at: NOW }]));
    for (const [revision, count] of [[null, 0], ['r1', 1]]) {
      expect(countInboxWaiting(okResult({ items: [item('a', { revision })], dispositions }), NOW).count).toBe(count);
    }
  });

  it('returns expired legacy holds to the waiting queue', () => {
    const dispositions = readLegacy(JSON.stringify([{ itemId: 'a', state: 'later', until: '2026-10-17T03:00:00Z' }]));
    expect(dispositions).toEqual([]);
    expect(countInboxWaiting(okResult({ items: [item('a', { revision: null })], dispositions }), NOW).count).toBe(1);
  });

  it('keeps a 29-day-old clear and drops it at 30 days and beyond', () => {
    const entries = [29, 30, 31].map(days => ({
      itemId: String(days), state: 'cleared', at: new Date(NOW.getTime() - days * 86400000).toISOString(),
    }));
    expect(readLegacy(JSON.stringify(entries))).toEqual([entries[0]]);
  });

  it('ignores missing item ids and malformed JSON', () => {
    const valid = { itemId: 'a', state: 'cleared', at: NOW.toISOString() };
    expect(readLegacy(JSON.stringify([{ state: 'cleared', at: NOW }, valid]))).toEqual([valid]);
    expect(readLegacy('{')).toEqual([]);
  });

  it('人ごとの鍵に片付けた・あとでを残し、過ぎたあとでと30日を過ぎた片付けたを落とす', () => {
    const storage = memoryStorage();
    let clock = NOW;
    const store = createLocalInboxDispositions(storage, { personId: 'per_a', now: () => clock });
    expect(store.set('task-a', { state: 'cleared', revision: 'r1' })).toEqual({ status: 'ok' });
    expect(store.set('candidates', { state: 'later', until: '2026-10-19T00:00:00.000Z', revision: '12' })).toEqual({ status: 'ok' });
    expect([...storage.values.keys()]).toEqual(['brainbase.inbox.dispositions.v1:per_a']);
    expect(store.list().map((entry) => [entry.itemId, entry.state])).toEqual([['task-a', 'cleared'], ['candidates', 'later']]);
    expect(createLocalInboxDispositions(storage, { personId: 'per_b', now: () => clock }).list()).toEqual([]);
    clock = new Date('2026-10-20T00:00:00.000Z');
    expect(store.list().map((entry) => entry.itemId)).toEqual(['task-a']);
    clock = new Date('2026-11-18T00:00:00.000Z');
    expect(store.list()).toEqual([]);
    clock = NOW;
    store.set('task-a', { state: 'open' });
    expect(store.list().map((entry) => entry.itemId)).toEqual(['candidates']);
  });

  it('保存できないときは store_unavailable を返し、読めないときは何も残っていないとして読む', () => {
    expect(createLocalInboxDispositions(null).set('x', { state: 'cleared', revision: null })).toEqual({ status: 'unavailable', reason: 'store_unavailable' });
    const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    const store = createLocalInboxDispositions(broken);
    expect(store.list()).toEqual([]);
    expect(store.set('x', { state: 'cleared', revision: null })).toEqual({ status: 'unavailable', reason: 'store_unavailable' });
  });

  it('withLocalInboxDispositions は読み手の結果に残した状態を添え、全体が読めないときはそのまま返す', async () => {
    const storage = memoryStorage();
    const store = createLocalInboxDispositions(storage, { now: () => NOW });
    const port = withLocalInboxDispositions({ readInbox: async () => okResult({ dispositions: undefined }) }, store);
    await port.setDisposition('task-a', { state: 'cleared', revision: 'r1' });
    expect((await port.readInbox()).dispositions.map((entry) => entry.itemId)).toEqual(['task-a']);
    expect(port.runAction).toBeUndefined();
    const failing = withLocalInboxDispositions({ readInbox: async () => ({ status: 'unavailable', reason: 'x' }) }, store);
    expect(await failing.readInbox()).toEqual({ status: 'unavailable', reason: 'x' });
  });
});

describe('お知らせ', () => {
  it('読み手が無いときは「まだ集めていません」と出し、0件と見せない', async () => {
    const { root } = await mount({ route: { tab: 'notices' } });
    expect(text(root)).toContain('お知らせはまだ集めていません');
    expect(text(root)).not.toContain('待っているものはありません');
  });
});

describe('行の操作の手触り', () => {
  const APPROVE_SOURCES = [{ kind: 'agent_registration', label: 'AIの登録申請', group: 'approve', status: 'ok' }];

  function registration(overrides = {}) {
    return item('reg-1', {
      kind: 'agent_registration',
      group: 'approve',
      title: 'Codex（研究用）の登録申請',
      detail: '申請の理由: 調査を任せたい',
      facts: [
        { label: '依頼', value: '田中さん' },
        { label: '対象', value: 'brainbase' },
        { label: '空', value: '  ' },
      ],
      actions: [
        { id: 'approve', label: '承認する', tone: 'primary', doneLabel: '承認しました' },
        { id: 'reject', label: '断る', tone: 'danger', confirm: 'この申請を断ります。取り消せません。', doneLabel: '断りました' },
      ],
      ...overrides,
    });
  }

  function registrationPort(overrides = {}) {
    return fakePort({
      readInbox: vi.fn(async () => okResult({ sources: APPROVE_SOURCES, items: [registration()], uncollected: [] })),
      runAction: vi.fn(async () => ({ status: 'ok' })),
      ...overrides,
    });
  }

  const announcerOf = (root) => findAll(root, (node) => String(node.className).includes('bb-inbox-announcer'))[0];

  it('送っている間は行のボタンを止め、もう一度押しても1回しか送らない', async () => {
    let release;
    const runAction = vi.fn(() => new Promise((resolve) => { release = resolve; }));
    const timers = fakeTimers();
    const { root } = await mount({ port: registrationPort({ runAction }), timers });
    buttonIn(rowsOf(root)[0], '承認する').dispatch('click');
    const row = rowsOf(root)[0];
    expect(row.attributes['aria-busy']).toBe('true');
    expect(text(row)).toContain('送っています');
    for (const label of ['承認する', '断る', 'あとで', '片付けた']) {
      expect(buttonIn(row, label).attributes.disabled).toBe('');
    }
    // A press on a disabled button can still reach the handler in old browsers; it sends nothing.
    buttonIn(row, '承認する').dispatch('click');
    expect(runAction).toHaveBeenCalledTimes(1);
    release({ status: 'ok' });
    await waitFor(() => text(root).includes('✓ 承認しました'));
  });

  it('成功してから結果を出し、表示中は件数に数えず、時間が過ぎてから読み直す', async () => {
    const timers = fakeTimers();
    const port = registrationPort();
    const { root, counts } = await mount({ port, timers, doneShownMs: 900 });
    expect(counts.at(-1).count).toBe(1);
    buttonIn(rowsOf(root)[0], '承認する').dispatch('click');
    await waitFor(() => text(root).includes('✓ 承認しました'));
    const row = rowsOf(root)[0];
    expect(buttonIn(row, '断る')).toBeUndefined();
    expect(counts.at(-1).count).toBe(0);
    expect(port.readInbox).toHaveBeenCalledTimes(1);
    const [id] = [...timers.scheduled.keys()];
    expect(timers.scheduled.get(id).ms).toBe(900);
    port.readInbox.mockResolvedValueOnce(okResult({ sources: APPROVE_SOURCES, items: [], uncollected: [] }));
    timers.run(id);
    await waitFor(() => port.readInbox.mock.calls.length === 2);
    await waitFor(() => rowsOf(root).length === 0);
  });

  it('失敗したら結果を出さず、行とボタンを戻して理由を出す', async () => {
    const timers = fakeTimers();
    const port = registrationPort({ runAction: vi.fn(async () => ({ status: 'unavailable', reason: 'forbidden' })) });
    const { root } = await mount({ port, timers });
    buttonIn(rowsOf(root)[0], '承認する').dispatch('click');
    await waitFor(() => text(root).includes('「承認する」を実行できませんでした'));
    const row = rowsOf(root)[0];
    expect(text(root)).not.toContain('✓');
    expect(row.attributes['aria-busy']).toBeUndefined();
    expect(buttonIn(row, '承認する').attributes.disabled).toBeUndefined();
    expect(timers.size()).toBe(0);
  });

  it('最初の件数は読み上げず、成功のときは結果と件数をまとめて読む', async () => {
    const timers = fakeTimers();
    const { root } = await mount({ port: registrationPort(), timers });
    expect(announcerOf(root).attributes.role).toBe('status');
    expect(announcerOf(root).attributes['aria-live']).toBe('polite');
    expect(announcerOf(root).textContent).toBe('');
    buttonIn(rowsOf(root)[0], '承認する').dispatch('click');
    await waitFor(() => announcerOf(root).textContent === '承認しました。対応待ち 0件');
  });

  it('件数が変わったら対応待ちの件数を読む', async () => {
    const { root } = await mount({ port: fakePort() });
    buttonIn(rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'task-a'), '片付けた').dispatch('click');
    await waitFor(() => announcerOf(root).textContent === '対応待ち 16件');
  });

  it('名前つきの項目を題名の下に並べ、空の項目は出さない', async () => {
    const { root } = await mount({ port: registrationPort() });
    const list = findAll(rowsOf(root)[0], (node) => node.tagName === 'DL')[0];
    expect(findAll(list, (node) => node.tagName === 'DT').map(collectText)).toEqual(['依頼', '対象']);
    expect(findAll(list, (node) => node.tagName === 'DD').map(collectText)).toEqual(['田中さん', 'brainbase']);
    expect(text(rowsOf(root)[0])).toContain('申請の理由: 調査を任せたい');
  });

  describe('取り消せない操作の確認', () => {
    const focused = [];
    beforeEach(() => {
      focused.length = 0;
      FakeElement.prototype.focus = function focus() { focused.push(this); };
    });
    afterEach(() => { delete FakeElement.prototype.focus; });

    it('1回目では送らず、行の中に確かめる帯を出して送るボタンへフォーカスを移す', async () => {
      const port = registrationPort();
      const { root } = await mount({ port });
      buttonIn(rowsOf(root)[0], '断る').dispatch('click');
      expect(port.runAction).not.toHaveBeenCalled();
      const row = rowsOf(root)[0];
      expect(text(row)).toContain('この申請を断ります。取り消せません。');
      expect(buttonIn(row, '承認する')).toBeUndefined();
      expect(focused.at(-1)).toBe(buttonIn(row, '断る'));
      buttonIn(row, '断る').dispatch('click');
      expect(port.runAction).toHaveBeenCalledWith('reg-1', 'reject');
      await waitFor(() => text(root).includes('✓ 断りました'));
    });

    it('やめるで送らずに戻し、元のボタンへフォーカスを返す', async () => {
      const port = registrationPort();
      const { root } = await mount({ port });
      buttonIn(rowsOf(root)[0], '断る').dispatch('click');
      buttonIn(rowsOf(root)[0], 'やめる').dispatch('click');
      const row = rowsOf(root)[0];
      expect(text(row)).not.toContain('取り消せません');
      expect(buttonIn(row, '承認する')).toBeDefined();
      expect(focused.at(-1)).toBe(buttonIn(row, '断る'));
      expect(port.runAction).not.toHaveBeenCalled();
    });

    it('確かめてから元に戻すの帯へ進む（undoWindowMs）', async () => {
      const timers = fakeTimers();
      const port = registrationPort();
      const { root } = await mount({ port, undoWindowMs: 5000, timers });
      buttonIn(rowsOf(root)[0], '断る').dispatch('click');
      expect(timers.size()).toBe(0);
      buttonIn(rowsOf(root)[0], '断る').dispatch('click');
      expect(text(root)).toContain('「断る」を実行します。');
      expect(port.runAction).not.toHaveBeenCalled();
    });

    it('読み直しで行の版が変わったら帯を閉じる', async () => {
      const port = registrationPort();
      const { root, view } = await mount({ port });
      buttonIn(rowsOf(root)[0], '断る').dispatch('click');
      port.readInbox.mockResolvedValueOnce(okResult({ sources: APPROVE_SOURCES, items: [registration({ revision: 'r2' })], uncollected: [] }));
      await view.load();
      expect(text(rowsOf(root)[0])).not.toContain('取り消せません');
      expect(buttonIn(rowsOf(root)[0], '承認する')).toBeDefined();
    });
  });

  describe('期限', () => {
    it('過ぎた・24時間以内・それより先で言葉を変える', () => {
      expect(inboxDueLabel('2026-10-18T02:00:00.000Z', NOW)).toEqual({ state: 'expired', text: '期限切れ' });
      expect(inboxDueLabel('2026-10-18T08:00:00.000Z', NOW)).toEqual({ state: 'soon', text: '期限まであと5時間' });
      expect(inboxDueLabel('2026-10-18T03:20:00.000Z', NOW)).toEqual({ state: 'soon', text: '期限まであと20分' });
      expect(inboxDueLabel('2026-10-20T00:00:00.000Z', NOW).state).toBe('later');
      expect(inboxDueLabel('2026-10-20T00:00:00.000Z', NOW).text).toMatch(/^期限 10\/20 /u);
      expect(inboxDueLabel(null, NOW)).toBeNull();
    });

    it('期限切れでも行を隠さず、操作も送らない', async () => {
      const port = registrationPort({
        readInbox: vi.fn(async () => okResult({ sources: APPROVE_SOURCES, items: [registration({ dueAt: '2026-10-17T00:00:00.000Z' })], uncollected: [] })),
      });
      const { root, counts } = await mount({ port });
      const due = findAll(rowsOf(root)[0], (node) => String(node.className).startsWith('bb-inbox-due'))[0];
      expect(due.className).toBe('bb-inbox-due is-expired');
      expect(collectText(due)).toBe('期限切れ');
      expect(counts.at(-1).count).toBe(1);
      expect(port.runAction).not.toHaveBeenCalled();
    });
  });
});

describe('opt-in compact inbox cards', () => {
  it('keeps card layout dimensions in shared or card-scoped tokens', () => {
    const css = readFileSync(new URL('../../ui/inbox.css', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)];
    const scopedTokens = rules.filter(([, , declarations]) => /--inbox-card-[\w-]+\s*:/u.test(declarations));
    expect(scopedTokens.length).toBeGreaterThan(0);
    for (const [, selector] of scopedTokens) {
      expect(selector.trim()).toBe('.bb-inbox.is-cards');
    }

    const cardRules = rules.filter(([, selector]) => /\.bb-inbox\.is-cards\b|\.bb-inbox-card\b/u.test(selector));

    expect(cardRules.length).toBeGreaterThan(0);
    for (const [, selector, declarations] of cardRules) {
      expect(declarations, selector.trim()).not.toMatch(
        /(?:^|;)\s*(?:(?:margin|padding|gap|min-width|width|min-height|height|border-radius|top|bottom|grid-template-columns)(?:-[\w-]+)?)\s*:[^;]*\dpx\b/u,
      );
    }
  });

  it('lets the card tab count grow with its text instead of fixing its height', () => {
    const css = readFileSync(new URL('../../ui/inbox.css', import.meta.url), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//gu, '');
    const countRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .filter(([, selector, declarations]) => selector.trim() === '.bb-inbox.is-cards .bb-inbox-count' && /display\s*:/u.test(declarations));
    expect(countRules).toHaveLength(1);
    const declarations = countRules[0][2];
    expect(declarations).toMatch(/(?:^|;)\s*min-height\s*:\s*var\(--inbox-card-count-size\)/u);
    expect(declarations).toMatch(/(?:^|;)\s*height\s*:\s*auto\b/u);
    expect(declarations).toMatch(/(?:^|;)\s*line-height\s*:\s*normal\b/u);
  });

  it('maps four tabs to existing routes without fabricating notices', async () => {
    const { root, routes } = await mount({ layout: 'cards' });
    const tabs = () => findAll(root, n => n.attributes?.role === 'tab');
    expect(tabs().map(n => n.textContent)).toEqual(['対応待ち', 'お知らせ', '保留', '対応済']);
    expect(findAll(root, n => n.attributes?.role === 'tablist')[0].className.split(' ')).toContain('bb-ws-tabs--prominent');
    tabs()[2].dispatch('click'); expect(routes.at(-1)).toEqual({ tab: 'waiting', view: 'later' });
    tabs()[3].dispatch('click'); expect(routes.at(-1)).toEqual({ tab: 'waiting', view: 'cleared' });
    tabs()[1].dispatch('click'); expect(text(root)).toContain('お知らせはまだ集めていません');
  });
  it('opens details without acting, preserves the source link, and closes with Escape', async () => {
    const port = fakePort({ runAction: vi.fn() }); const { root, navigations } = await mount({ layout: 'cards', port });
    const row = () => rowsOf(root).find(n => n.attributes['data-inbox-item'] === 'task-a');
    buttonIn(row(), '確認').dispatch('click'); expect(port.runAction).not.toHaveBeenCalled(); expect(navigations).toEqual([]);
    findAll(row(), n => n.className === 'bb-inbox-card-detail')[0].dispatch('keydown', { key: 'Escape' });
    expect(findAll(row(), n => n.className === 'bb-inbox-card-detail')[0].attributes).toHaveProperty('hidden');
    expect(port.setDisposition).not.toHaveBeenCalled();
    buttonIn(row(), '確認').dispatch('click');
    const source = linkIn(row()); expect(source.attributes.href).toBe('#tasks?task=task-a'); source.dispatch('click');
    expect(navigations).toEqual(['#tasks?task=task-a']);
    expect(port.setDisposition).toHaveBeenCalledWith('task-a', { state: 'cleared', revision: 'r1' });
  });
  it('keeps irreversible confirmation and failures without a false success', async () => {
    const request = item('request', { kind: 'agent_request', group: 'approve', actions: [{ id: 'deny', label: '断る', tone: 'danger', confirm: '取り消せません。' }] });
    const port = fakePort({ readInbox: vi.fn(async () => okResult({ items: [request], sources: [{ kind: 'agent_request', group: 'approve', label: '申請', status: 'ok' }] })), runAction: vi.fn(async () => ({ status: 'unavailable', reason: 'forbidden' })) });
    const { root } = await mount({ layout: 'cards', port });
    buttonIn(root, '却下').dispatch('click'); expect(text(root)).toContain('取り消せません'); expect(port.runAction).not.toHaveBeenCalled();
    const band = findAll(root, n => n.className === 'bb-inbox-confirm')[0]; buttonIn(band, '却下').dispatch('click');
    await waitFor(() => text(root).includes('forbidden')); expect(port.runAction).toHaveBeenCalledTimes(1); expect(rowsOf(root)).toHaveLength(1);
  });
  it('keeps unreadable kinds visible and qualifies an incomplete count', async () => {
    const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [], sources: [{ kind: 'assigned_task', group: 'task', label: 'タスク', status: 'unavailable', reason: 'forbidden' }] })) }) });
    expect(text(root)).toContain('0件ではありません'); expect(text(root)).not.toContain('待っているものはありません');
    expect(findAll(root, n => n.attributes?.role === 'tab')[0].children[0].textContent).toBe('0+');
  });
  it('changes only the inbox disposition on 対応済 and resumes it', async () => {
    const port = fakePort({ runAction: vi.fn() }); const { root } = await mount({ layout: 'cards', port });
    const row = () => rowsOf(root).find(n => n.attributes['data-inbox-item'] === 'task-a');
    buttonIn(row(), '対応済').dispatch('click'); expect(port.runAction).not.toHaveBeenCalled();
    expect(port.setDisposition).toHaveBeenCalledWith('task-a', { state: 'cleared', revision: 'r1' });
    findAll(root, n => n.attributes?.role === 'tab')[3].dispatch('click'); expect(row()).toBeTruthy(); buttonIn(row(), '再開').dispatch('click');
    expect(port.setDisposition).toHaveBeenLastCalledWith('task-a', { state: 'open' });
  });
});

describe('card filters follow kinds instead of work groups', () => {
  it('includes waiting tasks and suggested meetings in their respective filters', async () => {
    const entries = [item('waiting', { kind: 'waiting_task', group: 'answer' }), item('bulk', { kind: 'meeting_triage', group: 'triage' }), item('memory', { kind: 'memory_candidates', group: 'triage' })];
    const port = fakePort({ readInbox: vi.fn(async () => okResult({ items: entries, sources: entries.map(row => ({ kind: row.kind, group: row.group, status: 'ok' })) })) });
    const { root } = await mount({ layout: 'cards', port });
    buttonIn(root, 'タスク').dispatch('click'); expect(rowsOf(root).map(row => row.attributes['data-inbox-item'])).toEqual(['waiting']);
    buttonIn(root, '会議の振り分け').dispatch('click'); expect(rowsOf(root).map(row => row.attributes['data-inbox-item'])).toEqual(['bulk']);
    buttonIn(root, '記憶・取り込み').dispatch('click'); expect(rowsOf(root).map(row => row.attributes['data-inbox-item'])).toEqual(['memory']);
  });
  it('does not qualify a known notice count because another inbox source failed', async () => {
    const port = fakePort({ readInbox: vi.fn(async () => okResult({ items: [], sources: [{ kind: 'assigned_task', group: 'task', label: 'タスク', status: 'unavailable' }] })), readNotices: vi.fn(async () => ({ status: 'ok', items: [] })) });
    const { root } = await mount({ layout: 'cards', port });
    findAll(root, n => n.attributes?.role === 'tab')[1].dispatch('click');
    await waitFor(() => collectText(findAll(root, n => n.attributes?.role === 'tab')[1]) === 'お知らせ0');
    expect(collectText(findAll(root, n => n.attributes?.role === 'tab')[1])).not.toContain('+');
  });
});

describe('cards preserve exceptional source states and focus', () => {
  it('links both openers to a unique detail without changing the item key', async () => {
    const ids = ['a b', 'a%20b', 'a\tb'];
    const port = fakePort({ readInbox: async () => okResult({ items: ids.map(id => item(id)) }) });
    const { root } = await mount({ layout: 'cards', port });
    const details = rowsOf(root).map(row => {
      const id = row.attributes['data-inbox-item'];
      const detail = findAll(row, n => n.tagName === 'SECTION')[0].attributes.id;
      expect(detail).not.toMatch(/\s/u);
      expect(buttonIn(row, '題名 ' + id).attributes['aria-controls']).toBe(detail);
      expect(buttonIn(row, '確認').attributes['aria-controls']).toBe(detail);
      return detail;
    });
    expect(rowsOf(root).map(row => row.attributes['data-inbox-item'])).toEqual(ids);
    expect(new Set(details).size).toBe(ids.length);
  });

  it('excludes future groups from category results and counts even for a known kind', async () => {
    const items = [item('known'), item('future', { group: 'future_group', units: 2 })];
    const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: async () => okResult({ items }) }) });
    expect(text(root)).toContain('その他');
    buttonIn(root, 'タスク、1件').dispatch('click');
    expect(text(root)).not.toContain('その他');
    expect(rowsOf(root).map(row => row.attributes['data-inbox-item'])).toEqual(['known']);
    expect(collectText(findAll(root, n => n.attributes?.role === 'tab')[0])).toBe('対応待ち3');
    buttonIn(root, 'すべて').dispatch('click');
    expect(rowsOf(root)).toHaveLength(2);
  });

  it('renders a readable future group instead of silently dropping its card or count', async () => {
    const future = item('future', { kind: 'future_kind', group: 'future_group', units: 2 });
    const { root, counts } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [future], sources: [{ kind: 'future_kind', group: 'future_group', status: 'ok' }] })) }) });
    expect(rowsOf(root)).toHaveLength(1); expect(text(root)).toContain('その他');
    expect(collectText(findAll(root, n => n.attributes?.role === 'tab')[0])).toBe('対応待ち2');
    expect(counts.at(-1).count).toBe(2);
  });
  it('does not state an empty held/cleared queue as fact when sources cannot be read', async () => {
    const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [], sources: [{ kind: 'assigned_task', group: 'task', label: 'タスク', status: 'error' }] })) }) });
    for (const index of [2, 3]) {
      findAll(root, n => n.attributes?.role === 'tab')[index].dispatch('click');
      expect(text(root)).toContain('0件ではありません');
      expect(collectText(findAll(root, n => n.attributes?.role === 'tab')[index])).toContain('0+');
    }
  });
  it('returns focus to the clicked filter and the exact detail disclosure control', async () => {
    const document = new FakeDocument();
    document.createElement = tag => { const node = new FakeElement(tag); node.focus = () => { document.activeElement = node; }; return node; };
    const root = document.createElement('div');
    const view = createInboxUI({ root, document, layout: 'cards', port: fakePort(), now: () => NOW });
    await view.load();
    buttonIn(root, 'タスク').dispatch('click'); expect(document.activeElement.attributes['aria-label']).toMatch(/^タスク、/);
    const row = () => rowsOf(root).find(n => n.attributes['data-inbox-item'] === 'task-a');
    buttonIn(row(), '確認').dispatch('click');
    findAll(row(), n => n.className === 'bb-inbox-card-detail')[0].dispatch('keydown', { key: 'Escape' });
    expect(document.activeElement.textContent).toBe('確認');
  });
  it('returns focus to the title when the detail opened from the title closes with Escape', async () => {
    const document = new FakeDocument();
    document.createElement = tag => { const node = new FakeElement(tag); node.focus = () => { document.activeElement = node; }; return node; };
    const root = document.createElement('div');
    const view = createInboxUI({ root, document, layout: 'cards', port: fakePort(), now: () => NOW });
    await view.load();
    const row = () => rowsOf(root).find(n => n.attributes['data-inbox-item'] === 'task-a');
    const title = () => findAll(row(), n => `${n.className ?? ''} ${n.attributes?.class ?? ''}`.split(' ').includes('bb-inbox-card-title'))[0];
    title().dispatch('click');
    expect(findAll(row(), n => n.className === 'bb-inbox-card-detail')[0].attributes).not.toHaveProperty('hidden');
    findAll(row(), n => n.className === 'bb-inbox-card-detail')[0].dispatch('keydown', { key: 'Escape' });
    expect(document.activeElement).toBe(title());
  });
  it('scrolls only to card controls, not to the sticky tabs and filters', async () => {
    const document = new FakeDocument();
    const scrolled = [];
    document.createElement = tag => {
      const node = new FakeElement(tag);
      node.focus = () => { document.activeElement = node; };
      node.scrollIntoView = () => { scrolled.push(node); };
      return node;
    };
    const root = document.createElement('div');
    let view;
    view = createInboxUI({ root, document, layout: 'cards', port: fakePort(), now: () => NOW, onRouteChange: route => view.applyRoute(route) });
    await view.load();
    buttonIn(root, 'タスク').dispatch('click');
    expect(document.activeElement.attributes['aria-label']).toMatch(/^タスク、/);
    findAll(root, n => n.attributes?.role === 'tab')[2].dispatch('click');
    expect(document.activeElement).toBe(findAll(root, n => n.attributes?.role === 'tab')[2]);
    expect(scrolled).toEqual([]);
    findAll(root, n => n.attributes?.role === 'tab')[0].dispatch('click');
    const row = () => rowsOf(root).find(n => n.attributes['data-inbox-item'] === 'task-a');
    scrolled.length = 0;
    buttonIn(row(), '確認').dispatch('click');
    expect(scrolled).toEqual([document.activeElement]);
    findAll(row(), n => n.className === 'bb-inbox-card-detail')[0].dispatch('keydown', { key: 'Escape' });
    expect(scrolled.at(-1)).toBe(buttonIn(row(), '確認'));
  });
  it('keeps one scroll margin for card content and none inside the sticky toolbar', () => {
    const css = readFileSync(new URL('../../ui/inbox.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//gu, '');
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
      .filter(([, selector, declarations]) => /\.bb-inbox\.is-cards\b/u.test(selector) && /scroll-margin-top\s*:/u.test(declarations));
    expect(rules).toHaveLength(1);
    const selectors = rules[0][1].split(/,(?![^()]*\))/u).map(part => part.trim());
    expect(selectors).toHaveLength(1);
    expect(selectors[0]).toMatch(/:is\([^)]*\.bb-inbox-group[^)]*\.bb-inbox-card[^)]*\)/u);
    expect(selectors[0].endsWith(':not(.bb-inbox-card-toolbar *)')).toBe(true);
    expect(rules[0][2]).toContain('var(--bb-inbox-toolbar-height');
  });
});


describe('cards retain keyboard position and unknown counts', () => {
  it('keeps focus on toggled details, hold controls and selected tabs', async () => {
    const document = new FakeDocument();
    document.createElement = tag => { const node = new FakeElement(tag); node.focus = () => { document.activeElement = node; }; return node; };
    const root = document.createElement('div');
    let view;
    view = createInboxUI({ root, document, layout: 'cards', port: fakePort(), now: () => NOW, onRouteChange: route => view.applyRoute(route) });
    await view.load();
    const row = () => rowsOf(root).find(n => n.attributes['data-inbox-item'] === 'task-a');
    buttonIn(row(), '確認').dispatch('click'); buttonIn(row(), '確認').dispatch('click');
    expect(document.activeElement).toBe(buttonIn(row(), '確認'));
    buttonIn(row(), '保留').dispatch('click'); buttonIn(row(), '保留').dispatch('click');
    expect(document.activeElement).toBe(buttonIn(row(), '保留'));
    findAll(root, n => n.attributes?.role === 'tab')[2].dispatch('click');
    expect(document.activeElement).toBe(findAll(root, n => n.attributes?.role === 'tab')[2]);
  });
  it('preserves the legacy unknown count when every source is unavailable', async () => {
    const result = okResult({ items: [], sources: SOURCES.map(source => ({ ...source, status: 'unavailable' })) });
    const expected = countInboxWaiting(result, NOW);
    const { counts } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => result) }) });
    expect(counts.at(-1)).toEqual(expected);
    expect(counts.at(-1).unreadable).toEqual(SOURCES.map(source => source.label));
  });
});


it('cards preserve a wholly unreadable inbox count as unknown', async () => {
  const result = { status: 'unavailable', reason: 'forbidden' };
  const { root, counts } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => result) }) });
  for (const label of ['承認', '会議の振り分け', '記憶・取り込み', 'タスク']) {
    expect(collectText(buttonIn(root, label))).not.toMatch(/\(0\)/);
    expect(buttonIn(root, label).attributes['aria-label']).toBe(label);
  }
  expect(counts.at(-1)).toEqual(countInboxWaiting(result, NOW));
  expect(counts.at(-1).count).toBeNull();
});


describe('adopted card presentation', () => {
  it('keeps category and contextual facts together without changing the title or actions', async () => {
    const entry = item('request-card', { kind: 'agent_connection_requests', group: 'approve', facts: [{ label: '対象', value: 'sample-project' }] });
    const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [entry], sources: [{ kind: entry.kind, group: entry.group, status: 'ok' }] })) }) });
    const row = rowsOf(root)[0];
    expect(row.attributes['data-group']).toBe('approve');
    expect(findAll(row, n => n.className === 'bb-inbox-card-badge')[0].textContent).toBe('利用申請');
    const metadata = findAll(row, n => n.className === 'bb-inbox-card-metadata')[0];
    expect(text(metadata)).toContain('sample-project');
    expect(buttonIn(row, '確認')).toBeDefined();
  });
  it('qualifies a filter count when that kind cannot be read', async () => {
    const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [], sources: [{ kind: 'meeting_triage', group: 'answer', label: '会議', status: 'unavailable' }] })) }) });
    expect(collectText(buttonIn(root, '会議の振り分け'))).toContain('(0+)');
    expect(buttonIn(root, '会議の振り分け').attributes['aria-label']).toBe('会議の振り分け、0件以上、一部取得できません');
    expect(collectText(buttonIn(root, 'タスク'))).not.toContain('+');
  });
});

it('cards do not promise publication without an available publication action', async () => {
  const { root } = await mount({ layout: 'cards' });
  const row = rowsOf(root).find(node => node.attributes['data-inbox-item'] === 'triage');
  expect(text(row)).toContain('会議の振り分け');
  expect(text(row)).not.toContain('会議の一括公開');
});

it('cards retain the kind in the urgent badge as well as the deadline warning', async () => {
  const entry = item('urgent-request', { kind: 'agent_connection_requests', group: 'approve', dueAt: new Date(NOW.getTime() - 1000).toISOString() });
  const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [entry], sources: [{ kind: entry.kind, group: entry.group, status: 'ok' }] })) }) });
  const badge = findAll(rowsOf(root)[0], node => node.className === 'bb-inbox-card-badge is-urgent')[0];
  expect(collectText(badge)).toBe('利用申請・期限切れ');
});

it('cards name bulk publication when a meeting triage item offers publish-suggested', async () => {
  const entry = item('publish', { kind: 'meeting_triage', group: 'triage', actions: [{ id: 'publish-suggested', label: '公開', tone: 'primary' }] });
  const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [entry], sources: [{ kind: entry.kind, group: entry.group, status: 'ok' }] })), runAction: vi.fn(async () => ({ status: 'ok' })) }) });
  const badge = findAll(rowsOf(root)[0], node => node.className === 'bb-inbox-card-badge')[0];
  expect(collectText(badge)).toBe('会議の一括公開');
});

it('cards mark a deadline within a day as urgent with the kind kept in the badge', async () => {
  const entry = item('soon-request', { kind: 'agent_connection_requests', group: 'approve', dueAt: new Date(NOW.getTime() + 5 * 3_600_000).toISOString() });
  const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [entry], sources: [{ kind: entry.kind, group: entry.group, status: 'ok' }] })) }) });
  const badge = findAll(rowsOf(root)[0], node => node.className === 'bb-inbox-card-badge is-urgent')[0];
  expect(collectText(badge)).toBe('利用申請・期限迫る');
});

it('uses the same meeting label for the filter and the default card badge', async () => {
  const { root } = await mount({ layout: 'cards' });
  expect(buttonIn(root, '会議の振り分け')).toBeDefined();
  const row = rowsOf(root).find(node => node.attributes['data-inbox-item'] === 'triage');
  const badge = findAll(row, node => node.className === 'bb-inbox-card-badge')[0];
  expect(collectText(badge)).toBe('会議の振り分け');
});

it('keeps the combined urgent badge visual but announces each deadline only once', async () => {
  const cases = [
    { dueAt: new Date(NOW.getTime() - 1000).toISOString(), badgeText: '利用申請・期限切れ', dueText: '期限切れ' },
    { dueAt: new Date(NOW.getTime() + 5 * 3_600_000).toISOString(), badgeText: '利用申請・期限迫る', dueText: '期限まであと5時間' },
  ];
  for (const { dueAt, badgeText, dueText } of cases) {
    const entry = item('urgent-card', { kind: 'agent_connection_requests', group: 'approve', dueAt });
    const { root } = await mount({ layout: 'cards', port: fakePort({ readInbox: vi.fn(async () => okResult({ items: [entry], sources: [{ kind: entry.kind, group: entry.group, status: 'ok' }] })) }) });
    const row = rowsOf(root)[0];
    const badge = findAll(row, node => node.className === 'bb-inbox-card-badge is-urgent')[0];
    expect(collectText(badge)).toBe(badgeText);
    const hiddenSuffix = findAll(badge, node => node.attributes?.['aria-hidden'] === 'true')[0];
    expect(collectText(hiddenSuffix)).toBe(`・${badgeText.split('・')[1]}`);
    const due = findAll(row, node => String(node.className).startsWith('bb-inbox-due'))[0];
    expect(collectText(due)).toBe(dueText);
    expect(findVisible(row, node => node === due)).toHaveLength(1);
    const spoken = accessibleText(row);
    expect(spoken.match(new RegExp(dueText, 'gu'))).toHaveLength(1);
    if (badgeText.endsWith('期限迫る')) expect(spoken).not.toContain('期限迫る');
  }
});

it('keeps card action and filter buttons growable with min-height', () => {
  const css = readFileSync(new URL('../../ui/inbox.css', import.meta.url), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//gu, '');
  const declarationsFor = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/gu)]
    .filter(([, found]) => found.trim() === selector)
    .map(([, , declarations]) => declarations);
  for (const [selector, token] of [
    ['.bb-inbox-card .bb-ws-button', '--bb-control-compact-height'],
    ['.bb-inbox-card-filters .bb-ws-button', '--bb-control-small-height'],
  ]) {
    const rules = declarationsFor(selector);
    expect(rules, selector).toHaveLength(1);
    expect(rules[0]).toMatch(new RegExp(`min-height\\s*:\\s*var\\(${token}\\)`, 'u'));
    expect(rules[0]).not.toMatch(/(?:^|;)\s*height\s*:/u);
  }
});

describe('waitingTabLabel option', () => {
  const tabsOf = (root) => findAll(root, (n) => n.attributes?.role === 'tab').map((n) => n.textContent);
  const announcerOf = (root) => findAll(root, (node) => String(node.className).includes('bb-inbox-announcer'))[0];

  it.each([undefined, '', '   ', 42])('keeps 対応待ち when waitingTabLabel is %j', async (waitingTabLabel) => {
    const tabs = tabsOf((await mount({ waitingTabLabel })).root);
    expect(tabs[0]).toBe('対応待ち');
    const cards = tabsOf((await mount({ waitingTabLabel, layout: 'cards' })).root);
    expect(cards).toEqual(['対応待ち', 'お知らせ', '保留', '対応済']);
  });

  it.each(['tabs', 'cards'])('uses a custom label for tabs and announcements in %s layout', async (layout) => {
    const { root } = await mount({ waitingTabLabel: '要判断', layout });
    expect(tabsOf(root)[0]).toBe('要判断');
    expect(tabsOf(root)).not.toContain('対応待ち');
    if (layout === 'cards') return;
    buttonIn(rowsOf(root).find((node) => node.attributes['data-inbox-item'] === 'task-a'), '片付けた').dispatch('click');
    await waitFor(() => /^要判断 \d+件$/u.test(announcerOf(root).textContent));
    expect(text(root)).not.toContain('対応待ち');
  });
});
