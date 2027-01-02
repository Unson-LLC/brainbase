import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocalWebShell, LOCAL_WEB_SCREENS, parseLocalWebTarget } from '../../ui/local-web-shell.js';
import {
  graphEntityPayload,
  sourceBearingHome,
  UX06_GRAPH_ENTITY,
  UX06_GRAPH_ONTOLOGY,
  UX06_GRAPH_SEARCH,
} from './ux06-source-fixture.mjs';

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  prepend(...children) {
    const rest = this.children;
    this.children = [];
    this.append(...children);
    this.children.push(...rest);
  }

  replaceChildren(...children) { this.children = []; this.append(...children); }
  setAttribute(name, value) { this.attributes[name] = String(value); if (name === 'value') this.value = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
}

class FakeDocument { createElement(tagName) { return new FakeElement(tagName); } }

function collectText(node) {
  return `${node?.textContent ?? ''}${(node?.children ?? []).map(collectText).join('')}`;
}

function findAll(node, predicate, result = []) {
  if (!node) return result;
  if (predicate(node)) result.push(node);
  for (const child of node.children ?? []) findAll(child, predicate, result);
  return result;
}

function screen(root, id) {
  return findAll(root, (node) => node.attributes?.['data-screen'] === id)[0];
}

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 5));
const flushMany = async (count = 3) => { for (let index = 0; index < count; index += 1) await flush(); };

// Keep the source-navigation fixture inside the history screen's default
// 30-day window as wall-clock time advances.
function useFixtureClock() {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-09-26T00:00:00.000Z'));
}

function statusPayload(graph) {
  return {
    version: 'local-web-host.v1',
    data_dir: '/home/owner/.brainbase/personal-os',
    journal_root: '/home/owner/.brainbase/personal-os/judgment-journal',
    graph,
  };
}

const V2 = { status: 'ready', format: 'v2', commands: [] };
const V1 = {
  status: 'migration_required',
  format: 'v1',
  commands: [
    'brainbase ontology:migrate --dir /home/owner/.brainbase/personal-os',
    'brainbase ontology:migrate --dir /home/owner/.brainbase/personal-os --write --expected-input-digest <1行目で表示されたinputDigest>',
  ],
};

