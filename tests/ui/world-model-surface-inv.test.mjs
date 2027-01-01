/*
 * Shape C W2-10: 現状と見通し (ui/world-model-view.js) reads its four sections through
 * ui/surface-cache.js and registers the first variable and observation through
 * ui/optimistic-action.js (confirmed_only).  One named test per invariant (INV-1〜8).
 * INV-6 has no operation on this screen (no overlay layer) and is fixed as 該当操作なし.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { createWorldModelSurface, createWorldModelView } from '../../ui/world-model-view.js';
import { SURFACE_INVALIDATION_CHANNEL } from '../../ui/surface-cache.js';
import {
  buttonNamed, byClass, collectText, FakeDocument, FakeElement, findAll, held, jsonResponse, settle, skeletons, storageWindow,
} from './surface-inv-harness.mjs';

const ORG_SCOPE = Object.freeze({ orgId: 'org-a', personId: 'person-1', sessionEpoch: 'epoch-7' });
const acl = { ownerId: 'self', visibility: 'private', readerIds: [], writerIds: [] };
const variable = (id, meaning) => ({
  digest: `sha256:${id}`,
  definition: { id, type: 'variable', revision: '1', meaning, epistemicState: 'supported', adoptionState: 'approved', acl, unit: '時間' },
});
const model = (id, meaning) => ({
  digest: `sha256:${id}`,
  definition: { id, type: 'model', revision: '2', meaning, epistemicState: 'hypothesis', validationState: 'in_progress', adoptionState: 'draft', acl },
});
const VARIABLES = (...records) => ({ records, absence_confirmed: true, unreadable: { count: 0, codes: [] } });
const OBSERVATIONS = (...observations) => ({ observations, absence_confirmed: true, unreadable: { count: 0, codes: [] } });
const ADOPTIONS = { adoptions: [], absence_confirmed: true, unreadable: { count: 0, codes: [] } };

const views = [];
afterEach(() => { views.splice(0).forEach((view) => view.destroy()); });

/**
 * Mounts the view.  `routes` maps a path (and method) to a body, `{ status, body }`, a promise
 * the test holds, or a function of the request.  Reads are answered in turn when given as arrays.
 */
function mount(routes = {}, options = {}) {
  const root = new FakeElement('div');
  const requests = [];
  const answer = (value) => (value && Number.isInteger(value.status) ? jsonResponse(value.status, value.body) : jsonResponse(200, value));
  const fetcher = async (path, init = {}) => {
    const method = init.method ?? 'GET';
    requests.push({ path, method, init });
    const key = method === 'GET' ? path : `${method} ${path}`;
    let route = routes[key];
    if (Array.isArray(route)) route = route.length > 1 ? route.shift() : route[0];
    if (typeof route === 'function') route = route(path, init);
    if (route === undefined) {
      if (path.endsWith('/models')) route = VARIABLES();
      else if (path.endsWith('/adoptions')) route = ADOPTIONS;
      else return jsonResponse(404, { error: { code: 'not_found', message: 'Not found' } });
    }
    return answer(await route);
  };
  const view = createWorldModelView({ root, document: new FakeDocument(), fetcher, autoLoad: false, token: 'launch-token', ...options });
  views.push(view);
  return { root, view, requests };
}

const block = (root, label) => findAll(root, (node) => node.tagName === 'SECTION' && node.attributes['aria-label'] === label)[0];
const text = (node) => collectText(node);

function fillRegistration(root) {
  const form = findAll(root, (node) => node.tagName === 'FORM')[0];
  const inputs = Object.fromEntries(findAll(form, (node) => node.tagName === 'INPUT' || node.tagName === 'SELECT').map((node) => [node.attributes.name, node]));
  inputs['bb-wm-registration-meaning'].value = '集中時間';
  inputs['bb-wm-registration-subject'].value = '自分';
  inputs['bb-wm-registration-unit'].value = '時間';
  inputs['bb-wm-registration-granularity'].value = '日';
  inputs['bb-wm-registration-method'].value = '手入力';
  inputs['bb-wm-registration-value'].value = '3';
  return () => form.listeners.get('submit')({ preventDefault() {} });
}

const EMPTY_ROUTES = () => ({
  '/api/world-model/variables': VARIABLES(),
  '/api/world-model/observations': OBSERVATIONS(),
});

