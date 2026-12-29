import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { countInboxQueue, createInboxQueueUI, createLocalInboxDrafts, INBOX_DRAFTS_KEY, sortInboxQueue } from '../../ui/inbox-queue.js';
import { collectText, FakeElement, findAll } from './graph-ui-harness.mjs';

const NOW = new Date('2026-10-18T03:00:00.000Z');
const daysAgo = (days) => new Date(NOW.getTime() - days * 86_400_000).toISOString();

class Element extends FakeElement {
  constructor(tag, doc) {
    super(tag);
    this.doc = doc;
    const names = () => new Set(this.className.split(/\s+/u).filter(Boolean));
    this.classList = {
      add: (name) => { this.className = [...names().add(name)].join(' '); },
      remove: (name) => { const next = names(); next.delete(name); this.className = [...next].join(' '); },
      contains: (name) => names().has(name),
    };
  }
  setAttribute(name, value) { super.setAttribute(name, value); if (name === 'disabled') this.disabled = true; if (name === 'value') this.value = String(value); }
  removeEventListener(name) { this.listeners.delete(name); }
  contains(node) { for (let at = node; at; at = at.parentNode) if (at === this) return true; return false; }
  get ownerDocument() { return this.doc; }
  get isConnected() { return this.doc.body.contains(this); }
  replaceChildren(...children) { for (const child of this.children) child.parentNode = null; super.replaceChildren(...children); }
  remove() { const parent = this.parentNode; if (parent) parent.children = parent.children.filter((child) => child !== this); this.parentNode = null; }
  focus() { this.doc.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; }
}

function fakeWindow() {
  const listeners = new Map();
  return {
    navigator: { onLine: true },
    matchMedia: () => ({ matches: true }),
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name, listener) => { if (listeners.get(name) === listener) listeners.delete(name); },
    fire(name) { const event = { preventDefault: vi.fn() }; listeners.get(name)?.(event); return event; },
    has: (name) => listeners.has(name),
  };
}

function fakeTimers() {
  let next = 0;
  const waiting = new Map();
  return {
    set: (fn, ms) => { waiting.set(++next, { fn, ms }); return next; },
    clear: (id) => waiting.delete(id),
    async run(ms) { for (const [id, entry] of [...waiting]) if (entry.ms === ms) { waiting.delete(id); entry.fn(); } await settle(); },
    count: (ms) => [...waiting.values()].filter((entry) => entry.ms === ms).length,
  };
}
const settle = async () => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };

