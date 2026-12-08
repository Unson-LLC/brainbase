import { describe, expect, it } from 'vitest';
import {
  createWorldModelView,
  normalizeWorldModelSection,
  renderWorldModelView,
} from '../../ui/world-model-view.js';

class FakeElement {
  constructor(tagName) {
    this.tagName = String(tagName).toUpperCase();
    this.children = [];
    this.attributes = {};
    this.listeners = new Map();
    this.className = '';
    this.textContent = '';
    this.value = '';
  }

  append(...children) {
    for (const child of children) {
      if (child === null || child === undefined) continue;
      child.parentNode = this;
      this.children.push(child);
    }
  }

  replaceChildren(...children) {
    this.children = [];
    this.append(...children);
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
    if (name === 'value') this.value = String(value);
  }
  addEventListener(name, callback) { this.listeners.set(name, callback); }
}

class FakeDocument {
  createElement(tagName) { return new FakeElement(tagName); }
}

function collectText(node) {
  if (!node) return '';
  return `${node.textContent ?? ''}${(node.children ?? []).map(collectText).join('')}`;
}

function findAll(node, predicate) {
  const found = [];
  if (predicate(node)) found.push(node);
  for (const child of node?.children ?? []) found.push(...findAll(child, predicate));
  return found;
}

function section(root, label) {
  return findAll(root, (node) => node.tagName === 'SECTION' && node.attributes['aria-label'] === label)[0];
}

function byClass(node, className) {
  return findAll(node, (element) => String(element?.className ?? '').split(' ').includes(className));
}

/** Rows of the block's ledger as cell texts, the header row first. */
function ledgerTable(block) {
  const ledger = byClass(block, 'bb-ws-ledger')[0];
  if (!ledger) return null;
  return byClass(ledger, 'bb-ws-ledger-row').map((row) => row.children.map(collectText));
}

const acl = { ownerId: 'self', visibility: 'private', readerIds: [], writerIds: [] };

const variablesPayload = {
  state: 'ready',
  absence_confirmed: true,
  unreadable: { count: 0, codes: [] },
  records: [{
    digest: 'sha256:v',
    definition: {
      id: 'focus.hours', type: 'variable', revision: '1', meaning: '中断されない作業時間', epistemicState: 'supported',
      adoptionState: 'approved', acl, subject: '自分の作業時間', unit: '時間', measurementMethod: 'カレンダーから集計',
    },
  }],
};

const modelsPayload = {
  state: 'ready',
  absence_confirmed: true,
  unreadable: { count: 0, codes: [] },
  records: [{
    digest: 'sha256:m',
    definition: {
      id: 'model.meetings', type: 'model', revision: '2', meaning: '会議が増えると深い仕事が減る', epistemicState: 'hypothesis',
      validationState: 'in_progress', relationship: '会議が多いほど減る', uncertainty: '会議の長さは未確認',
      inputVariableRefs: [{ id: 'meetings.count', type: 'variable', revision: '1' }],
      outputVariableRefs: [{ id: 'focus.hours', type: 'variable', revision: '1' }],
    },
  }],
};

function observation(id, value, extra = {}) {
  return {
    id,
    variableRef: { id: 'focus.hours', type: 'variable', revision: '1' },
    subjectId: 'home',
    value,
    occurredAt: '2026-06-10T01:00:00.000Z',
    period: { from: '2026-06-08T00:00:00.000Z', until: '2026-06-14T23:59:59.000Z' },
    recordedAt: '2026-06-11T01:00:00.000Z',
    sourceRef: { sourceId: 'calendar-week-24', sourceKind: 'observation', evidenceIds: ['e-1'] },
    ...extra,
  };
}

const observationsPayload = {
  state: 'ready',
  absence_confirmed: true,
  unreadable: { count: 0, codes: [] },
  observations: [observation('observation-1', 6), observation('observation-2', 7, { supersedes: 'observation-1' })],
};

function jsonResponse(status, body) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

function fetcherFor(routes) {
  const calls = [];
  const requests = [];
  const fetcher = async (path, init) => {
    calls.push(path);
    requests.push({ path, init });
    const route = routes[path];
    if (!route) return jsonResponse(404, { error: { code: 'not_found', message: 'Not found' } });
    return typeof route === 'function' ? route(path, init) : route;
  };
  return { fetcher, calls, requests };
}