function hostFetcher(graph, overrides = {}) {
  const calls = [];
  const routes = {
    '/api/local/status': () => jsonResponse(200, statusPayload(graph)),
    '/api/value-proofs/home': () => jsonResponse(200, { status: 'unavailable', root: '/journal', reason: 'judgment_journal_not_found' }),
    '/api/foundation/objectives': () => jsonResponse(200, { state: 'empty', records: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
    '/api/world-model/variables': () => jsonResponse(200, { state: 'empty', records: [], absence_confirmed: true }),
    '/api/world-model/models': () => jsonResponse(200, { state: 'empty', records: [], absence_confirmed: true }),
    '/api/world-model/observations': () => jsonResponse(200, { state: 'empty', observations: [], absence_confirmed: true }),
    '/api/world-model/adoptions': () => jsonResponse(200, { state: 'empty', adoptions: [], absence_confirmed: true }),
    ...overrides,
  };
  const fetcher = async (path) => {
    calls.push(path);
    const route = routes[path];
    return route ? route() : jsonResponse(404, { error: { code: 'not_found' } });
  };
  return { fetcher, calls };
}

const previousDocument = globalThis.document;
afterEach(() => {
  vi.useRealTimers();
  if (previousDocument === undefined) delete globalThis.document;
  else globalThis.document = previousDocument;
});

function mount(fetcher, initialScreen, options = {}) {
  const doc = new FakeDocument();
  // The Objective editor renders with the page document.
  globalThis.document = doc;
  const root = new FakeElement('div');
  const shell = createLocalWebShell({ root, document: doc, fetcher, token: 'launch-token-0123456789', initialScreen, ...options });
  return { root, shell };
}

describe('local Web shell', () => {
  it('parses a Graph entity target from the same-origin hash and ignores queries on other screens', () => {
    expect(parseLocalWebTarget('#graph?entity_id=project-atlas')).toEqual({ screenId: 'graph', entityId: 'project-atlas' });
    expect(parseLocalWebTarget('graph?entity_id=project%2Datlas')).toEqual({ screenId: 'graph', entityId: 'project-atlas' });
    expect(parseLocalWebTarget('#value-proofs?entity_id=project-atlas')).toEqual({ screenId: 'value-proofs', entityId: null });
    expect(parseLocalWebTarget(undefined)).toEqual({ screenId: null, entityId: null });
  });

  it('carries one judgment to open into 判断の履歴 and nowhere else', () => {
    expect(parseLocalWebTarget('#value-proofs?decision=decision_abc')).toEqual({ screenId: 'value-proofs', entityId: null, decisionId: 'decision_abc' });
    expect(parseLocalWebTarget('#graph?decision=decision_abc')).toEqual({ screenId: 'graph', entityId: null });
    expect(parseLocalWebTarget('#value-proofs?decision=')).toEqual({ screenId: 'value-proofs', entityId: null });
    expect(parseLocalWebTarget('#projects?project=prj_contoso')).toEqual({ screenId: 'projects', entityId: null, projectId: 'prj_contoso' });
    expect(parseLocalWebTarget('#value-proofs?project=prj_contoso')).toEqual({ screenId: 'value-proofs', entityId: null });
  });

  it('forwards the retired 今日 links (#today) to 判断の履歴 with the same judgment', () => {
    expect(parseLocalWebTarget('#today')).toEqual({ screenId: 'value-proofs', entityId: null });
    expect(parseLocalWebTarget('#today?decision=decision_abc')).toEqual({ screenId: 'value-proofs', entityId: null, decisionId: 'decision_abc' });
  });

  it('gives each screen its own right rail and the page context, and shows the rail column only for the mounted screen', async () => {
    const received = [];
    const screens = [
      { id: 'one', label: '一つ目', usesGraph: false, rail: true, source: '手元のGraph', mount: (container, context) => { received.push(context); context.rail.append(new FakeElement('p')); return true; } },
      { id: 'two', label: '二つ目', usesGraph: false, mount: () => true },
    ];
    const { fetcher } = hostFetcher(V2);
    const doc = new FakeDocument();
    globalThis.document = doc;
    const root = new FakeElement('div');
    const shell = createLocalWebShell({ root, document: doc, fetcher, token: 'launch-token-0123456789', screens, initialScreen: 'one' });
    await flush();
    const shellElement = root.children[0];
    const rail = findAll(root, (node) => node.attributes?.['aria-label'] === '選択中の項目')[0];
    expect(received[0].page).toEqual({ crumbs: ['あなたのBrainbase', '一つ目'], source: '手元のGraph' });
    expect(received[0].rail.attributes['data-rail']).toBe('one');
    expect(shellElement.className).toBe('bb-shell has-rail');
    expect(rail.hidden).toBe(false);

    shell.show('two');
    expect(shellElement.className).toBe('bb-shell');
    expect(rail.hidden).toBe(true);
  });

  it('does not reserve a rail column for native judgment-history drawers', () => {
    const doc = new FakeDocument();
    doc.body = new FakeElement('body');
    const createElement = doc.createElement.bind(doc);
    doc.createElement = tag => {
      const element = createElement(tag);
      if (tag === 'dialog') element.showModal = () => {};
      return element;
    };
    const root = doc.createElement('div');
    const shell = createLocalWebShell({ root, document: doc, fetcher: () => new Promise(() => {}), initialScreen: 'value-proofs' });
    const shellElement = findAll(root, node => node.className === 'bb-shell')[0];
    const rail = findAll(root, node => node.attributes?.['aria-label'] === '選択中の項目')[0];
    expect(shellElement).toBeDefined();
    expect(rail.hidden).toBe(true);
    expect(findAll(root, node => node.attributes?.['data-rail'] === 'value-proofs')).toHaveLength(0);
    shell.destroy();
  });

  it('keeps the rail column hidden while a Graph screen waits behind the migration notice', async () => {
    const { fetcher } = hostFetcher(V1);
    const { root } = mount(fetcher, 'projects');
    await flush();
    expect(root.children[0].className).toBe('bb-shell');
    expect(findAll(root, (node) => node.attributes?.['aria-label'] === '選択中の項目')[0].hidden).toBe(true);
  });

  it('keeps extension screens without an area where the host put them: a leading one first, the others last', async () => {
    const { fetcher } = hostFetcher(V2);
    const doc = new FakeDocument();
    globalThis.document = doc;
    const root = new FakeElement('div');
    const extension = (id, label) => Object.freeze({ id, label, usesGraph: false, rail: false, mount: (slot) => { slot.append(doc.createElement('p')); return true; } });
    const shell = createLocalWebShell({
      root, document: doc, fetcher, token: 'launch-token-0123456789',
      screens: [extension('world', '世界'), ...LOCAL_WEB_SCREENS, extension('extra', '追加')],
    });
    await flush();
    const nav = findAll(root, (node) => node.tagName === 'NAV')[0];
    const lines = findAll(nav, (node) => node.tagName === 'A' && !node.hidden).map((link) => [collectText(link), link.attributes.href]);
    // Each extension is a line of its own, around the sections; 設定 stays at the bottom
    // (ledger D10, 2026-10-17 revision).
    expect(lines).toEqual([
      ['世界', '#world'], ['議事録', '#minutes'], ['プロジェクト', '#projects'], ['目的と現状', '#objectives'],
      ['判断の履歴', '#value-proofs'], ['会社の正本', '#graph'], ['人と会社', '#people'], ['あなたの記憶', '#memory'],
      ['追加', '#extra'], ['設定', '#ontology'],
    ]);
    // The first screen is still the first of the given screens.
    expect(shell.state.active).toBe('world');
  });

  it('lists only the screens that exist and shows where the data comes from', async () => {
    const { fetcher } = hostFetcher(V2);
    const { root, shell } = mount(fetcher);
    await flush();
    const nav = findAll(root, (node) => node.tagName === 'NAV')[0];
    const links = findAll(nav, (node) => node.tagName === 'A' && !node.hidden);
    // The left side lists the destinations themselves under small headings, with 設定
    // at the bottom (ledger D10, 2026-10-17 revision, story-shell-nav-destinations-v1 AC-06).
    // The heading of プロジェクト opens プロジェクトと関係者.
    expect(links.map((link) => [collectText(link), link.attributes.href])).toEqual([
      ['議事録', '#minutes'], ['プロジェクト', '#projects'], ['目的と現状', '#objectives'],
      ['判断の履歴', '#value-proofs'], ['会社の正本', '#graph'], ['人と会社', '#people'], ['あなたの記憶', '#memory'],
      ['設定', '#ontology'],
    ]);
    const groups = findAll(nav, (node) => node.attributes?.role === 'group');
    expect(groups.map((group) => [group.attributes['aria-label'] ?? null, group.attributes['data-placement'] ?? 'main'])).toEqual([
      ['会議', 'main'], ['プロジェクト', 'main'], ['調べる', 'main'], [null, 'footer'],
    ]);
    // The screen order, and so the first screen, does not change.
    expect(LOCAL_WEB_SCREENS.map((entry) => [entry.id, entry.usesGraph])).toEqual([
      ['value-proofs', false], ['minutes', false], ['objectives', true], ['projects', true], ['graph', true], ['people', true], ['memory', false], ['ontology', true],
    ]);
    expect(links.find((link) => link.attributes.href === '#value-proofs').attributes['aria-current']).toBe('page');
    expect(shell.state.active).toBe('value-proofs');
    // Every destination is one screen, so no tabs.
    const tabs = findAll(root, (node) => node.className.split(/\s+/u).includes('bb-area-tabs'))[0];
    expect(tabs.hidden).toBe(true);
    // One icon per destination (a heading has none).
    const destinations = links.filter((link) => link.attributes['data-area']);
    const icons = destinations.map((link) => JSON.stringify((link.children[0]?.children ?? []).map((path) => path.attributes?.d)));
    expect(icons.every((icon) => icon !== '[]')).toBe(true);
    expect(new Set(icons).size).toBe(icons.length);

    const source = collectText(findAll(root, (node) => node.attributes?.['aria-label'] === '出典')[0]);
    expect(source).toContain('/home/owner/.brainbase/personal-os');
    expect(source).toContain('Graphv2');
    expect(source).not.toContain('組織のGraph');
    expect(collectText(screen(root, 'value-proofs'))).toContain('判断の記録に接続できません');
  });

  it('reads あなたの記憶 with the launch token and keeps its filters and memory in the address (AC-01, AC-11)', async () => {
    const item = { id: 'value-a1', kind: 'value', text: '可逆な決定は早く決める', tags: [], state: 'unrecorded', supersededBy: null, origin: { organizationLabel: '手元', projectLabel: null, workplace: null, inferred: false }, occurredAt: null, updatedAt: '2026-10-01T00:00:00.000Z', recallScope: 'general', history: [] };
    const headers = [];
    const routes = {
      '/api/local/status': () => jsonResponse(200, statusPayload(V2)),
      '/api/personal-memory': () => jsonResponse(200, { status: 'ok', items: [item], next_cursor: null }),
      '/api/personal-memory?view=judgment-counts': () => jsonResponse(200, { status: 'ok', counts: { 'value-a1': 0 } }),
      '/api/personal-memory/value-a1': () => jsonResponse(200, { status: 'ok', item }),
      '/api/personal-memory/value-a1/judgments?limit=5': () => jsonResponse(503, { status: 'unavailable', reason: 'reference_source_mismatch' }),
    };
    const fetcher = async (path, init = {}) => {
      if (String(path).startsWith('/api/personal-memory')) headers.push(init.headers?.['x-brainbase-review-token']);
      return routes[path]?.() ?? jsonResponse(404, { error: { code: 'not_found' } });
    };
    const targets = [];
    let shellRef = null;
    const { root, shell } = mount(fetcher, 'memory?kind=value&id=value-a1', { onNavigate: (target) => { targets.push(target); shellRef.show(target); } });
    shellRef = shell;
    await flushMany(6);
    expect(shell.state.active).toBe('memory');
    const page = collectText(screen(root, 'memory'));
    expect(page).toContain('この画面はあなただけが見ています。組織の管理者も読めません。');
    expect(page).toContain('種類：大切にすること');
    expect(page).toContain('可逆な決定は早く決める');
    const rail = findAll(root, (node) => node.attributes?.['data-rail'] === 'memory')[0];
    expect(rail.hidden).toBe(false);
    expect(collectText(rail)).toContain('確認できない');
    expect(collectText(rail)).toContain('どの組織の仕事でも使われます');
    expect(headers.length).toBeGreaterThanOrEqual(4);
    expect(headers.every((value) => value === 'launch-token-0123456789')).toBe(true);
    // Closing the detail keeps the filters and drops the memory from the address.
    findAll(rail, (node) => node.tagName === 'BUTTON' && node.attributes['aria-label'] === '記憶の詳細を閉じる')[0].listeners.get('click')({});
    expect(targets.at(-1)).toBe('memory?kind=value');
    expect(parseLocalWebTarget('memory?kind=value&state=superseded&id=a&q=secret').memoryRoute)
      .toEqual({ kinds: ['value'], states: ['superseded'], organization: null, memoryId: 'a' });
  });

  it('neither lists nor mounts あなたの記憶 for anyone but the owner (AC-02)', async () => {
    const { fetcher, calls } = hostFetcher(V2);
    const { root, shell } = mount(fetcher, 'memory', { isOwner: false });
    await flush();
    expect(shell.state.active).not.toBe('memory');
    expect(screen(root, 'memory')).toBeUndefined();
    expect(collectText(root)).not.toContain('あなたの記憶');
    expect(calls.some((path) => String(path).startsWith('/api/personal-memory'))).toBe(false);
  });

  it('opens each destination from its own line, and プロジェクトと関係者 from the heading (story-shell-nav-destinations-v1 AC-05, AC-06)', async () => {
    const { fetcher } = hostFetcher(V2);
    const { root, shell } = mount(fetcher, 'minutes');
    await flush();
    const tabs = findAll(root, (node) => node.className.split(/\s+/u).includes('bb-area-tabs'))[0];
    expect(tabs.hidden).toBe(true);
    const line = (id) => findAll(root, (node) => node.attributes?.['data-area'] === id)[0];
    expect(line('minutes').attributes['aria-current']).toBe('page');
    line('people').listeners.get('click')({});
    expect(shell.state.active).toBe('people');
    expect(tabs.hidden).toBe(true);
    // 設定 opens 情報の種類とつながり方, its only screen in OSS Personal.
    expect(line('settings').attributes.href).toBe('#ontology');
    line('settings').listeners.get('click')({});
    expect(shell.state.active).toBe('ontology');
    // The heading of プロジェクト opens the projects screen and marks itself current.
    const heading = findAll(root, (node) => node.tagName === 'A' && node.attributes?.href === '#projects')[0];
    heading.listeners.get('click')({});
    expect(shell.state.active).toBe('projects');
    expect(heading.attributes['aria-current']).toBe('page');
  });

  it('mounts the Objective editor and the World Model view for 目的と現状 on Graph v2', async () => {
    const { fetcher, calls } = hostFetcher(V2);
    const { root, shell } = mount(fetcher);
    await flush();
    shell.show('objectives');
    await flush();
    expect(screen(root, 'value-proofs').hidden).toBe(true);
    expect(screen(root, 'objectives').hidden).toBe(false);
    const text = collectText(screen(root, 'objectives'));
    expect(text).toContain('目的はまだ登録されていません。');
    expect(text).toContain('現状と見通し');
    expect(text).toContain('最初の登録');
    expect(text).toContain('ここから変数と最初の観測値を登録できます');
    const worldModel = findAll(screen(root, 'objectives'), (node) => String(node.className ?? '').split(' ').includes('bb-wm'))[0];
    expect(findAll(worldModel, (node) => node.tagName === 'BUTTON')).toHaveLength(1);
    expect(text).not.toContain('Story参照');
    expect(calls).toEqual(expect.arrayContaining(['/api/foundation/objectives', '/api/world-model/variables', '/api/world-model/adoptions']));
    const links = findAll(root, (node) => node.tagName === 'A');
    const objectiveLink = links.find((link) => link.attributes.href === '#objectives');
    const todayLink = links.find((link) => link.attributes.href === '#value-proofs');
    expect(objectiveLink?.attributes['aria-current']).toBe('page');
    expect(todayLink?.attributes['aria-current']).toBeUndefined();
  });

  it('shows existing synthetic World Model records without the first-registration entry', async () => {
    const variable = {
      digest: 'sha256:synthetic-variable',
      definition: {
        id: 'synthetic.focus-hours', type: 'variable', revision: '1', meaning: '架空の集中時間',
        subject: '架空の利用者', unit: '時間', measurementMethod: '架空の記録',
        epistemicState: 'supported', adoptionState: 'approved',
      },
    };
    const observation = {
      id: 'synthetic-observation', variableRef: { id: variable.definition.id, type: 'variable', revision: '1' },
      subjectId: 'synthetic-owner', value: 4,
      occurredAt: '2026-09-20T00:00:00.000Z',
      period: { from: '2026-09-19T00:00:00.000Z', until: '2026-09-19T23:59:59.000Z' },
      recordedAt: '2026-09-20T00:01:00.000Z',
      sourceRef: { sourceId: 'synthetic-journal', sourceKind: 'observation', evidenceIds: [] },
    };
    const { fetcher } = hostFetcher(V2, {
      '/api/world-model/variables': () => jsonResponse(200, { state: 'ready', records: [variable], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
      '/api/world-model/observations': () => jsonResponse(200, { state: 'ready', observations: [observation], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
    });
    const { root } = mount(fetcher, 'objectives');
    await flushMany();
    const text = collectText(screen(root, 'objectives'));
    expect(text).toContain('架空の集中時間');
    expect(text).toContain('synthetic-observation');
    expect(text).not.toContain('最初の登録');
    expect(findAll(screen(root, 'objectives'), (node) => node.attributes?.['aria-label'] === '最初の変数と観測値を登録')).toHaveLength(0);
  });

  it('shows the migration commands for Graph v1 and never asks for objectives or the world model', async () => {
    const { fetcher, calls } = hostFetcher(V1);
    const { root } = mount(fetcher, 'objectives');
    await flush();
    const text = collectText(screen(root, 'objectives'));
    expect(text).toContain('Graphの移行が必要です');
    expect(text).toContain('0件ではありません');
    expect(text).toContain('ホストは自動で移行しません');
    expect(text).toContain('--write --expected-input-digest');
    expect(text).not.toContain('目的はまだ登録されていません');
    expect(calls.some((path) => path.startsWith('/api/foundation') || path.startsWith('/api/world-model'))).toBe(false);
    expect(collectText(findAll(root, (node) => node.attributes?.['aria-label'] === '出典')[0])).toContain('v1（移行が必要）');
  });

  it('reports an unreadable status instead of an empty screen, and mounts after a successful recheck', async () => {
    let fail = true;
    const { fetcher } = hostFetcher(V2, {
      '/api/local/status': () => (fail ? jsonResponse(500, { error: { code: 'internal_error' } }) : jsonResponse(200, statusPayload(V2))),
    });
    const { root } = mount(fetcher, 'objectives');
    await flush();
    const gate = collectText(screen(root, 'objectives'));
    expect(gate).toContain('データの状態を確認できません');
    expect(gate).toContain('0件ではありません');
    fail = false;
    const recheck = findAll(screen(root, 'objectives'), (node) => node.tagName === 'BUTTON' && node.textContent === '再確認')[0];
    recheck.listeners.get('click')();
    await flush();
    expect(collectText(screen(root, 'objectives'))).toContain('目的はまだ登録されていません。');
  });

  it('shows an unreadable Graph and a recheck action instead of the first-registration entry', async () => {
    const unreadable = {
      status: 'unreadable', format: null, message: '架空のgraph.jsonを読み取れません', commands: [],
    };
    const { fetcher } = hostFetcher(unreadable);
    const { root } = mount(fetcher, 'objectives');
    await flushMany();
    const text = collectText(screen(root, 'objectives'));
    expect(text).toContain('データを読み取れません');
    expect(text).toContain('架空のgraph.jsonを読み取れません');
    expect(text).toContain('0件ではありません');
    expect(text).toContain('再確認');
    expect(text).not.toContain('最初の登録');
  });

  it('mounts プロジェクトと関係者 and 会社の正本 on Graph v2', async () => {
    const graphEmpty = { status: 'ok', source: { dataDir: '/home/owner/.brainbase/personal-os', graphFormat: 2, authority: 'local_graph' } };
    const { fetcher, calls } = hostFetcher(V2, {
      '/api/graph/projects': () => jsonResponse(200, { ...graphEmpty, asOf: '2026-09-26T00:00:00.000Z', projects: [], absenceConfirmed: true }),
      '/api/graph/search?limit=50': () => jsonResponse(200, { ...graphEmpty, query: { q: '', type: null, asOf: null }, results: [], total: 0, truncated: false, absenceConfirmed: true, graphEmpty: true }),
      '/api/graph/ontology': () => jsonResponse(200, {
        ...graphEmpty,
        asOf: '2026-09-26T00:00:00.000Z',
        ontology: { id: 'o', version: '1', releaseDigest: 'sha256:x', currentVersion: '1', upToDate: true },
        entityTypes: [{ id: 'person', meaning: 'x', count: 0 }],
        relations: [{ id: 'participates_in', from: 'person', to: 'project', meaning: 'x', count: 0, activeCount: 0 }],
      }),
    });
    const { root, shell } = mount(fetcher, 'projects');
    await flush();
    expect(shell.state.active).toBe('projects');
    const projects = collectText(screen(root, 'projects'));
    expect(projects).toContain('あなたのBrainbase/プロジェクトと関係者');
    expect(projects).toContain('まだ登録がありません');
    expect(shell.state.mounted).toContain('projects');

    shell.show('graph');
    await flush();
    const graph = collectText(screen(root, 'graph'));
    // The definitions are under 設定, not in 会社の正本 (ledger D14).
    expect(graph).not.toContain('情報の種類とつながり方');
    expect(graph).toContain('まだ登録がありません');
    expect(calls).toEqual(expect.arrayContaining(['/api/graph/projects', '/api/graph/search?limit=50', '/api/graph/ontology']));

    shell.show('ontology');
    await flush();
    const ontology = collectText(screen(root, 'ontology'));
    expect(ontology).toContain('あなたのBrainbase/情報の種類とつながり方');
    expect(ontology).toContain('参加人物 → プロジェクト');
    expect(ontology).not.toContain('participates_in人物');
  });

  it('opens 人と会社 as a screen the owner can write to', async () => {
    const person = { id: 'self', type: 'person', name: 'Owner', aliases: [], summary: null, tags: [], validFrom: null, validTo: null, active: true, digest: 'sha256:x',
      isOwner: true, companyIds: [], projectCount: 0, accountableProjectCount: 0, orgNote: null };
    const { fetcher } = hostFetcher(V2, {
      '/api/graph/people-and-companies': () => jsonResponse(200, {
        status: 'ok', asOf: '2026-09-26T00:00:00.000Z', ownCompany: { id: null, reason: 'owner_has_no_company', candidateIds: [] },
        people: [person], companies: [], absenceConfirmed: false,
      }),
    });
    const { root } = mount(fetcher, 'people');
    await flushMany();
    const people = screen(root, 'people');
    expect(collectText(people)).toContain('自社が未設定');
    expect(findAll(people, (node) => node.tagName === 'BUTTON' && ['人を加える', '会社を加える'].includes(node.textContent)).map((node) => node.textContent))
      .toEqual(['人を加える', '会社を加える']);
  });

  it('shows the migration commands on the Graph screens for Graph v1 and never reads the Graph', async () => {
    for (const [id, label] of [['projects', 'プロジェクトと関係者'], ['graph', '会社の正本']]) {
      const { fetcher, calls } = hostFetcher(V1);
      const { root } = mount(fetcher, id);
      await flush();
      const text = collectText(screen(root, id));
      expect(text, id).toContain('Graphの移行が必要です');
      expect(text, id).toContain(`「${label}」を読み書きできません`);
      expect(text, id).toContain('0件ではありません');
      expect(text, id).toContain('--write --expected-input-digest');
      expect(text, id).not.toContain('まだ登録がありません');
      expect(calls.some((path) => path.startsWith('/api/graph')), id).toBe(false);
    }
  });

  it('opens a real Graph route from a source link target and shows the exact fixture entity', async () => {
    const { fetcher, calls } = hostFetcher(V2, {
      '/api/graph/search?limit=50': () => jsonResponse(200, UX06_GRAPH_SEARCH),
      '/api/graph/ontology': () => jsonResponse(200, UX06_GRAPH_ONTOLOGY),
      '/api/graph/entities/project-atlas': () => jsonResponse(200, graphEntityPayload()),
    });
    const targets = [];
    const { root, shell } = mount(fetcher, '#graph?entity_id=project-atlas', { onNavigate: (target, options) => targets.push([target, options]) });
    await flushMany();
    expect(shell.state.active).toBe('graph');
    expect(calls).toContain('/api/graph/entities/project-atlas');
    // The record opens as its own screen inside 会社の正本; the screen has no rail.
    const detail = () => findAll(screen(root, 'graph'), (node) => node.attributes?.id === 'bb-gr-detail')[0];
    expect(collectText(detail())).toContain(UX06_GRAPH_ENTITY.name);
    expect(collectText(detail())).toContain(UX06_GRAPH_ENTITY.id);
    expect(findAll(root, (node) => node.attributes?.['data-rail'] === 'graph')).toEqual([]);
    // Opening an address reports nothing back; 一覧に戻る asks the host to go back.
    expect(targets).toEqual([]);
    const fire = (node, name) => node.listeners.get(name)?.({ preventDefault() {}, target: node });
    fire(findAll(detail(), (node) => node.tagName === 'BUTTON' && node.textContent === '← 会社の正本の一覧に戻る')[0], 'click');
    expect(targets).toEqual([['graph', { back: true }]]);
    expect(detail()).toBeUndefined();
    // The browser's back to `#graph` closes a record still open; a row asks for its address.
    shell.show('#graph?entity_id=project-atlas');
    await flushMany();
    expect(detail()).toBeDefined();
    shell.show('#graph');
    expect(detail()).toBeUndefined();
    const row = findAll(screen(root, 'graph'), (node) => node.attributes?.['data-key'] === 'project-atlas')[0];
    fire(row, 'click');
    expect(targets.at(-1)).toEqual(['graph?entity_id=project-atlas', { back: false }]);
  });

  it('mounts 判断の履歴 without a summary band and keeps a selectable detail rail', async () => {
    useFixtureClock();
    const { fetcher, calls } = hostFetcher(V2, {
      '/api/value-proofs/home': () => jsonResponse(200, sourceBearingHome()),
    });
    const { root } = mount(fetcher, 'value-proofs');
    await flushMany(2);
    const today = screen(root, 'value-proofs');
    const text = collectText(today);
    expect(calls).toContain('/api/value-proofs/home');
    expect(text).toContain('判断の履歴');
    expect(findAll(today, (node) => node.className === 'bb-ws-metric')).toHaveLength(0);
    expect(text).toContain('架空fixtureの対象を確認する');
    expect(text).toContain('架空fixtureの出典を確認できた場合だけ対象へ移動する');

    const ledger = findAll(today, (node) => node.attributes?.['aria-label'] === '判断履歴')[0];
    const row = findAll(ledger, (node) => node.tagName === 'BUTTON' && node.attributes?.role === 'row')[0];
    expect(row).toBeTruthy();
    row.listeners.get('click')();
    const rail = findAll(root, (node) => node.attributes?.['data-rail'] === 'value-proofs')[0];
    expect(collectText(rail)).toContain('使った参照');
    expect(collectText(rail)).toContain('project-atlas');
  });

  it('shows a retry action for an unavailable judgment history and mounts after the recheck succeeds', async () => {
    useFixtureClock();
    let unavailable = true;
    const { fetcher } = hostFetcher(V2, {
      '/api/value-proofs/home': () => unavailable
        ? jsonResponse(200, { status: 'unavailable', root: '/journal', reason: 'judgment_journal_not_found' })
        : jsonResponse(200, sourceBearingHome()),
    });
    const { root } = mount(fetcher, 'value-proofs');
    await flushMany(2);
    const today = screen(root, 'value-proofs');
    expect(collectText(today)).toContain('判断の記録に接続できません');
    const retry = findAll(today, (node) => node.tagName === 'BUTTON' && node.textContent === '再読み込み')[0];
    expect(retry).toBeTruthy();

    unavailable = false;
    retry.listeners.get('click')();
    await flushMany(2);
    expect(collectText(screen(root, 'value-proofs'))).toContain('架空fixtureの対象を確認する');
    expect(findAll(screen(root, 'value-proofs'), (node) => node.className === 'bb-ws-metric')).toHaveLength(0);
    expect(collectText(screen(root, 'value-proofs'))).not.toContain('判断の記録に接続できません');
  });

  it('puts the selected judgment detail of 判断の履歴 and the selected objective of 目的と現状 in each screen\'s rail', async () => {
    useFixtureClock();
    const proof = {
      schema_version: 'brainbase-judgment-value-proof-v1', intent_id: 'intent-1', decision_attempt_id: 'attempt-1',
      recorded_at: '2026-09-20T00:00:00.000Z', state: 'unconfirmed',
      interruption: { resolution: 'continued_without_human', question_display_text: '合成の反映ですか？', reason_code: 'routine' },
      decision: { summary: '反映する', basis: [], judgment_kind: { key: 'release', label: '反映の判断' } },
      execution: { status: 'completed' }, outcome: { status: 'unconfirmed', evidence_refs: [] }, feedback: { status: 'none' },
    };
    const home = {
      status: 'available', root: '/journal',
      coverage: { saved: 1, rejected: 0, latest_recorded_at: proof.recorded_at, possibly_stalled: false },
      sections: { needs_human: [], blocked: [], continued: [{ proof, feedback_history: [] }], other: [] },
      delegation_map: {
        judged: 1, kind_recorded: 1, rated: 0, corrected_after_continue: [], continued_after_ask: [],
        rows: [{ key: 'kind:release', source: 'judgment_kind', label: '反映の判断', state: 'verifying', items: [{ intent_id: 'intent-1', decision_attempt_id: 'attempt-1' }], counts: { continued: 1 } }],
      },
      rejected: [],
    };
    const record = {
      digest: 'sha256:1',
      definition: { id: 'objective-focus', type: 'objective', revision: '1', meaning: '深い仕事の時間を確保する', criteria: [], adoptionState: 'draft', acl: { ownerId: 'self' } },
    };
    const { fetcher } = hostFetcher(V2, {
      '/api/value-proofs/home': () => jsonResponse(200, home),
      '/api/foundation/objectives': () => jsonResponse(200, { state: 'ready', records: [record], absence_confirmed: true }),
    });
    const originalFetcher = fetcher;
    const routed = async (path, init) => (path.startsWith('/api/foundation/objectives/objective-focus') ? jsonResponse(200, record) : originalFetcher(path, init));
    const { root, shell } = mount(routed, 'value-proofs');
    await flushMany(2);
    const rail = (id) => findAll(root, (node) => node.attributes?.['data-rail'] === id)[0];
    const row = findAll(screen(root, 'value-proofs'), (node) => node.tagName === 'BUTTON' && node.attributes?.role === 'row')[0];
    expect(row).toBeTruthy();
    row.listeners.get('click')();
    expect(collectText(rail('value-proofs'))).toContain('反映する');
    expect(collectText(rail('value-proofs'))).toContain('行った判断');
    expect(collectText(screen(root, 'value-proofs'))).toContain('反映する');

    shell.show('objectives');
    await flush();
    expect(rail('value-proofs').hidden).toBe(true);
    expect(rail('objectives').hidden).toBe(false);
    expect(collectText(rail('objectives'))).toContain('深い仕事の時間を確保する');
    expect(collectText(rail('objectives'))).toContain('objective-focus@1');
    // The World Model view leaves the rail to the objective.
    expect(collectText(rail('objectives'))).not.toContain('現状と見通し');
  });

  it('says how many objectives could not be read beside the readable ones', async () => {
    const record = {
      digest: 'sha256:1',
      definition: {
        id: 'objective-focus', type: 'objective', revision: '1', meaning: '深い仕事の時間を確保する', criteria: [],
        adoptionState: 'draft', acl: { ownerId: 'self' },
      },
    };
    const { fetcher } = hostFetcher(V2, {
      '/api/foundation/objectives': () => jsonResponse(200, { state: 'partial', records: [record], absence_confirmed: false, unreadable: { count: 2, codes: ['authorization_denied'] } }),
    });
    const { root } = mount(fetcher, 'objectives');
    await flush();
    const text = collectText(screen(root, 'objectives'));
    expect(text).toContain('深い仕事の時間を確保する');
    expect(text).toContain('読めない目的が2件あります（読む権限がない）');
    // The notice sits under the objectives, after the page head, not above the breadcrumb.
    expect(text.indexOf('読めない目的が2件')).toBeGreaterThan(text.indexOf('あなたのBrainbase'));
    expect(text.indexOf('読めない目的が2件')).toBeLessThan(text.indexOf('見方：変数とモデル'));
  });
});