function fakeStorage() {
  const values = new Map();
  return { values, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
}

const SOURCES = [
  { kind: 'agent_questions', label: 'AIからの質問', group: 'answer', status: 'ok' },
  { kind: 'agent_connection_requests', label: '承認待ちの申請', group: 'approve', status: 'ok' },
  { kind: 'meeting_triage', label: '振り分け待ちの会議', group: 'triage', status: 'ok' },
  { kind: 'assigned_task', label: '新しく割り当てられたタスク', group: 'task', status: 'ok' },
];
const question = { id: 'q1', kind: 'agent_questions', group: 'answer', title: '税込と税抜のどちらで出すか', from: 'サンプルBot', blocking: true, waitingSince: daysAgo(3), receivedAt: daysAgo(3), revision: 'q1',
  facts: [{ label: '求めること', value: 'どちらかを決めてほしい' }],
  actions: [{ id: 'answer', label: '答えを送る', tone: 'primary', doneLabel: '答えを送った', fields: [{ id: 'content', type: 'text', label: '答え' }] }] };
const request = { id: 'a1', kind: 'agent_connection_requests', group: 'approve', title: 'sample-agentの登録申請を通すか', from: 'sample-agent', waitingSince: daysAgo(5), dueAt: daysAgo(-3), href: '#members', revision: 'a1',
  actions: [{ id: 'open', label: '申請の画面で通す', link: true, tone: 'primary' }, { id: 'deny', label: '却下', confirmLabel: '却下する', pendingLabel: '却下する', tone: 'danger', confirm: '却下すると接続できません。', doneLabel: '却下した' }] };
const bulk = { id: 'm0', kind: 'meeting_triage', group: 'triage', title: '会議2件を公開するか', receivedAt: daysAgo(2), units: 0, material: true, revision: 'm0', actions: [{ id: 'publish', label: '公開', tone: 'primary' }] };
const oldMeeting = { ...bulk, id: 'm1', title: '古い会議をどこに残すか', receivedAt: daysAgo(9), units: 1, revision: 'm1' };
const task = { id: 't1', kind: 'assigned_task', group: 'task', title: '前提を確かめる', receivedAt: daysAgo(1), href: '#task', clearOnOpen: true, revision: 't1', actions: [{ id: 'open', label: 'タスクを開く', link: true, tone: 'primary' }] };
const ITEMS = [task, bulk, request, oldMeeting, question];
const ok = (overrides = {}) => ({ status: 'ok', sources: SOURCES, items: ITEMS, dispositions: [], uncollected: [], ...overrides });

async function mount({ result = ok(), runAction = vi.fn(async () => ({ status: 'ok' })), readMaterial, drafts, port = {}, ...options } = {}) {
  const window = fakeWindow();
  const document = { defaultView: window, activeElement: null, createElement(tag) { return new Element(tag, this); } };
  document.body = new Element('body', document);
  const root = document.createElement('div');
  document.body.append(root);
  const timers = fakeTimers();
  const box = { result };
  const seen = { counts: [], navigations: [], unsent: [] };
  const fullPort = {
    readInbox: vi.fn(async () => box.result), setDisposition: vi.fn(async () => ({ status: 'ok' })), runAction,
    ...(readMaterial ? { readMaterial } : {}), ...port,
  };
  const view = createInboxQueueUI({
    root, document, port: fullPort, timers, drafts, now: () => NOW,
    onCount: (count) => seen.counts.push(count), onNavigate: (href) => seen.navigations.push(href), onUnsent: (left) => seen.unsent.push(...left), ...options,
  });
  await view.load();
  const find = (key) => findAll(document.body, (node) => node.attributes?.['data-key'] === key)[0];
  const sheet = () => findAll(document.body, (node) => node.tagName === 'DIALOG' && node.open)[0];
  const button = (label) => (sheet() ? findAll(sheet(), (node) => node.tagName === 'BUTTON' && node.textContent === label)[0] : null)
    ?? findAll(document.body, (node) => node.tagName === 'BUTTON' && node.textContent === label)[0];
  return {
    view, root, document, window, timers, box, seen, port: fullPort, runAction, find, button,
    text: () => collectText(root),
    sheet,
    cards: () => findAll(root, (node) => node.attributes?.['data-inbox-item']).map((node) => node.attributes['data-inbox-item']),
    press: async (label) => { const target = button(label); if (!target) throw new Error(`no button ${label}`); if (!target.disabled) target.dispatch('click'); await settle(); },
    open: async (id) => { find(`row-${id}`).dispatch('click'); await settle(); },
    write: (value) => { const area = find('field-content'); area.value = value; area.dispatch('input'); },
  };
}
async function answered(options) {
  const page = await mount(options);
  await page.open('q1');
  page.write('税込で');
  await page.press('答えを送る');
  return page;
}

describe('数え方', () => {
  it('件数は並ぶカードの数と同じで、新着タスクはお知らせに分ける', async () => {
    const page = await mount();
    expect(page.cards()).toHaveLength(4);
    expect(page.seen.counts.at(-1)).toEqual({ count: 4, unreadable: [] });
    expect(countInboxQueue(ok(), NOW)).toEqual({ count: 4, unreadable: [] });
    expect(page.find('tab-waiting').children[0].textContent).toBe('4');
    page.find('tab-notices').dispatch('click');
    expect(page.cards()).toEqual(['t1']);
  });

  it('ほかの形で「対応済」に隠した未決の行を、対応待ちに戻す', async () => {
    const page = await mount({ result: ok({ dispositions: [{ itemId: 'a1', revision: 'a1', state: 'cleared', at: daysAgo(1) }] }) });
    expect(page.cards()).toContain('a1');
    expect(page.text()).not.toContain('対応済');
  });

  it('読めない種類は0件に見せず、名前と理由を出す', async () => {
    const sources = SOURCES.map((source) => (source.group === 'task' ? source : { ...source, status: 'unavailable', reason: 'upstream_unavailable' }));
    const page = await mount({ result: ok({ sources }) });
    expect(page.text()).toContain('AIからの質問を読めませんでした');
    expect(page.text()).toContain('0件ではありません');
    expect(page.text()).not.toContain('対応待ちはありません');
    expect(page.find('tab-waiting').children).toHaveLength(0);
    page.box.result = { status: 'unavailable', reason: 'request_failed' };
    await page.view.load();
    expect(page.seen.counts.at(-1).count).toBeNull();
    expect(page.text()).toContain('受信箱を読めませんでした');
  });
});

describe('並べ方', () => {
  it('止まっているAI、期限、期限なしの順に分け、優先度が高い物を先、次に待ちが長い順に出す', async () => {
    expect(sortInboxQueue(ITEMS.slice(1)).map((section) => [section.label, section.items.map((entry) => entry.id)])).toEqual([
      ['AIが止まっている', ['q1']], ['期限がある', ['a1']], ['期限なし', ['m1', 'm0']],
    ]);
    const page = await mount();
    expect(page.cards()).toEqual(['q1', 'a1', 'm1', 'm0']);
    expect(page.text()).toContain('期限なし');
    expect(page.text()).not.toContain('急がない');
    expect(page.text()).toContain('3日止まっている');
    expect(page.text()).toContain('待ち5日');
  });

  it('優先度「高」の仕事が「期限なし」の先頭に来て「優先度 高」を表示し、優先度なしデータとも後方互換で並ぶ', async () => {
    const highNew = { ...bulk, id: 'm-high-new', title: '優先度高の新しい仕事', priority: 'high', receivedAt: daysAgo(1), revision: 'm-high-new' };
    const highOld = { ...bulk, id: 'm-high-old', title: '優先度高の古い仕事', priority: 'HIGH', receivedAt: daysAgo(4), revision: 'm-high-old' };
    const urgentItem = { ...bulk, id: 'm-urgent', title: '緊急の仕事', priority: 'urgent', receivedAt: daysAgo(0), revision: 'm-urgent' };
    const mediumItem = { ...bulk, id: 'm-med', title: '優先度中の仕事', priority: 'medium', receivedAt: daysAgo(5), revision: 'm-med' };
    const lowOld = { ...bulk, id: 'm-low', title: '優先度低の古い仕事', priority: 'low', receivedAt: daysAgo(20), revision: 'm-low' };
    const unknownPriority = { ...bulk, id: 'm-unknown', title: '不明優先度の仕事', priority: 'unknown', receivedAt: daysAgo(3), revision: 'm-unknown' };
    const sorted = sortInboxQueue([m0Or(bulk), oldMeeting, lowOld, mediumItem, unknownPriority, highNew, highOld, urgentItem]);
    expect(sorted).toHaveLength(1);
    expect(sorted[0].label).toBe('期限なし');
    expect(sorted[0].items.map((entry) => entry.id)).toEqual([
      'm-urgent', 'm-high-old', 'm-high-new', 'm1', 'm-med', 'm-unknown', 'm0', 'm-low',
    ]);

    const page = await mount({ result: ok({ items: [bulk, oldMeeting, highNew, lowOld] }) });
    expect(page.cards()).toEqual(['m-high-new', 'm1', 'm0', 'm-low']);
    const highRow = page.find('row-m-high-new');
    const normalRow = page.find('row-m1');
    const lowRow = page.find('row-m-low');
    const metaOf = (row) => collectText(findAll(row, (node) => node.className === 'bb-inbox-queue-meta')[0]);
    expect(metaOf(highRow)).toContain('優先度 高');
    expect(findAll(highRow, (node) => node.className === 'is-urgent' && node.textContent === '優先度 高')).toHaveLength(1);
    expect(metaOf(normalRow)).not.toContain('優先度');
    expect(metaOf(lowRow)).not.toContain('優先度');
  });

  it('AIが止まっている・期限があるの各見出し内でも優先度が高い物を先に出し、同優先度なら既存の順を保つ', () => {
    const blockingHigh = { ...question, id: 'q-high', priority: 'high', waitingSince: daysAgo(1) };
    const blockingNone = { ...question, id: 'q-old', waitingSince: daysAgo(5) };
    const dueSoon = { ...request, id: 'a-soon', dueAt: daysAgo(-1), waitingSince: daysAgo(1) };
    const dueLaterHigh = { ...request, id: 'a-high', priority: 'high', dueAt: daysAgo(-5), waitingSince: daysAgo(1) };
    const dueFar = { ...request, id: 'a-far', dueAt: daysAgo(-7), waitingSince: daysAgo(9) };
    const sorted = sortInboxQueue([blockingNone, blockingHigh, dueFar, dueSoon, dueLaterHigh]);
    expect(sorted.map((section) => [section.id, section.items.map((entry) => entry.id)])).toEqual([
      ['blocking', ['q-high', 'q-old']],
      ['due', ['a-high', 'a-soon', 'a-far']],
    ]);
  });
});

function m0Or(entry) { return entry; }

describe('材料', () => {
  it('行を押すと一覧に重ねて開き、閉じると同じ行へフォーカスを戻す', async () => {
    const page = await mount();
    await page.open('q1');
    expect(collectText(page.sheet())).toContain('どちらかを決めてほしい');
    expect(page.cards()).toHaveLength(4);
    page.sheet().dispatch('cancel');
    expect(page.sheet()).toBeUndefined();
    expect(page.document.activeElement).toBe(page.find('row-q1'));
  });

  it('材料を読むまで決めるボタンを出さず、読めなければ理由と読み直しを出す', async () => {
    let answer;
    const readMaterial = vi.fn(() => new Promise((resolve) => { answer = resolve; }));
    const page = await mount({ readMaterial });
    await page.open('m0');
    expect(page.button('公開')).toBeUndefined();
    answer({ status: 'unavailable', reason: 'upstream_unavailable' });
    await settle();
    expect(collectText(page.sheet())).toContain('内容を読めませんでした');
    expect(page.button('公開')).toBeUndefined();
    await page.press('もう一度読む');
    const material = { status: 'ok', facts: [{ label: '定例', value: 'sample-product' }], note: '消せません', actions: [{ id: 'publish', label: '2件を公開' }] };
    answer(material);
    await settle();
    expect(collectText(page.sheet())).toContain('sample-product');
    await page.press('2件を公開');
    await page.timers.run(8000);
    expect(page.runAction).toHaveBeenCalledWith('m0', 'publish', { values: {}, material });
  });

  it('開いている間に中身が変わったら閉じて知らせ、古い中身では決めさせない', async () => {
    const page = await mount();
    await page.open('a1');
    page.box.result = ok({ items: ITEMS.map((entry) => (entry.id === 'a1' ? { ...entry, revision: 'a1-2' } : entry)) });
    await page.view.load();
    expect(page.sheet()).toBeUndefined();
    expect(page.text()).toContain('内容が変わったので閉じました');
  });
});

describe('決める場所', () => {
  it('質問には中で答え、書くまで送れない', async () => {
    const page = await mount();
    await page.open('q1');
    expect(page.button('答えを送る').disabled).toBe(true);
    page.write('税込で');
    expect(page.button('答えを送る').disabled).toBe(false);
    await page.press('答えを送る');
    expect(page.seen.navigations).toEqual([]);
    await page.timers.run(8000);
    expect(page.runAction).toHaveBeenCalledExactlyOnceWith('q1', 'answer', { values: { content: '税込で' }, material: null });
  });

  it('断る前に確かめ、「やめる」では何も送らない', async () => {
    const page = await mount();
    await page.open('a1');
    await page.press('却下');
    expect(collectText(page.sheet())).toContain('却下すると接続できません');
    await page.press('やめる');
    expect(page.timers.count(8000)).toBe(0);
    await page.press('却下');
    await page.press('却下する');
    await page.timers.run(8000);
    expect(page.runAction).toHaveBeenCalledExactlyOnceWith('a1', 'deny', { values: {}, material: null });
  });

  it('重い申請は元の画面へ移るだけで、決めたことにも片付けたことにもしない', async () => {
    const page = await mount();
    await page.open('a1');
    await page.press('申請の画面で通す →');
    expect(page.seen.navigations).toEqual(['#members']);
    expect(page.runAction).not.toHaveBeenCalled();
    expect(page.port.setDisposition).not.toHaveBeenCalled();
    expect(page.cards()).toContain('a1');
  });

  it('新着タスクは開いたら見たことにする', async () => {
    const page = await mount({ route: { tab: 'notices' } });
    await page.open('t1');
    await page.press('タスクを開く →');
    expect(page.port.setDisposition).toHaveBeenCalledWith('t1', { revision: 't1', state: 'cleared' });
    expect(page.seen.navigations).toEqual(['#task']);
  });

  it('行が無くなる時刻（expiresAt）以後までは、あとでに選べない', async () => {
    const choices = async (expiresAt) => {
      const page = await mount({ result: ok({ items: [{ ...request, expiresAt }] }) });
      await page.open('a1');
      await page.press('あとで');
      const menu = findAll(page.sheet(), (node) => node.attributes?.['aria-label'] === 'いつまであとでにするか')[0];
      return { labels: findAll(menu, (node) => node.tagName === 'BUTTON').map((node) => node.textContent), text: collectText(menu) };
    };
    const all = (await choices(undefined)).labels;
    expect(all.length).toBeGreaterThan(1);
    const { inboxLaterChoices } = await import('../../ui/inbox.js');
    const last = inboxLaterChoices(NOW).at(-1).until;
    // NOW is a Sunday, so 明日の朝 and 来週の月曜の朝 are the same time.
    expect((await choices(last.toISOString())).labels).toEqual(['今日の夕方']);
    expect((await choices(new Date(last.getTime() + 1).toISOString())).labels).toEqual(all);
    const none = await choices(new Date(NOW.getTime() + 60_000).toISOString());
    expect(none.labels).toEqual([]);
    expect(none.text).toContain('期限が近いので、あとでにできません');
    expect(none.text).not.toContain('保留');
  });

  it('あとでは時刻まで「あとで」タブへ移し、再開で戻す。画面に「保留」「急がない」が残らない', async () => {
    const page = await mount();
    expect(page.find('tab-later').textContent).toBe('あとで');
    expect(page.text()).not.toContain('保留');
    expect(page.text()).not.toContain('急がない');
    page.find('tab-later').dispatch('click');
    expect(page.text()).toContain('あとでにしたものはありません');
    expect(page.text()).not.toContain('保留');
    page.find('tab-waiting').dispatch('click');
    await page.open('a1');
    await page.press('あとで');
    expect(collectText(page.sheet())).not.toContain('保留');
    await page.press('明日の朝');
    expect(page.cards()).not.toContain('a1');
    expect(page.seen.counts.at(-1).count).toBe(3);
    expect(page.text()).toContain('あとでに移しました');
    expect(page.text()).not.toContain('保留');
    page.find('tab-later').dispatch('click');
    expect(page.cards()).toEqual(['a1']);
    expect(page.text()).toContain('まであとで');
    expect(page.text()).not.toContain('保留');
    page.port.setDisposition.mockResolvedValueOnce({ status: 'unavailable', reason: 'store_unavailable' });
    await page.press('再開');
    expect(page.cards()).toEqual(['a1']);
    expect(page.text()).toContain('再開できませんでした');
    await page.press('再開');
    expect(page.cards()).toEqual([]);
    expect(page.text()).toContain('あとでから戻しました');
    expect(page.text()).not.toContain('保留');
  });
});

describe('送る前なら戻せる', () => {
  it('待つ間は送らず、元に戻すと書いた内容ごと戻る', async () => {
    const page = await answered();
    expect(page.cards()).not.toContain('q1');
    expect(page.seen.counts.at(-1).count).toBe(3);
    expect(page.text()).toContain('答えを送る（まもなく送信）');
    expect(page.text()).not.toContain('答えを送った');
    expect(page.document.activeElement).toBe(page.find('undo-q1'));
    await page.press('元に戻す');
    await page.timers.run(8000);
    expect(page.runAction).not.toHaveBeenCalled();
    expect(page.document.activeElement).toBe(page.find('row-q1'));
    await page.open('q1');
    expect(page.find('field-content').value).toBe('税込で');
  });

  it('送ったと出すのは応答の後だけ', async () => {
    let answer;
    const page = await answered({ runAction: vi.fn(() => new Promise((resolve) => { answer = resolve; })) });
    await page.timers.run(8000);
    expect(page.text()).toContain('「答えを送る」を送っています');
    expect(page.button('元に戻す')).toBeUndefined();
    expect(page.text()).not.toContain('✓');
    page.box.result = ok({ items: ITEMS.filter((entry) => entry.id !== 'q1') });
    answer({ status: 'ok' });
    await settle();
    expect(page.text()).toContain('✓ 答えを送った');
  });

  it.each([
    [{ status: 'unavailable', reason: 'forbidden' }, '「答えを送る」は送れませんでした'],
    [{ status: 'conflict', message: 'ほかで先に答えています。' }, 'ほかで先に答えています'],
    [{ status: 'unknown', reason: 'request_failed' }, '送れたか確かめられませんでした'],
    [new Error('request_failed'), '送れたか確かめられませんでした'],
    [undefined, '送れたか確かめられませんでした'],
  ])('失敗 %o は隠さず、行と書いた内容を残す', async (result, words) => {
    const page = await answered({ runAction: vi.fn(async () => { if (result instanceof Error) throw result; return result; }) });
    await page.timers.run(8000);
    expect(page.text()).toContain(words);
    expect(page.text()).not.toContain('✓');
    expect(page.cards()).toContain('q1');
    await page.press('開く');
    expect(page.find('field-content').value).toBe('税込で');
  });

  it('ほかで決まって行が無くなった競合でも、書いた内容を画面に出す', async () => {
    const page = await answered({ runAction: vi.fn(async () => ({ status: 'conflict', message: 'ほかで先に答えています。' })) });
    page.box.result = ok({ items: ITEMS.filter((entry) => entry.id !== 'q1') });
    await page.timers.run(8000);
    expect(page.text()).toContain('対応待ちから外れています');
    expect(page.text()).toContain('書いた内容: 税込で');
  });

  it('つながっていなければ送らず、そのことを出す', async () => {
    const page = await answered();
    page.window.navigator.onLine = false;
    await page.timers.run(8000);
    expect(page.runAction).not.toHaveBeenCalled();
    expect(page.text()).toContain('インターネットにつながっていません');
    expect(page.cards()).toContain('q1');
  });

  it('待つ間に行の中身が変わったら送らない', async () => {
    const page = await answered();
    page.box.result = ok({ items: ITEMS.map((entry) => (entry.id === 'q1' ? { ...entry, revision: 'q1-2' } : entry)) });
    await page.view.load();
    await page.timers.run(8000);
    expect(page.runAction).not.toHaveBeenCalled();
    expect(page.text()).toContain('内容が変わりました');
  });

  it('画面を移ると送らず、その場でホストに伝え、次に開いたときも残す', async () => {
    const storage = fakeStorage();
    const drafts = () => createLocalInboxDrafts(storage, { personId: 'person-a', now: () => NOW });
    const page = await answered({ drafts: drafts() });
    expect(page.seen.counts.at(-1).count).toBe(3);
    page.view.destroy();
    expect(page.seen.counts.at(-1).count).toBe(4);
    await page.timers.run(8000);
    expect(page.runAction).not.toHaveBeenCalled();
    expect(page.seen.unsent).toEqual([{ itemId: 'q1', title: question.title, label: '答えを送る', state: 'not_sent' }]);
    const next = await mount({ drafts: drafts() });
    expect(next.text()).toContain('送る前に画面を離れたので送っていません');
    expect(next.cards()).toContain('q1');
    await next.press('開く');
    expect(next.find('field-content').value).toBe('税込で');
    const third = await mount({ drafts: drafts() });
    expect(third.text()).not.toContain('送っていません');
  });

  it('待つ間に閉じようとするとブラウザが確かめ、閉じても送らない', async () => {
    const page = await answered();
    expect(page.window.fire('beforeunload').preventDefault).toHaveBeenCalled();
    page.window.fire('pagehide');
    await page.timers.run(8000);
    expect(page.runAction).not.toHaveBeenCalled();
    expect(page.text()).toContain('送る前に画面を離れたので送っていません');
    expect(page.window.has('beforeunload')).toBe(false);
  });

  it('送っている途中で画面が消えたら、次に開いたときに結果が不明だと出す', async () => {
    const storage = fakeStorage();
    const drafts = () => createLocalInboxDrafts(storage, { now: () => NOW });
    const page = await answered({ drafts: drafts(), runAction: vi.fn(() => new Promise(() => {})) });
    await page.timers.run(8000);
    page.view.destroy();
    const next = await mount({ drafts: drafts() });
    expect(next.text()).toContain('結果を確かめられていません');
    expect(next.text()).toContain('まだ対応待ちにあります');
  });

  it('離れた後に分かった失敗は、次に開いたときに理由ごと出す。わからないものは、わからないまま出す', async () => {
    for (const [result, words] of [
      [{ status: 'unavailable', message: 'この件を決める権限がありません。' }, '「答えを送る」は送れませんでした。この件を決める権限がありません。'],
      [{ status: 'conflict', message: 'すでに答えが保存されています。' }, '「答えを送る」は送れませんでした。すでに答えが保存されています。'],
      [{ status: 'unknown', reason: 'request_failed' }, '結果を確かめられていません'],
    ]) {
      const storage = fakeStorage();
      const drafts = () => createLocalInboxDrafts(storage, { now: () => NOW });
      const answer = Promise.withResolvers();
      const page = await answered({ drafts: drafts(), runAction: vi.fn(() => answer.promise) });
      await page.timers.run(8000);
      page.view.destroy();
      answer.resolve(result);
      await settle();
      const next = await mount({ drafts: drafts() });
      expect(next.text()).toContain(words);
      if (result.status !== 'unknown') expect(next.text()).not.toContain('確かめられていません');
      await next.press('開く');
      expect(next.find('field-content').value).toBe('税込で');
      expect((await mount({ drafts: drafts() })).text()).not.toContain('「答えを送る」');
    }
  });

  it('離れた後に押し直した記録を、前の押下の失敗で上書きしない', async () => {
    let time = NOW.getTime();
    const storage = fakeStorage();
    const drafts = createLocalInboxDrafts(storage, { now: () => new Date(time) });
    const answer = Promise.withResolvers();
    const page = await answered({ drafts, now: () => new Date(time), runAction: vi.fn(() => answer.promise) });
    await page.timers.run(8000);
    page.view.destroy();
    time += 1000;
    await answered({ drafts, now: () => new Date(time) });
    answer.resolve({ status: 'unavailable', message: '断られました。' });
    await settle();
    expect(drafts.get('q1').unsent.state).toBe('waiting');
  });

  it('別のタブで待っている押下を、送っていないと誤って出さない', async () => {
    const storage = fakeStorage();
    const drafts = () => createLocalInboxDrafts(storage, { now: () => NOW });
    await answered({ drafts: drafts() });
    const other = await mount({ drafts: drafts() });
    expect(other.text()).not.toContain('送っていません');
  });

  it('続けて決めたものを1件ずつ戻せる', async () => {
    const page = await answered();
    await page.open('a1');
    await page.press('却下');
    await page.press('却下する');
    page.find('undo-q1').dispatch('click');
    await page.timers.run(8000);
    expect(page.runAction).toHaveBeenCalledExactlyOnceWith('a1', 'deny', { values: {}, material: null });
  });
});

describe('書きかけの置き場', () => {
  it('人ごとに分け、空になれば消し、30日で捨てる', () => {
    const storage = fakeStorage();
    const mine = createLocalInboxDrafts(storage, { personId: 'person-a', now: () => NOW });
    mine.set('q1', { values: { content: '税込で' } });
    expect(createLocalInboxDrafts(storage, { personId: 'person-b', now: () => NOW }).get('q1')).toBeNull();
    expect(createLocalInboxDrafts(storage, { personId: 'person-a', now: () => new Date(NOW.getTime() + 31 * 86_400_000) }).get('q1')).toBeNull();
    mine.set('q1', { values: { content: '' } });
    expect(storage.values.get(`${INBOX_DRAFTS_KEY}:person-a`)).toBe('[]');
  });

  it('保存できないブラウザでも、画面を開いている間は書いた内容を保つ', () => {
    const drafts = createLocalInboxDrafts({ getItem: () => null, setItem() { throw new Error('quota'); } }, { now: () => NOW });
    drafts.set('q1', { values: { content: '税込で' } });
    expect(drafts.get('q1').values.content).toBe('税込で');
  });
});

describe('waitingLabel', () => {
  const emptyResult = () => ok({ items: [] });

  it.each([[undefined], [''], ['   '], [42]])('未指定・空・非文字列(%j)のときは対応待ちのまま', async (waitingLabel) => {
    const page = await mount({ waitingLabel, result: emptyResult() });
    expect(page.text()).toContain('対応待ちはありません');
    expect(page.text()).toContain('対応待ち');
    expect(page.text()).not.toContain('要判断');
  });

  it('要判断を指定すると、タブ・空の文言・読み上げ・外れた文言がすべて要判断になる', async () => {
    const empty = await mount({ waitingLabel: '要判断', result: emptyResult() });
    expect(empty.text()).toContain('要判断はありません');
    expect(empty.text()).not.toContain('対応待ち');

    const page = await mount({ waitingLabel: '要判断' });
    expect(page.text()).toContain('要判断');
    expect(page.text()).not.toContain('対応待ち');
    expect(page.cards()).toContain('q1');

    const sent = await answered({ waitingLabel: '要判断' });
    sent.box.result = ok({ items: ITEMS.filter((entry) => entry.id !== 'q1') });
    await sent.timers.run(8000);
    await settle();
    expect(sent.text()).toMatch(/要判断 \d+件/u);
    expect(sent.text()).not.toContain('対応待ち');

    const conflict = await answered({ waitingLabel: '要判断', runAction: vi.fn(async () => ({ status: 'conflict', message: 'ほかで先に答えています。' })) });
    conflict.box.result = ok({ items: ITEMS.filter((entry) => entry.id !== 'q1') });
    await conflict.timers.run(8000);
    expect(conflict.text()).toContain('要判断から外れています');
    expect(conflict.text()).not.toContain('対応待ち');
  });
});

describe('まだ集めていない種類の注意書き', () => {
  const kinds = ['AIの成果の受け取り', 'その他の承認（ゲスト・自動化）'];
  const noteOf = (page) => page.find('uncollected-note');
  const helpOf = (page) => page.find('uncollected-help');
  const detailOf = (page) => page.find('uncollected-detail');

  it('件数のあるタブ帯のすぐ横に「一部だけ」と「?」だけを出し、内訳は閉じた中に置く', async () => {
    const page = await mount({ result: ok({ uncollected: kinds }) });
    const toolbar = findAll(page.root, (node) => node.className === 'bb-inbox-queue-toolbar')[0];
    expect(toolbar.contains(noteOf(page))).toBe(true);
    expect(collectText(noteOf(page))).toContain('一部だけ');
    expect(page.text()).not.toContain('ここに出ない種類があります');
    expect(helpOf(page).textContent).toBe('?');
    expect(helpOf(page).getAttribute('aria-expanded')).toBe('false');
    expect(helpOf(page).getAttribute('aria-label')).toBeTruthy();
    expect(detailOf(page).getAttribute('hidden')).not.toBeNull();
  });

  it('「?」を開くと種類の一覧と「件数には入っていません」が出て、もう一度押すかEscapeで閉じる', async () => {
    const page = await mount({ result: ok({ uncollected: kinds }) });
    helpOf(page).dispatch('click');
    expect(helpOf(page).getAttribute('aria-expanded')).toBe('true');
    expect(detailOf(page).getAttribute('hidden')).toBeNull();
    const text = collectText(detailOf(page));
    expect(text).toContain('AIの成果の受け取り');
    expect(text).toContain('その他の承認（ゲスト・自動化）');
    expect(text).toContain('件数には入っていません');
    noteOf(page).dispatch('keydown', { key: 'Escape' });
    expect(helpOf(page).getAttribute('aria-expanded')).toBe('false');
    expect(detailOf(page).getAttribute('hidden')).not.toBeNull();
    expect(page.document.activeElement).toBe(helpOf(page));
    helpOf(page).dispatch('click');
    expect(helpOf(page).getAttribute('aria-expanded')).toBe('true');
    helpOf(page).dispatch('click');
    expect(helpOf(page).getAttribute('aria-expanded')).toBe('false');
    expect(detailOf(page).getAttribute('hidden')).not.toBeNull();
  });

  it('「?」を開いたあと再描画が走っても開いたままにする', async () => {
    const page = await mount({ result: ok({ uncollected: kinds }) });
    helpOf(page).dispatch('click');
    await page.view.load();
    expect(helpOf(page).getAttribute('aria-expanded')).toBe('true');
    expect(detailOf(page).getAttribute('hidden')).toBeNull();
    expect(helpOf(page).getAttribute('aria-controls')).toBe(detailOf(page).attributes.id);
  });

  it('「?」の押す範囲は24px以上で、キーボードで押せるボタンにする', async () => {
    const page = await mount({ result: ok({ uncollected: kinds }) });
    expect(helpOf(page).tagName).toBe('BUTTON');
    expect(helpOf(page).getAttribute('type')).toBe('button');
    const css = readFileSync(new URL('../../ui/inbox.css', import.meta.url), 'utf8');
    const rule = css.match(/\.bb-inbox-uncollected-help \{[^}]*\}/u)[0];
    expect(Number(rule.match(/min-width: (\d+)px/u)[1])).toBeGreaterThanOrEqual(24);
    expect(Number(rule.match(/height: (\d+)px/u)[1])).toBeGreaterThanOrEqual(24);
  });

  it('種類が無いときや他タブでは何も出さない', async () => {
    const page = await mount();
    expect(page.find('uncollected-help')).toBeUndefined();
    const withUncollected = await mount({ result: ok({ uncollected: kinds }) });
    expect(withUncollected.find('uncollected-help')).toBeDefined();
    withUncollected.find('tab-notices').dispatch('click');
    expect(withUncollected.find('uncollected-help')).toBeUndefined();
    withUncollected.find('tab-later').dispatch('click');
    expect(withUncollected.find('uncollected-help')).toBeUndefined();
  });
});
