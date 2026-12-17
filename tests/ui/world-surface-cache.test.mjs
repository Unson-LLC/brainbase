/* Shape C W2-8: the world's sources (businesses, judgments and their places) read through
 * ui/surface-cache.js.  The world never writes, so INV-5〜8 are fixed as 該当操作なし. */
import { afterEach, describe, expect, it, vi } from 'vitest';
vi.mock('../../workspace-kit.js', () => import('../../ui/workspace-kit.js'));
vi.mock('../../workspace-kit.js?capability=workspace-skeleton-v1', () => import('../../ui/workspace-kit.js'));
vi.mock('../../surface-cache.js', () => import('../../ui/surface-cache.js'));
import { createWorldSurface, createWorldView, fetchWorldAgents } from '../../ui/world/world-view.js';
import { SURFACE_INVALIDATION_CHANNEL } from '../../ui/surface-cache.js';
import { FakeDocument, findAll, jsonResponse, waitFor } from './world-canvas-harness.mjs';

const ORG_SCOPE = Object.freeze({ orgId: 'org-a', personId: 'person-1', sessionEpoch: 'epoch-7' });
const business = (code) => ({ id: `id-${code}`, code, name: code, kind: null, status: 'active', purpose: null, summary: code, engagements: [], activity: { decisions: 0, window_days: 30 } });
const BUSINESSES = (...codes) => ({ status: 'ok', businesses: codes.map(business), unplaced: [], excluded: { inactive: 0 }, source: { authority: 'local_graph', server: null }, vocabulary: { kinds: [], statuses: [] } });

const views = [];
afterEach(() => { views.splice(0).forEach((view) => view.dispose()); vi.unstubAllGlobals(); });

/** `reads` answers the businesses read: a body, a status with a body, or a promise held by the test. */
function mount({ reads = [BUSINESSES('alpha')], ...extra } = {}) {
  const doc = new FakeDocument();
  const root = doc.createElement('main');
  const rail = doc.createElement('aside');
  doc.body.append(root, rail);
  const calls = [];
  const fetcher = async (path, init = {}) => {
    calls.push({ path, method: init.method ?? 'GET' });
    if (path.includes('/businesses')) {
      const next = reads.length > 1 ? reads.shift() : reads[0];
      const answer = await next;
      return answer?.status && Number.isInteger(answer.status) ? jsonResponse(answer.status, answer.body) : jsonResponse(200, answer);
    }
    return jsonResponse(200, { status: 'unavailable', reason: 'not_connected' });
  };
  const view = createWorldView({ root, rail, presentation: 'canvas', document: doc, fetcher, selection: { read: () => ({}), write: () => {} }, ...extra });
  views.push(view);
  root.querySelector('.bb-world-stage')?.setRect?.({ width: 900, height: 600 });
  return { root, view, calls };
}

const text = (root) => String(root.textContent);
const skeletons = (root) => findAll(root, (node) => node.classList?.contains('bb-ws-skeleton'));
const settle = async () => { for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setTimeout(resolve, 0)); };
function held() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