describe('現状と見通し reads through the surface cache (W2-10)', () => {
  it('INV-1 reads under the org:person:sessionEpoch scope, and the local host under its personal scope', () => {
    expect(mount().view.surface.scopeKey).toBe('personal:owner:local');
    expect(mount({}, { scope: ORG_SCOPE }).view.surface.scopeKey).toBe('org-a:person-1:epoch-7');
  });

  it('INV-1 a 401 on any section read clears every section here and says why', async () => {
    const { root, view } = mount({
      '/api/world-model/variables': VARIABLES(variable('focus.hours', '集中時間')),
      '/api/world-model/observations': { status: 401, body: { error: { code: 'unauthorized' } } },
    });
    await view.load();
    expect(text(root)).toContain('ログインの状態が変わったため、表示していた内容を消しました');
    expect(text(root)).not.toContain('集中時間');
    for (const section of ['variables', 'models', 'observations', 'adoptions']) {
      expect(view.surface.section(section).read()).toMatchObject({ state: 'empty', data: undefined, isComplete: false });
    }
  });

  it('INV-1 a sign-out in another tab clears the drawn sections at once', async () => {
    const window = storageWindow();
    const { root, view } = mount({ '/api/world-model/variables': VARIABLES(variable('focus.hours', '集中時間')), '/api/world-model/observations': OBSERVATIONS() }, { scope: ORG_SCOPE, surfaceWindow: window });
    await view.load();
    expect(text(block(root, '変数とモデル'))).toContain('集中時間');
    window.fromOtherTab(SURFACE_INVALIDATION_CHANNEL, { type: 'session-invalidated', scopeKey: 'org-a:person-1:epoch-7' });
    expect(text(root)).toContain('ログインの状態が変わった');
    expect(text(root)).not.toContain('集中時間');
    // Another scope's message leaves this one alone.
    const other = mount({ '/api/world-model/variables': VARIABLES(variable('sleep', '睡眠')), '/api/world-model/observations': OBSERVATIONS() }, { scope: ORG_SCOPE, surfaceWindow: window });
    await other.view.load();
    window.fromOtherTab(SURFACE_INVALIDATION_CHANNEL, { type: 'scope-invalidated', scopeKey: 'org-b:person-1:epoch-7' });
    expect(text(other.root)).toContain('睡眠');
  });

  it('INV-1 a registration whose scope ended while saving applies nothing and sends no second write', async () => {
    const gate = held();
    const { root, view, requests } = mount({ ...EMPTY_ROUTES(), 'POST /api/world-model/variables': gate.promise });
    await view.load();
    const submitting = fillRegistration(root)();
    await settle();
    view.surface.invalidate({ type: 'scope-invalidated' });
    gate.resolve({ status: 201, body: { reference: { id: 'focus.hours', type: 'variable', revision: '1' } } });
    await submitting;
    await settle();
    expect(requests.filter((request) => request.method === 'POST').map((request) => request.path)).toEqual(['/api/world-model/variables']);
    expect(text(root)).toContain('別の画面で表示の範囲が変わった');
  });

  it('INV-2 a failed re-read keeps the last complete read, said to be not the latest, until a complete success', async () => {
    const { root, view } = mount({
      '/api/world-model/variables': [VARIABLES(variable('focus.hours', '集中時間')), { status: 502, body: { error: { message: 'bad gateway' } } }, VARIABLES(variable('focus.hours', '集中時間'))],
      '/api/world-model/observations': OBSERVATIONS(),
    });
    await view.load();
    expect(byClass(root, 'bb-ws-notice').some((node) => node.attributes['data-surface-state'] === 'stale_error')).toBe(false);
    await view.loadSection('variables');
    expect(view.surface.section('variables').read().state).toBe('stale_error');
    const viewBlock = block(root, '変数とモデル');
    expect(text(viewBlock)).toContain('集中時間');
    expect(text(viewBlock)).toContain('最新ではありません');
    expect(text(viewBlock)).toContain('bad gateway');
    await view.loadSection('variables');
    expect(view.surface.section('variables').read().state).toBe('ready');
    expect(text(block(root, '変数とモデル'))).not.toContain('最新ではありません');
  });

  it('INV-2 the first read shows the common skeleton; a revisit on a kept surface shows the last read at once and re-reads behind it', async () => {
    const surface = createWorldModelSurface();
    const first = mount({ '/api/world-model/variables': VARIABLES(variable('focus.hours', '集中時間')), '/api/world-model/observations': OBSERVATIONS() }, { surface });
    expect(skeletons(first.root).length).toBeGreaterThan(0);
    await first.view.load();
    expect(skeletons(first.root)).toHaveLength(0);
    first.view.destroy();
    expect(surface.disposed).toBe(false);
    const gate = held();
    const second = mount({ '/api/world-model/variables': gate.promise, '/api/world-model/observations': OBSERVATIONS() }, { surface });
    expect(text(block(second.root, '変数とモデル'))).toContain('集中時間');
    const reading = second.view.load();
    expect(surface.section('variables').read().state).toBe('revalidating');
    expect(text(block(second.root, '変数とモデル'))).toContain('集中時間');
    expect(skeletons(block(second.root, '変数とモデル'))).toHaveLength(0);
    gate.resolve(VARIABLES(variable('focus.hours', '集中時間'), variable('sleep', '睡眠')));
    await reading;
    expect(text(block(second.root, '変数とモデル'))).toContain('睡眠');
    surface.dispose();
  });

  it('INV-3 a streamed partial read is not drawn as complete and never counts as a confirmed empty', () => {
    const surface = createWorldModelSurface();
    for (const section of ['variables', 'observations']) {
      const cache = surface.section(section);
      const requestGen = cache.begin();
      cache.accept(requestGen, { data: { state: 'empty', items: [], unreadable: { count: 0, codes: [] } }, isComplete: false });
      expect(cache.read()).toMatchObject({ state: 'partial_streaming', isComplete: false });
    }
    const { root, view } = mount({}, { surface });
    expect(view.state.variables.state).toBe('loading');
    expect(view.state.observations.state).toBe('loading');
    // The first-registration entry needs both sections confirmed empty: a partial read is not that.
    expect(byClass(root, 'bb-wm-registration-guidance')).toHaveLength(0);
    expect(skeletons(block(root, '変数とモデル')).length).toBeGreaterThan(0);
    surface.dispose();
  });

  it('INV-4 an older read answering after a newer one is dropped, and a read in flight when leaving is not drawn', async () => {
    const older = held();
    const newer = held();
    const { root, view } = mount({ '/api/world-model/variables': [older.promise, newer.promise], '/api/world-model/observations': OBSERVATIONS() });
    const first = view.loadSection('variables');
    const second = view.loadSection('variables');
    newer.resolve(VARIABLES(variable('new', '新しい読み取り')));
    await second;
    older.resolve(VARIABLES(variable('old', '古い読み取り')));
    await first;
    expect(text(block(root, '変数とモデル'))).toContain('新しい読み取り');
    expect(text(block(root, '変数とモデル'))).not.toContain('古い読み取り');

    const late = held();
    const left = mount({ '/api/world-model/variables': late.promise, '/api/world-model/observations': OBSERVATIONS() });
    const reading = left.view.loadSection('variables');
    left.view.detach();
    late.resolve(VARIABLES(variable('late', '離れた後の答え')));
    await reading;
    expect(left.view.surface.section('variables').read().isComplete).toBe(false);
    left.view.attach({ revalidate: false });
    expect(text(left.root)).not.toContain('離れた後の答え');
  });

  it('INV-5 the registration is confirmed_only: nothing is shown as saved before the host answers and it is read back', async () => {
    const gate = held();
    let saved = false;
    const { root, view, requests } = mount({
      '/api/world-model/variables': () => VARIABLES(...(saved ? [variable('focus.hours', '集中時間')] : [])),
      '/api/world-model/observations': OBSERVATIONS(),
      'POST /api/world-model/variables': gate.promise,
      'POST /api/world-model/observations': () => { saved = true; return { status: 201, body: {} }; },
    });
    await view.load();
    const submitting = fillRegistration(root)();
    await settle();
    expect(text(block(root, '変数とモデル'))).not.toContain('集中時間');
    expect(text(root)).toContain('登録しています');
    const post = requests.find((request) => request.method === 'POST');
    expect(post.init.headers['Idempotency-Key']).toMatch(/.+/u);
    expect(post.init.headers['X-Brainbase-Review-Token']).toBe('launch-token');
    gate.resolve({ status: 201, body: { reference: { id: 'focus.hours', type: 'variable', revision: '1' } } });
    await submitting;
    expect(text(block(root, '変数とモデル'))).toContain('集中時間');
  });

  it('INV-5 retirement stays the host\'s confirmed write: the model row is unchanged until the host answers', async () => {
    const gate = held();
    let retired = false;
    const document = Object.assign(new FakeDocument(), { defaultView: { confirm: () => true } });
    const { root, view } = mount({
      '/api/world-model/variables': VARIABLES(variable('focus.hours', '集中時間')),
      '/api/world-model/models': () => VARIABLES(...(retired ? [] : [model('focus.model', '集中モデル')])),
      '/api/world-model/observations': OBSERVATIONS(),
    }, { document, canRetire: () => true, onRetire: () => gate.promise.then(() => { retired = true; }) });
    await view.load();
    const clicking = buttonNamed(root, '退役にする').click();
    await settle();
    // Nothing is shown as retired while the host is answering (no overlay, INV-5).
    expect(text(block(root, '変数とモデル'))).toContain('集中モデル');
    gate.resolve();
    await clicking;
    await settle();
    expect(text(block(root, '変数とモデル'))).not.toContain('集中モデル');
  });

  it('INV-1 a 401 from the host\'s retirement ends the session for the scope', async () => {
    const document = Object.assign(new FakeDocument(), { defaultView: { confirm: () => true } });
    const { root, view } = mount({
      '/api/world-model/variables': VARIABLES(variable('focus.hours', '集中時間')),
      '/api/world-model/models': VARIABLES(model('focus.model', '集中モデル')),
      '/api/world-model/observations': OBSERVATIONS(),
    }, { document, canRetire: () => true, onRetire: async () => { throw Object.assign(new Error('unauthorized'), { status: 401 }); } });
    await view.load();
    await buttonNamed(root, '退役にする').click();
    expect(text(root)).toContain('ログインの状態が変わった');
    expect(view.surface.section('models').read().isComplete).toBe(false);
  });

  it('INV-6 該当操作なし: no overlay layer; a pending write never rewrites the canonical records (digest, revision)', async () => {
    const gate = held();
    const { root, view } = mount({
      ...EMPTY_ROUTES(),
      '/api/world-model/models': VARIABLES(model('focus.model', '集中モデル')),
      'POST /api/world-model/variables': gate.promise,
    });
    await view.load();
    const before = structuredClone(view.surface.section('models').read().data);
    const submitting = fillRegistration(root)();
    await settle();
    expect(view.surface.section('models').read().data).toEqual(before);
    expect(view.surface.section('models').read().data.items[0]).toMatchObject({ digest: 'sha256:focus.model', definition: { revision: '2' } });
    expect(Object.keys(view)).not.toContain('pendingOverlay');
    gate.resolve({ status: 422, body: { error: { message: '入力が不正です' } } });
    await submitting;
  });

  it('INV-7 a 409 or another refusal shows nothing as saved and reads the sections again', async () => {
    for (const [status, message] of [[409, '別の更新と重なりました'], [422, '入力が不正です']]) {
      const { root, view, requests } = mount({ ...EMPTY_ROUTES(), 'POST /api/world-model/variables': { status, body: { error: { message } } } });
      await view.load();
      const readsBefore = requests.filter((request) => request.method === 'GET').length;
      await fillRegistration(root)();
      expect(text(root)).toContain(message);
      expect(view.state.variables.state).toBe('empty');
      expect(requests.filter((request) => request.method === 'POST')).toHaveLength(1);
      expect(requests.filter((request) => request.method === 'GET').length).toBe(readsBefore + 4);
    }
  });

  it('INV-8 a read that left before the registration is dropped, a second submit is not sent, and an unknown result is read again', async () => {
    const staleRead = held();
    const write = held();
    let saved = false;
    const { root, view, requests } = mount({
      '/api/world-model/variables': [VARIABLES(), staleRead.promise, () => VARIABLES(...(saved ? [variable('focus.hours', '集中時間')] : []))],
      '/api/world-model/observations': OBSERVATIONS(),
      'POST /api/world-model/variables': write.promise,
    });
    await view.load();
    const inFlight = view.loadSection('variables');
    const submit = fillRegistration(root);
    const first = submit();
    const second = submit();
    await settle();
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(1);
    // The read that left before the write answers with the state before it: it is not drawn.
    staleRead.resolve(VARIABLES(variable('before', '書き込み前の答え')));
    await inFlight;
    expect(text(root)).not.toContain('書き込み前の答え');
    // 503: the host may or may not have saved it.
    saved = true;
    write.resolve({ status: 503, body: { error: { message: '保存先を確認できません' } } });
    await Promise.all([first, second]);
    expect(text(root)).toContain('保存されたかは確定していません');
    expect(text(block(root, '変数とモデル'))).toContain('集中時間');
  });
});