async function mount(routes, options = {}) {
  const root = new FakeElement('div');
  const rail = new FakeElement('aside');
  const { fetcher, calls, requests } = fetcherFor(routes);
  const view = createWorldModelView({ root, rail, document: new FakeDocument(), fetcher, autoLoad: false, ...options });
  await view.load();
  return { root, rail, view, calls, requests };
}

describe('World Model view', () => {
  it('初回読込のスケルトンをセクションごとに置き換え、再読込時は従来の通知を出す', async () => {
    const root = new FakeElement('div');
    const { promise, resolve } = Promise.withResolvers();
    const view = createWorldModelView({ root, document: new FakeDocument(), fetcher: () => promise, autoLoad: false });
    const skeletons = () => byClass(root, 'bb-ws-skeleton--rows');

    const pending = view.loadSection('variables');
    expect(skeletons().map((node) => node.attributes['aria-label'])).toEqual([
      '変数を読み込み中', 'モデルを読み込み中', '観測を読み込み中', '採用を読み込み中',
    ]);
    expect(skeletons()[0].attributes).toMatchObject({ role: 'group', 'aria-busy': 'true' });

    resolve(jsonResponse(200, variablesPayload));
    await pending;
    expect(skeletons()).toHaveLength(3);
    expect(collectText(root)).toContain('中断されない作業時間');

    const refresh = view.loadSection('variables');
    expect(skeletons()).toHaveLength(3);
    expect(collectText(root)).toContain('変数読み込んでいます。');
    await refresh;
    expect(collectText(root)).toContain('中断されない作業時間');
  });

  it('offers a real first-user registration entry and reads the saved records back', async () => {
    let variables = { state: 'empty', records: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } };
    let observations = { state: 'empty', observations: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } };
    const createdVariable = {
      digest: 'sha256:web-variable',
      definition: {
        id: 'web.variable.fixture', type: 'variable', revision: '1', meaning: '架空の集中時間', subject: '架空の利用者',
        valueKind: 'number', unit: '時間', aggregation: 'last', granularity: '日', measurementMethod: '手入力',
        epistemicState: 'unverified', adoptionState: 'draft', acl: { ownerId: 'self', visibility: 'private', readerIds: [], writerIds: [] },
      },
    };
    const createdObservation = {
      id: 'web.observation.fixture', variableRef: { id: 'web.variable.fixture', type: 'variable', revision: '1' },
      subjectId: 'self', value: 3, occurredAt: '2026-10-01T00:00:00.000Z',
      period: { from: '2026-10-01T00:00:00.000Z', until: '2026-10-01T23:59:59.999Z' },
      recordedAt: '2026-10-01T00:00:00.000Z', sourceRef: { sourceId: 'brainbase-local-web', sourceKind: 'observation', evidenceIds: [] },
    };
    const { root, rail, requests, view } = await mount({
      '/api/world-model/variables': (path, init) => {
        if (init?.method === 'POST') return jsonResponse(201, { reference: { id: 'web.variable.fixture', type: 'variable', revision: '1' }, digest: 'sha256:web-variable' });
        return jsonResponse(200, variables);
      },
      '/api/world-model/models': jsonResponse(200, { state: 'empty', records: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
      '/api/world-model/observations': (path, init) => {
        if (init?.method === 'POST') {
          variables = { state: 'ready', records: [createdVariable], absence_confirmed: true, unreadable: { count: 0, codes: [] } };
          observations = { state: 'ready', observations: [createdObservation], absence_confirmed: true, unreadable: { count: 0, codes: [] } };
          return jsonResponse(201, { observation: createdObservation });
        }
        return jsonResponse(200, observations);
      },
      '/api/world-model/adoptions': jsonResponse(200, { state: 'empty', adoptions: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
    }, { token: 'fixture-launch-token' });
    const guidance = byClass(root, 'bb-wm-registration-guidance');
    expect(guidance).toHaveLength(1);
    const text = collectText(guidance[0]);
    expect(text).toContain('最初の登録');
    expect(text).toContain('ここから変数と最初の観測値を登録できます');
    expect(text).toContain('モデルの作成・採用や、既存観測の訂正はこの初回登録の対象外です');
    const form = findAll(guidance[0], (node) => node.tagName === 'FORM')[0];
    expect(form).toBeDefined();
    const inputs = Object.fromEntries(findAll(form, (node) => node.tagName === 'INPUT' || node.tagName === 'SELECT').map((node) => [node.attributes.name, node]));
    inputs['bb-wm-registration-meaning'].value = '架空の集中時間';
    inputs['bb-wm-registration-subject'].value = '架空の利用者';
    inputs['bb-wm-registration-unit'].value = '時間';
    inputs['bb-wm-registration-granularity'].value = '日';
    inputs['bb-wm-registration-method'].value = '手入力';
    inputs['bb-wm-registration-value'].value = '3';
    await form.listeners.get('submit')({ preventDefault() {} });
    const posts = requests.filter(({ init }) => init?.method === 'POST');
    expect(posts).toHaveLength(2);
    expect(posts[0].path).toBe('/api/world-model/variables');
    expect(posts[0].init.headers['X-Brainbase-Review-Token']).toBe('fixture-launch-token');
    expect(JSON.parse(posts[0].init.body)).toEqual({
      meaning: '架空の集中時間', subject: '架空の利用者', valueKind: 'number', unit: '時間', aggregation: 'last',
      granularity: '日', measurementMethod: '手入力',
    });
    expect(JSON.parse(posts[1].init.body)).toEqual({ variableRef: { id: 'web.variable.fixture', type: 'variable', revision: '1' }, value: 3 });
    expect(collectText(section(root, '変数とモデル'))).toContain('架空の集中時間');
    expect(collectText(section(root, '観測'))).toContain('3 時間');
    expect(findAll(root, (node) => node.tagName === 'A')).toHaveLength(0);
    expect(rail.children).toHaveLength(0);
    expect(view.state.variables.state).toBe('ready');
  });

  it('shows the non-atomic result when the initial observation cannot be saved', async () => {
    let variables = { state: 'empty', records: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } };
    let observations = { state: 'empty', observations: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } };
    const createdVariable = {
      digest: 'sha256:web-variable-partial',
      definition: {
        id: 'web.variable.partial', type: 'variable', revision: '1', meaning: '架空の睡眠時間', subject: '架空の利用者',
        valueKind: 'number', unit: '時間', aggregation: 'last', granularity: '日', measurementMethod: '手入力',
        epistemicState: 'unverified', adoptionState: 'draft', acl: { ownerId: 'self', visibility: 'private', readerIds: [], writerIds: [],
        },
      },
    };
    const { root, requests, view } = await mount({
      '/api/world-model/variables': (path, init) => {
        if (init?.method === 'POST') {
          variables = { state: 'ready', records: [createdVariable], absence_confirmed: true, unreadable: { count: 0, codes: [] } };
          return jsonResponse(201, { reference: { id: 'web.variable.partial', type: 'variable', revision: '1' }, digest: createdVariable.digest });
        }
        return jsonResponse(200, variables);
      },
      '/api/world-model/models': jsonResponse(200, { state: 'empty', records: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
      '/api/world-model/observations': (path, init) => {
        if (init?.method === 'POST') return jsonResponse(503, { error: { code: 'storage_unavailable', message: '保存先を確認できません' } });
        return jsonResponse(200, observations);
      },
      '/api/world-model/adoptions': jsonResponse(200, { state: 'empty', adoptions: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
    }, { token: 'fixture-launch-token' });
    const form = findAll(root, (node) => node.tagName === 'FORM')[0];
    const inputs = Object.fromEntries(findAll(form, (node) => node.tagName === 'INPUT' || node.tagName === 'SELECT').map((node) => [node.attributes.name, node]));
    inputs['bb-wm-registration-meaning'].value = '架空の睡眠時間';
    inputs['bb-wm-registration-subject'].value = '架空の利用者';
    inputs['bb-wm-registration-unit'].value = '時間';
    inputs['bb-wm-registration-granularity'].value = '日';
    inputs['bb-wm-registration-method'].value = '手入力';
    inputs['bb-wm-registration-value'].value = '7';
    await form.listeners.get('submit')({ preventDefault() {} });
    expect(requests.filter(({ init }) => init?.method === 'POST')).toHaveLength(2);
    expect(view.state.variables.state).toBe('ready');
    expect(view.state.observations.state).toBe('empty');
    expect(collectText(root)).toContain('変数は登録されましたが、最初の観測値を保存できませんでした');
    expect(collectText(root)).toContain('保存先を確認できません');
    expect(collectText(section(root, '変数とモデル'))).toContain('架空の睡眠時間');
  });

  it('keeps the view (variables and models) apart from recorded observations, as read-only ledgers', async () => {
    const { root, rail } = await mount({
      '/api/world-model/variables': jsonResponse(200, variablesPayload),
      '/api/world-model/models': jsonResponse(200, modelsPayload),
      '/api/world-model/observations': jsonResponse(200, observationsPayload),
      '/api/world-model/adoptions': jsonResponse(200, { state: 'empty', adoptions: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
    });
    // A section title under the page head, not a second page head.
    const title = byClass(root, 'bb-ws-section-title')[0];
    expect(findAll(title, (node) => node.tagName === 'H2')[0].textContent).toBe('現状と見通し');
    expect(findAll(root, (node) => node.tagName === 'H1')).toHaveLength(0);
    const text = collectText(root);
    expect(text.indexOf('見方：変数とモデル')).toBeGreaterThan(-1);
    expect(text.indexOf('見方：変数とモデル')).toBeLessThan(text.indexOf('観測：記録された値'));

    const view = ledgerTable(section(root, '変数とモデル'));
    expect(view[0]).toEqual(['名前', '種類', '認識の状態', '版']);
    expect(view[1]).toEqual(['中断されない作業時間対象: 自分の作業時間単位: 時間測り方: カレンダーから集計', '変数承認済み', '支持', 'focus.hours@1']);
    expect(view[2][0]).toContain('会議が増えると深い仕事が減る');
    expect(view[2][0]).toContain('出力: 中断されない作業時間（focus.hours@1）');
    expect(view[2].slice(1)).toEqual(['モデル検証: 検証中', '仮説', 'model.meetings@2']);
    expect(collectText(section(root, '変数とモデル'))).not.toContain('observation-1');

    const observed = ledgerTable(section(root, '観測'));
    expect(observed[0]).toEqual(['対象', '値', '期間', '記録', '出典']);
    expect(observed[1][0]).toBe('home中断されない作業時間（focus.hours@1）');
    expect(observed[1][1]).toBe('6 時間観測「observation-2」で訂正済み');
    expect(observed[1][2]).toContain('発生 ');
    expect(observed[1][4]).toBe('観測（calendar-week-24）観測ID observation-1');
    expect(observed[2][1]).toBe('7 時間観測「observation-1」を訂正');
    // The corrected observation stays, marked as superseded.
    const rows = byClass(byClass(section(root, '観測'), 'bb-ws-ledger')[0], 'bb-ws-ledger-row');
    expect(rows[1].className).toContain('is-superseded');
    expect(rows[2].className).not.toContain('is-superseded');
    // Observations never carry an epistemic state; that belongs to the view.
    const observedText = collectText(section(root, '観測'));
    expect(observedText).not.toContain('認識');
    expect(observedText).not.toContain('支持');

    expect(collectText(section(root, 'モデルの採用'))).toContain('モデルの採用はまだありません。');
    expect(byClass(root, 'bb-wm-registration-guidance')).toHaveLength(0);
    // Rows are not selectable and the view never writes to the host's rail.
    expect(findAll(root, (node) => node.tagName === 'BUTTON')).toHaveLength(0);
    expect(rail.children).toHaveLength(0);
  });

  it('marks only the adoptions as unverifiable when approval cannot be checked', async () => {
    const { root } = await mount({
      '/api/world-model/variables': jsonResponse(200, variablesPayload),
      '/api/world-model/models': jsonResponse(200, modelsPayload),
      '/api/world-model/observations': jsonResponse(200, observationsPayload),
      '/api/world-model/adoptions': jsonResponse(503, { error: { code: 'approval_reference_unresolved', message: 'no reader' } }),
    });
    const adoptions = section(root, 'モデルの採用');
    expect(collectText(adoptions)).toContain('承認を確かめられないため表示できません');
    expect(byClass(adoptions, 'bb-ws-notice')[0].className).toContain('is-warning');
    expect(ledgerTable(adoptions)).toBeNull();
    expect(ledgerTable(section(root, '観測'))[1][1]).toContain('6 時間');
    expect(ledgerTable(section(root, '変数とモデル'))[1][2]).toBe('支持');
  });

  it('shows adoptions with their state and basis', async () => {
    const adoption = {
      adoptionId: 'adoption-1',
      modelRef: { id: 'model.meetings', type: 'model', revision: '2' },
      candidate: { candidateId: 'c-1', hypothesis: '会議が週5件を超えると深い仕事が減る', evidenceIds: ['n-1', 'n-2'], acl, epistemicState: 'hypothesis' },
      adoptionState: 'approved',
      authorizedUse: 'judgment',
      adoptedAt: '2026-06-15T01:00:00.000Z',
      modelDigest: 'sha256:m',
      approvalRef: { id: 'decision-1', type: 'decision', revision: '1' },
    };
    const { root } = await mount({
      '/api/world-model/variables': jsonResponse(200, variablesPayload),
      '/api/world-model/models': jsonResponse(200, modelsPayload),
      '/api/world-model/observations': jsonResponse(200, observationsPayload),
      '/api/world-model/adoptions': jsonResponse(200, { state: 'ready', adoptions: [adoption], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
    });
    const table = ledgerTable(section(root, 'モデルの採用'));
    expect(table[0]).toEqual(['モデル', '状態', '根拠', '用途', '承認', '日時']);
    expect(table[1].slice(0, 5)).toEqual([
      '会議が増えると深い仕事が減る（model.meetings@2）',
      '承認済み',
      '会議が週5件を超えると深い仕事が減る候補の認識: 仮説証拠 2件',
      '判断',
      'decision-1@1',
    ]);
  });

  it('never shows a failed, unconfirmed or partial section as zero items', async () => {
    let attempts = 0;
    const { root, view, calls } = await mount({
      '/api/world-model/variables': jsonResponse(200, { state: 'empty', records: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } }),
      '/api/world-model/models': jsonResponse(200, { state: 'unknown', records: [] }),
      '/api/world-model/observations': () => {
        attempts += 1;
        return attempts === 1
          ? jsonResponse(500, { error: { code: 'corrupt_record', message: '記録が壊れています' } })
          : jsonResponse(200, observationsPayload);
      },
      '/api/world-model/adoptions': jsonResponse(200, { state: 'partial', adoptions: [], absence_confirmed: false, unreadable: { count: 1, codes: ['authorization_denied'] } }),
    });
    const text = collectText(root);
    expect(text).toContain('変数はまだ登録がありません。');
    expect(text).toContain('記録の有無を確かめられません。0件とは確認できません。');
    expect(text).toContain('読み取れませんでした（記録が壊れています）。0件とは確認できません。');
    expect(text).toContain('読めない記録が1件あります（読む権限がない）');
    expect(text).not.toContain('モデルはまだ登録がありません');
    expect(text).not.toContain('観測はまだ記録がありません');
    expect(byClass(root, 'bb-wm-registration-guidance')).toHaveLength(0);

    const retry = findAll(root, (node) => node.tagName === 'BUTTON' && node.textContent === '再試行')[0];
    retry.listeners.get('click')();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(calls.filter((path) => path === '/api/world-model/observations')).toHaveLength(2);
    expect(view.state.observations.state).toBe('ready');
    // Without a readable Variable the unit is unknown, so only the value is shown.
    expect(ledgerTable(section(root, '観測'))[1][1]).toBe('6観測「observation-2」で訂正済み');
  });

  it('states that the total is unconfirmed when unreadable records accompany empty or partial results', async () => {
    const adoption = {
      adoptionId: 'adoption-partial',
      modelRef: { id: 'model.meetings', type: 'model', revision: '2' },
      candidate: { candidateId: 'c-partial', hypothesis: '会議が増えると深い仕事が減る', evidenceIds: [], acl, epistemicState: 'hypothesis' },
      adoptionState: 'proposed',
      authorizedUse: 'judgment',
    };
    const { root, view } = await mount({
      '/api/world-model/variables': jsonResponse(200, variablesPayload),
      '/api/world-model/models': jsonResponse(200, { records: [], absence_confirmed: false, unreadable: { count: 1, codes: ['authorization_denied'] } }),
      '/api/world-model/observations': jsonResponse(200, observationsPayload),
      '/api/world-model/adoptions': jsonResponse(200, { adoptions: [adoption], absence_confirmed: false, unreadable: { count: 1, codes: ['scope_violation'] } }),
    });

    expect(view.state.models).toMatchObject({ state: 'unknown', items: null, unreadable: { count: 1 } });
    expect(collectText(section(root, '変数とモデル'))).toContain('記録件数は未確認です。0件とは確認できません。');
    expect(collectText(section(root, 'モデルの採用'))).toContain('記録件数は未確認です。0件とは確認できません。');
    expect(collectText(section(root, 'モデルの採用'))).toContain('読めた記録だけを表示しています。');
  });

  it('treats a missing array or malformed record as invalid, not empty', () => {
    expect(normalizeWorldModelSection('variables', { state: 'ready' })).toMatchObject({ state: 'invalid', items: null });
    expect(normalizeWorldModelSection('observations', { observations: [{ id: 'x' }], absence_confirmed: true })).toMatchObject({ state: 'invalid' });
    expect(normalizeWorldModelSection('models', { records: [{ definition: { id: 'v', type: 'variable', revision: '1' } }] })).toMatchObject({ state: 'invalid' });
    expect(normalizeWorldModelSection('adoptions', { adoptions: [], absence_confirmed: true })).toMatchObject({ state: 'empty', items: [] });
    expect(normalizeWorldModelSection('adoptions', { adoptions: [] })).toMatchObject({ state: 'unknown', items: null });
  });

  describe('a host without a World Model source', () => {
    const unavailable = (reason) => jsonResponse(200, { status: 'unavailable', reason });
    const allUnavailable = {
      '/api/world-model/variables': unavailable('World Modelの読み取り元がありません'),
      '/api/world-model/models': unavailable('World Modelの読み取り元がありません'),
      '/api/world-model/observations': unavailable('World Modelの読み取り元がありません'),
      '/api/world-model/adoptions': unavailable('World Modelの読み取り元がありません'),
    };
    const HOST_COPY = { title: '未接続', guidance: 'この画面の現状と見通しは、まだどこにもつながっていません。' };

    it('treats a section answered as unavailable (HTTP 200) as unavailable, never as empty or malformed', async () => {
      expect(normalizeWorldModelSection('observations', { status: 'unavailable', reason: '読み取り元がありません' }))
        .toEqual({ state: 'unavailable', items: null, reason: '読み取り元がありません' });
      expect(normalizeWorldModelSection('models', { status: 'unavailable' })).toEqual({ state: 'unavailable', items: null, reason: null });
      const { root, view } = await mount({ ...allUnavailable, '/api/world-model/variables': jsonResponse(200, variablesPayload) });
      expect(view.state.models.state).toBe('unavailable');
      const models = collectText(section(root, '変数とモデル'));
      expect(models).toContain('このホストでは読めません（World Modelの読み取り元がありません）。0件とは確認できません。');
      expect(ledgerTable(section(root, '変数とモデル'))[1][0]).toContain('中断されない作業時間');
      const text = collectText(root);
      for (const wrong of ['まだ登録がありません', 'まだ記録がありません', 'まだありません', '形式が不正', '再試行']) expect(text).not.toContain(wrong);
      expect(byClass(section(root, '観測'), 'bb-ws-notice')[0].className).toContain('is-warning');
    });

    it('shows one notice with the host copy and the reason when every section is unavailable', async () => {
      const { root } = await mount(allUnavailable, { unavailableNotice: HOST_COPY });
      const notices = byClass(root, 'bb-ws-notice');
      expect(notices).toHaveLength(1);
      expect(notices[0].children[0].textContent).toBe('未接続');
      expect(collectText(notices[0])).toContain('未接続この画面の現状と見通しは、まだどこにもつながっていません。');
      expect(collectText(notices[0])).toContain('記録件数は未確認です。0件とは確認できません。');
      const details = byClass(notices[0], 'bb-wm-unavailable-details')[0];
      expect(details.tagName).toBe('DETAILS');
      expect(details.children[0].tagName).toBe('SUMMARY');
      expect(details.children[0].textContent).toBe('理由と対象欄を確認（4欄）');
      const reason = byClass(details, 'bb-wm-unavailable-reason')[0];
      expect(collectText(reason)).toBe('変数・モデル・観測・モデルの採用理由: World Modelの読み取り元がありません');
      expect(byClass(details, 'bb-wm-unavailable-reason')).toHaveLength(1);
      for (const label of ['変数とモデル', '観測', 'モデルの採用']) expect(section(root, label)).toBeUndefined();
      expect(byClass(root, 'bb-ws-ledger')).toHaveLength(0);
      // The section title stays; nothing reads as zero items.
      expect(findAll(byClass(root, 'bb-ws-section-title')[0], (node) => node.tagName === 'H2')[0].textContent).toBe('現状と見通し');
      for (const empty of ['まだ登録がありません', 'まだ記録がありません', 'まだありません']) expect(collectText(root)).not.toContain(empty);
    });

    it('says a reason code in the host words when the host names it, and keeps an unnamed code as it is', async () => {
      const code = 'organization_world_model_source_not_connected';
      const coded = Object.fromEntries(Object.keys(allUnavailable).map((path) => [path, unavailable(code)]));
      const named = await mount(coded, { unavailableNotice: { ...HOST_COPY, reasonLabels: { [code]: '組織版に現状と見通しの記録元がまだありません' } } });
      const namedText = collectText(byClass(named.root, 'bb-ws-notice')[0]);
      expect(namedText).toContain('組織版に現状と見通しの記録元がまだありません');
      expect(namedText).not.toContain(code);
      // An own label only: a code that happens to name an Object method stays as it is.
      const unnamed = await mount(coded, { unavailableNotice: { ...HOST_COPY, reasonLabels: { toString: 'x' } } });
      expect(collectText(byClass(unnamed.root, 'bb-ws-notice')[0])).toContain(code);
    });

    it('keeps distinct reasons attached to their section labels without repeating the not-zero status', async () => {
      const reasons = ['変数の読み取り元がありません', 'モデルの読み取り元がありません', '観測の読み取り元がありません', '採用の読み取り元がありません'];
      const distinct = Object.fromEntries(Object.keys(allUnavailable).map((path, index) => [path, unavailable(reasons[index])]));
      const { root } = await mount(distinct, { unavailableNotice: HOST_COPY });
      const notice = byClass(root, 'bb-ws-notice')[0];
      const items = byClass(notice, 'bb-wm-unavailable-reason');
      expect(items).toHaveLength(4);
      expect(items.map((item) => item.children[0].textContent)).toEqual(['変数', 'モデル', '観測', 'モデルの採用']);
      expect(items.map((item) => item.children[1].textContent)).toEqual(reasons.map((reason) => `理由: ${reason}`));
      expect(collectText(notice).match(/0件とは確認できません/g)).toHaveLength(1);
    });

    it('keeps reporting each block when only some sections are unavailable, or when the host passed no copy', async () => {
      const partial = await mount({ ...allUnavailable, '/api/world-model/adoptions': jsonResponse(500, { error: { code: 'boom', message: '読めません' } }) }, { unavailableNotice: HOST_COPY });
      expect(collectText(partial.root)).not.toContain('未接続');
      expect(collectText(section(partial.root, 'モデルの採用'))).toContain('読み取れませんでした（読めません）。0件とは確認できません。');
      expect(collectText(section(partial.root, '観測'))).toContain('このホストでは読めません');

      const plain = await mount(allUnavailable);
      expect(byClass(plain.root, 'bb-ws-notice')).toHaveLength(4);
      for (const label of ['変数とモデル', '観測', 'モデルの採用']) expect(section(plain.root, label)).toBeDefined();
    });
  });
});

it('renders one authorized model retirement control in the details and hides it after reload', async () => {
  const document = new FakeDocument();
  const root = document.createElement('main');
  const empty = { state: 'empty', items: [] };
  const model = modelsPayload.records[0];
  const state = { variables: empty, observations: empty, adoptions: empty, models: { state: 'ready', items: [model] } };
  let confirmations = 0;
  document.defaultView = { confirm() { confirmations++; return true; } };
  const requests = [];
  const callbacks = {
    canRetire: () => true,
    async onRetire(request) { requests.push(request); },
    async load() {
      state.models.items = [{ ...model, definition: { ...model.definition, adoptionState: 'retired' } }];
      renderWorldModelView(root, state, callbacks, { document });
    },
  };
  renderWorldModelView(root, state, callbacks, { document });
  const details = findAll(root, (node) => node.tagName === 'DETAILS');
  const buttons = findAll(details[0], (node) => node.tagName === 'BUTTON' && node.textContent === '退役にする');
  expect(buttons).toHaveLength(1);
  await buttons[0].listeners.get('click')();
  expect(confirmations).toBe(1);
  expect(requests).toEqual([{ id: model.definition.id, type: 'model', expected_revision: model.definition.revision }]);
  expect(collectText(root)).not.toContain('退役にする');
});