describe('the world reads its sources through the surface cache (W2-8)', () => {
  it('INV-1 reads under the org:person:sessionEpoch scope, and the local host under its personal scope', () => {
    expect(mount().view.surface.scopeKey).toBe('personal:owner:local');
    expect(mount({ scope: ORG_SCOPE }).view.surface.scopeKey).toBe('org-a:person-1:epoch-7');
  });

  it('INV-1 an invalidation from another tab clears the drawn world at once and says why', async () => {
    const listeners = [];
    const window = { addEventListener: (name, callback) => { if (name === 'storage') listeners.push(callback); }, removeEventListener() {}, localStorage: { setItem() {}, removeItem() {} } };
    const { root, view } = mount({ scope: ORG_SCOPE, surfaceWindow: window });
    await waitFor(() => text(root).includes('事業1件'));
    for (const callback of listeners) callback({ key: SURFACE_INVALIDATION_CHANNEL, newValue: JSON.stringify({ type: 'session-invalidated', scopeKey: 'org-a:person-1:epoch-7' }) });
    expect(text(root)).toContain('描いていた世界を消しました');
    expect(root.querySelector('.bb-world-stage')).toBe(null);
    expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
  });

  it('INV-1 a 401 read of the businesses ends the session: nothing is kept for the scope', async () => {
    const { root, view } = mount({ reads: [{ status: 401, body: { error: 'unauthorized' } }] });
    await waitFor(() => text(root).includes('ログインの状態が変わった'));
    expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
  });

  it('INV-2 a revisit draws the last complete read at once; a failed re-read says it is not the latest', async () => {
    const surface = createWorldSurface();
    const first = mount({ surface });
    await waitFor(() => text(first.root).includes('事業1件'));
    first.view.dispose();
    expect(surface.read()).toMatchObject({ state: 'ready', isComplete: true });
    const gate = held();
    const second = mount({ surface, reads: [gate.promise.then(() => ({ status: 502, body: { error: 'bad gateway' } }))] });
    // Drawn from the cache before the re-read answers, with no skeleton.
    await waitFor(() => text(second.root).includes('事業1件'));
    expect(skeletons(second.root)).toHaveLength(0);
    expect(surface.read().state).toBe('revalidating');
    gate.resolve();
    await waitFor(() => text(second.root).includes('最新ではありません'));
    expect(surface.read().state).toBe('stale_error');
    expect(text(second.root)).toContain('描いているのは前回読み込んだ内容で、最新ではありません');
  });

  it('INV-2 a newer answer behind a world drawn from the cache is kept and said to be there, never drawn as the old one', async () => {
    const surface = createWorldSurface();
    const first = mount({ surface });
    await waitFor(() => text(first.root).includes('事業1件'));
    first.view.dispose();
    const second = mount({ surface, reads: [BUSINESSES('alpha', 'beta')] });
    await waitFor(() => text(second.root).includes('新しい内容があります'));
    expect(surface.read().data.businessesResult.data.businesses).toHaveLength(2);
  });

  it('INV-3 該当操作なし: the sources answer whole, and a partial snapshot is never drawn as the world', async () => {
    const surface = createWorldSurface();
    const gate = held();
    const { root } = mount({ surface, reads: [gate.promise.then(() => BUSINESSES('alpha'))] });
    await settle();
    surface.accept(surface.read().requestGen, { data: { businessesResult: { ok: true, data: BUSINESSES('partial') } }, isComplete: false });
    expect(text(root)).not.toContain('partial');
    expect(skeletons(root)).toHaveLength(1);
    gate.resolve();
    await waitFor(() => text(root).includes('事業1件'));
  });

  it('INV-4 the first read shows the common skeleton; a re-read in flight when the screen is left is dropped', async () => {
    const gate = held();
    const { root, view } = mount({ reads: [gate.promise.then(() => BUSINESSES('alpha')), BUSINESSES('alpha', 'late')] });
    await settle();
    expect(skeletons(root)).toHaveLength(1);
    expect(skeletons(root)[0].getAttribute('aria-busy')).toBe('true');
    gate.resolve();
    await waitFor(() => text(root).includes('事業1件'));
    expect(skeletons(root)).toHaveLength(0);
    view.detach();
    view.attach({ revalidate: false });
    const before = view.surface.read();
    view.attach();
    view.detach();
    await settle();
    // The re-read started by attach() was superseded by detach(): its answer is not taken.
    expect(view.surface.read().data).toBe(before.data);
    expect(view.surface.read().state).toBe('ready');
  });

  it('INV-4 leaving during the first read drops its answer, and coming back reads it again', async () => {
    const gate = held();
    const { root, view, calls } = mount({ reads: [gate.promise.then(() => BUSINESSES('alpha')), BUSINESSES('alpha', 'beta')] });
    await settle();
    view.detach();
    gate.resolve();
    await settle();
    expect(view.attached).toBe(false);
    expect(text(root)).not.toContain('事業1件');
    expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
    const reads = calls.filter((call) => call.path.includes('/businesses')).length;
    view.attach();
    await waitFor(() => text(root).includes('事業2件'));
    expect(calls.filter((call) => call.path.includes('/businesses')).length).toBe(reads + 1);
    expect(skeletons(root)).toHaveLength(0);
    expect(view.surface.read()).toMatchObject({ state: 'ready', isComplete: true });
  });

  it('INV-4 coming back while the dropped first read is still out shows one skeleton and draws only the new read', async () => {
    const gate = held();
    const { root, view } = mount({ reads: [gate.promise.then(() => BUSINESSES('alpha', 'late', 'old')), BUSINESSES('alpha')] });
    await settle();
    view.detach();
    view.attach();
    await waitFor(() => text(root).includes('事業1件'));
    gate.resolve();
    await settle();
    expect(text(root)).not.toContain('事業3件');
    expect(skeletons(root)).toHaveLength(0);
    expect(view.surface.read().data.businessesResult.data.businesses).toHaveLength(1);
  });

  it('INV-1 a world that clears its own surface still tells the other tabs (the channel closes after the message)', async () => {
    const tab = () => {
      const doc = new FakeDocument();
      doc.defaultView.BroadcastChannel = globalThis.BroadcastChannel;
      const root = doc.createElement('main');
      const rail = doc.createElement('aside');
      doc.body.append(root, rail);
      const fetcher = async (path) => (path.includes('/businesses') ? jsonResponse(200, BUSINESSES('alpha')) : jsonResponse(200, { status: 'unavailable', reason: 'not_connected' }));
      const view = createWorldView({ root, rail, presentation: 'canvas', document: doc, fetcher, scope: ORG_SCOPE, selection: { read: () => ({}), write: () => {} } });
      views.push(view);
      return { root, view };
    };
    const first = tab();
    const second = tab();
    await waitFor(() => text(first.root).includes('事業1件') && text(second.root).includes('事業1件'));
    expect(() => first.view.surface.invalidate({ type: 'session-invalidated' })).not.toThrow();
    expect(text(first.root)).toContain('描いていた世界を消しました');
    await waitFor(() => text(second.root).includes('描いていた世界を消しました'));
    expect(second.view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(text(second.root)).not.toContain('alpha');
  });

  it('INV-1 a 403 on the work summary ends the session: a revisit draws nothing from the cache', async () => {
    const host = { addEventListener() {}, removeEventListener() {}, localStorage: { setItem() {}, removeItem() {} } };
    const surface = createWorldSurface(undefined, { window: host });
    const first = mount({
      surface,
      fetcher: async (path) => {
        if (path === '/api/extensions/world/work-summary') return jsonResponse(403, { error: 'forbidden' });
        if (path.includes('/businesses')) return jsonResponse(200, BUSINESSES('alpha'));
        return jsonResponse(200, { status: 'unavailable', reason: 'not_connected' });
      },
    });
    await waitFor(() => text(first.root).includes('描いていた世界を消しました'));
    expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
    first.view.dispose();
    const pending = new Promise(() => {});
    const second = mount({ surface, fetcher: async (path) => (path.includes('/businesses') ? pending : jsonResponse(200, { status: 'not_connected' })) });
    await settle();
    expect(text(second.root)).not.toContain('alpha');
    expect(skeletons(second.root)).toHaveLength(1);
    surface.dispose();
  });

  it('INV-1 a 403 on a district\'s work ends the session like the sources', async () => {
    const { root, view } = mount({
      fetcher: async (path) => {
        if (path.includes('/work')) return jsonResponse(path.endsWith('/work-summary') ? 200 : 401, { status: 'ok', businesses: [] });
        if (path.includes('/businesses')) return jsonResponse(200, BUSINESSES('alpha'));
        return jsonResponse(200, { status: 'unavailable', reason: 'not_connected' });
      },
      selection: { read: () => ({ business: 'alpha' }), write: () => {} },
    });
    await waitFor(() => text(root).includes('描いていた世界を消しました'));
    expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
  });

  it('INV-1 a fetcher that rejects with HTTP 403 ends the session as a 403 response does', async () => {
    const { root, view } = mount({
      fetcher: async (path) => {
        if (path.includes('/businesses')) throw Object.assign(new Error('forbidden'), { status: 403 });
        return jsonResponse(200, { status: 'unavailable', reason: 'not_connected' });
      },
    });
    await waitFor(() => text(root).includes('ログインの状態が変わった'));
    expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
  });

  it('INV-1 a 403 on the AI agents\' read ends the session: a revisit after it does not show the last businesses', async () => {
    const host = { addEventListener() {}, removeEventListener() {}, localStorage: { setItem() {}, removeItem() {} } };
    const surface = createWorldSurface(undefined, { window: host });
    const first = mount({ surface });
    await waitFor(() => text(first.root).includes('事業1件'));
    first.view.dispose();
    expect(surface.read()).toMatchObject({ state: 'ready', isComplete: true });
    // The session ended while away: the revisit draws the cached world, then the agents' projection answers 403.
    const agents = held();
    const second = mount({
      surface,
      reads: [new Promise(() => {})],
      worldAgents: fetchWorldAgents(async () => { await agents.promise; return jsonResponse(403, { error: 'forbidden' }); }),
    });
    await waitFor(() => text(second.root).includes('事業1件'));
    agents.resolve();
    await waitFor(() => text(second.root).includes('ログインの状態が変わった'));
    expect(text(second.root)).not.toContain('alpha');
    expect(text(second.root)).not.toContain('稼働未確認');
    expect(surface.read()).toMatchObject({ state: 'empty', data: undefined, isComplete: false });
    second.view.dispose();
    const third = mount({ surface, reads: [new Promise(() => {})] });
    await settle();
    expect(text(third.root)).not.toContain('alpha');
    expect(skeletons(third.root)).toHaveLength(1);
    surface.dispose();
  });

  it('INV-1 a 401 on the AI agents\' read during the first read drops the businesses it answered', async () => {
    const { root, view } = mount({ worldAgents: fetchWorldAgents(async () => jsonResponse(401, { error: 'unauthorized' })) });
    await waitFor(() => text(root).includes('ログインの状態が変わった'));
    expect(text(root)).not.toContain('alpha');
    expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
  });

  it('INV-1 a failure of the AI agents\' read that is not 401/403 keeps the world and its cache (稼働未確認)', async () => {
    const { root, view } = mount({ worldAgents: fetchWorldAgents(async () => jsonResponse(500, { error: 'boom' })) });
    await waitFor(() => text(root).includes('事業1件'));
    await settle();
    expect(text(root)).not.toContain('描いていた世界を消しました');
    expect(view.surface.read()).toMatchObject({ state: 'ready', isComplete: true });
  });

  for (const [reader, status] of [['memoryStatus', 403], ['waitingQueues', 401], ['businessExits', 403]]) {
    it(`INV-1 a ${status} rejection from the host's ${reader} ends the session like the world's own reads`, async () => {
      const { root, view } = mount({ [reader]: async () => { throw Object.assign(new Error('denied'), { status }); } });
      await waitFor(() => text(root).includes('ログインの状態が変わった'));
      expect(text(root)).not.toContain('alpha');
      expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
    });
  }

  it('INV-2 a successful re-read takes back the earlier 最新ではありません', async () => {
    const surface = createWorldSurface();
    const first = mount({ surface });
    await waitFor(() => text(first.root).includes('事業1件'));
    first.view.dispose();
    const second = mount({ surface, reads: [{ status: 502, body: { error: 'bad gateway' } }, BUSINESSES('alpha')] });
    await waitFor(() => text(second.root).includes('最新ではありません'));
    second.view.detach();
    second.view.attach();
    await waitFor(() => surface.read().state === 'ready');
    await settle();
    expect(text(second.root)).not.toContain('最新ではありません');
    expect(text(second.root)).not.toContain('新しい内容があります');
  });

  for (const [inv, what] of [
    ['INV-5', 'no permission, adoption or deletion to confirm'],
    ['INV-6', 'no pending overlay over the canonical records'],
    ['INV-7', 'no write to roll back'],
    ['INV-8', 'no write to race with a read'],
  ]) {
    it(`${inv} 該当操作なし: the world never writes, so there is ${what}`, async () => {
      const { root, calls } = mount();
      await waitFor(() => text(root).includes('事業1件'));
      expect(calls.length).toBeGreaterThan(0);
      expect(calls.every((call) => call.method === 'GET')).toBe(true);
    });
  }
});
