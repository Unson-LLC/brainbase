import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createGraphOntologyView, createGraphOntologySurface } from '../../ui/graph-ontology-view.js';
import { createGraphRegistryView, createGraphRegistrySurface } from '../../ui/graph-registry-view.js';
import { createOwnObjectivesView, createOwnShareSurface, createOwnShareView } from '../../ui/graph-own-share.js';
import { SURFACE_INVALIDATION_CHANNEL } from '../../ui/surface-cache.js';
import { writeGraphV2 } from '../graph-web-fixture.js';
import {
  buttonsNamed,
  collectText,
  control,
  FakeDocument,
  FakeElement,
  findAll,
  jsonResponse,
  section,
  startGraphApi,
  submit,
  TOKEN,
  type,
  visibleText,
  waitFor,
} from './graph-ui-harness.mjs';

/*
 * Shape C W2-8: 情報の種類とつながり方, 持ち込んだ記録・目的 and 情報と関係 read
 * through ui/surface-cache.js and correct through ui/optimistic-action.js
 * (confirmed_only).  One named test per invariant (INV-1〜8); an invariant with
 * no operation on a screen is fixed as 該当操作なし.
 */

const ORG_SCOPE = Object.freeze({ orgId: 'org-a', personId: 'person-1', sessionEpoch: 'epoch-7' });
const ONTOLOGY = (version) => ({ status: 'ok', ontology: { id: 'ontology-1', version, upToDate: true }, entityTypes: [{ id: 'person', count: 2 }], relations: [] });
const entity = (id, name) => ({ id, type: 'person', name, digest: `sha256:${id}`, aliases: [] });
const SEARCH = (...names) => ({ status: 'ok', results: names.map((name, index) => entity(`person-${index}`, name)), total: names.length, absenceConfirmed: true, query: { asOf: '2026-09-20T03:00:00.000Z' } });
const HANDOVER = { graphId: 'snapshot-1', projectCode: 'project-a', digest: 'sha256:fixture', createdAt: '2026-09-27T01:00:00.000Z' };
const OWN_SEARCH = (...names) => ({ ...SEARCH(...names), handover: HANDOVER, source: { authority: 'owner_private' } });
const OBJECTIVES = (meaning) => ({ status: 'ok', handover: HANDOVER, absenceConfirmed: true, objectives: [{ id: 'objective-1', meaning, criteria: [], beneficiaries: [], adoptionState: 'approved' }] });

/** Every read waits until the test answers it, in any order. */
function scripted() {
  const calls = [];
  const waiting = [];
  const fetcher = (path, init = {}) => {
    calls.push({ path, method: init.method ?? 'GET', headers: init.headers ?? {} });
    return new Promise((resolve, reject) => waiting.push({ path, resolve, reject }));
  };
  function take(match, last = false) {
    const index = last ? waiting.findLastIndex((item) => item.path.includes(match)) : waiting.findIndex((item) => item.path.includes(match));
    if (index < 0) throw new Error(`no read waiting for ${match}: ${waiting.map((item) => item.path).join(', ')}`);
    return waiting.splice(index, 1)[0];
  }
  return {
    fetcher,
    calls,
    waiting: () => waiting.map((item) => item.path),
    answer: async (match, status, body) => { take(match).resolve(jsonResponse(status, body)); await settle(); },
    /** Answers the newest read waiting for `match` (an older one stays waiting). */
    answerLast: async (match, status, body) => { take(match, true).resolve(jsonResponse(status, body)); await settle(); },
  };
}

async function settle() {
  for (let index = 0; index < 5; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A window another tab talks to through the storage event (the BroadcastChannel fallback). */
function fakeWindow() {
  const listeners = new Map();
  const store = new Map();
  return {
    addEventListener(name, callback) { listeners.set(name, [...(listeners.get(name) ?? []), callback]); },
    removeEventListener(name, callback) { listeners.set(name, (listeners.get(name) ?? []).filter((item) => item !== callback)); },
    localStorage: { setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) },
    fromAnotherTab(message) {
      for (const callback of listeners.get('storage') ?? []) callback({ key: SURFACE_INVALIDATION_CHANNEL, newValue: JSON.stringify(message) });
    },
  };
}

const byClass = (node, className) => findAll(node, (item) => String(item.className).split(' ').includes(className));
const skeletons = (root) => byClass(root, 'bb-ws-skeleton');
const staleNotices = (root) => findAll(root, (item) => item.attributes?.['data-surface-state'] === 'stale_error');

describe('情報の種類とつながり方 (graph-ontology-view)', () => {
  function mount(options = {}) {
    const host = scripted();
    const root = new FakeElement('div');
    const view = createGraphOntologyView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, ...options });
    return { host, root, view };
  }

  it('INV-1 reads under the org:person:sessionEpoch scope, and the local host under its personal scope', () => {
    expect(mount().view.surface.scopeKey).toBe('personal:owner:local');
    expect(mount({ scope: ORG_SCOPE }).view.surface.scopeKey).toBe('org-a:person-1:epoch-7');
  });

  it('INV-1 an invalidation from another tab, or a 401 read, clears the definitions at once', async () => {
    const window = fakeWindow();
    const { host, root, view } = mount({ scope: ORG_SCOPE, surfaceWindow: window });
    void view.load();
    await host.answer('/ontology', 200, ONTOLOGY('v1'));
    expect(visibleText(root)).toContain('定義の版 v1');
    window.fromAnotherTab({ type: 'session-invalidated', scopeKey: 'org-a:person-1:epoch-7' });
    expect(visibleText(root)).not.toContain('定義の版 v1');
    expect(visibleText(root)).toContain('ログインの状態が変わった');
    void view.load();
    await host.answer('/ontology', 401, { error: { code: 'unauthorized' } });
    expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(visibleText(root)).toContain('ログインの状態が変わった');
  });

  it('INV-1 a fetcher that rejects with HTTP 401 ends the session as a 401 response does', async () => {
    const { host, view } = mount();
    void view.load();
    await host.answer('/ontology', 200, ONTOLOGY('v1'));
    expect(view.surface.read().state).toBe('ready');
    const rejecting = mount({ surface: view.surface, fetcher: async () => { throw Object.assign(new Error('unauthorized'), { status: 401 }); } });
    await rejecting.view.load();
    expect(view.surface.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(visibleText(rejecting.root)).toContain('ログインの状態が変わった');
    expect(visibleText(rejecting.root)).not.toContain('定義の版 v1');
  });

  it('INV-1 a 401 read answering after destroy() still clears the host-held surface', async () => {
    const surface = createGraphOntologySurface();
    const { host, view } = mount({ surface });
    void view.load();
    await host.answer('/ontology', 200, ONTOLOGY('v1'));
    expect(surface.read().state).toBe('ready');
    const pending = view.load();
    view.destroy();
    await host.answer('/ontology', 401, { error: { code: 'unauthorized' } });
    await pending;
    expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
    surface.dispose();
  });

  it('INV-2 a failed re-read keeps the definitions but says they are not the latest, until a re-read succeeds', async () => {
    const { host, root, view } = mount();
    void view.load();
    await host.answer('/ontology', 200, ONTOLOGY('v1'));
    void view.load();
    await host.answer('/ontology', 502, { error: { message: 'Read failed' } });
    expect(view.surface.read().state).toBe('stale_error');
    expect(visibleText(root)).toContain('定義の版 v1');
    expect(staleNotices(root)).toHaveLength(1);
    void view.load();
    // The warning stays through the retry (revalidating).
    expect(staleNotices(root)).toHaveLength(1);
    await host.answer('/ontology', 200, ONTOLOGY('v2'));
    expect(staleNotices(root)).toHaveLength(0);
    expect(visibleText(root)).toContain('定義の版 v2');
  });

  it('INV-3 該当操作なし: the definitions arrive as one complete answer, and a partial snapshot is never drawn', async () => {
    const surface = createGraphOntologySurface();
    const { host, root, view } = mount({ surface });
    void view.load();
    expect(surface.accept(surface.read().requestGen, { data: { state: 'ok', payload: ONTOLOGY('partial') }, isComplete: false })).toBe(true);
    expect(visibleText(root)).not.toContain('partial');
    expect(skeletons(root)).toHaveLength(1);
    await host.answer('/ontology', 200, ONTOLOGY('v1'));
    expect(surface.read()).toMatchObject({ state: 'ready', isComplete: true });
  });

  it('INV-4 the first read shows the common skeleton; an older read answering last, or after detach, is dropped; attach shows the cache at once', async () => {
    const { host, root, view } = mount();
    void view.load();
    expect(skeletons(root)).toHaveLength(1);
    expect(skeletons(root)[0].attributes['aria-busy']).toBe('true');
    void view.load();
    await host.answerLast('/ontology', 200, ONTOLOGY('newest'));
    await host.answer('/ontology', 200, ONTOLOGY('older'));
    expect(visibleText(root)).toContain('定義の版 newest');
    void view.load();
    view.detach();
    expect(root.children).toEqual([]);
    await host.answer('/ontology', 200, ONTOLOGY('late'));
    expect(root.children).toEqual([]);
    view.attach();
    expect(visibleText(root)).toContain('定義の版 newest');
    expect(host.waiting()).toHaveLength(1);
    view.destroy();
  });

  it('INV-5 該当操作なし: the screen only reads; it never sends a write', async () => {
    const { host, view } = mount({ canCorrect: true });
    void view.load();
    await host.answer('/ontology', 200, ONTOLOGY('v1'));
    expect(host.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(view.lastWrite).toBeUndefined();
  });

  for (const [inv, what] of [['INV-6', 'no pending overlay over the canonical definitions'], ['INV-7', 'no write to roll back'], ['INV-8', 'no write to race with a read']]) {
    it(`${inv} 該当操作なし: the definitions are read only, so there is ${what}`, async () => {
      const { host, view } = mount({ canCorrect: true });
      void view.load();
      await host.answer('/ontology', 200, ONTOLOGY('v1'));
      expect(Object.keys(view)).not.toContain('correction');
      expect(host.calls.map((call) => call.method)).toEqual(['GET']);
    });
  }
});

describe('持ち込んだ記録・目的 (graph-own-share)', () => {
  it('INV-1 a 403 read ends the session: the records and an open record go, with the reason', async () => {
    const host = scripted();
    const doc = new FakeDocument();
    const root = new FakeElement('div');
    const view = createOwnShareView({ root, document: doc, fetcher: host.fetcher, autoLoad: false, scope: ORG_SCOPE });
    expect(view.surface.scopeKey).toBe('org-a:person-1:epoch-7');
    void view.search('');
    await host.answer('/search', 200, OWN_SEARCH('田中'));
    expect(visibleText(root)).toContain('田中');
    void view.search('');
    await host.answer('/search', 403, { error: { code: 'forbidden' } });
    expect(visibleText(root)).not.toContain('田中');
    expect(visibleText(root)).toContain('ログインの状態が変わった');
    expect(view.state.detail).toBe(null);
  });

  it('INV-1 a fetcher that rejects with HTTP 403 ends the session as a 403 response does', async () => {
    const surface = createOwnShareSurface();
    const host = scripted();
    const first = createOwnShareView({ root: new FakeElement('div'), document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
    void first.search('');
    await host.answer('/search', 200, OWN_SEARCH('田中'));
    expect(surface.read().state).toBe('ready');
    const root = new FakeElement('div');
    const second = createOwnShareView({ root, document: new FakeDocument(), fetcher: async () => { throw Object.assign(new Error('forbidden'), { status: 403 }); }, autoLoad: false, surface });
    await second.search('');
    expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(visibleText(root)).not.toContain('田中');
    expect(visibleText(root)).toContain('ログインの状態が変わった');
  });

  it('INV-1 a 403 on a record clears the cached records, so a revisit before the next answer shows none', async () => {
    const surface = createOwnShareSurface();
    const root = new FakeElement('div');
    const options = { root, document: new FakeDocument(), surface, autoLoad: false,
      fetcher: async (path) => (path.includes('/search') ? jsonResponse(200, OWN_SEARCH('田中')) : jsonResponse(403, { error: { code: 'forbidden' } })) };
    const view = createOwnShareView(options);
    await view.search('');
    expect(visibleText(root)).toContain('田中');
    await view.openEntity('person-0');
    expect(view.state.detail).toBe(null);
    expect(surface.read().state).toBe('empty');
    expect(visibleText(root)).not.toContain('田中');
    expect(visibleText(root)).toContain('ログインの状態が変わった');
    view.destroy();
    createOwnShareView({ ...options, autoLoad: true, fetcher: () => new Promise(() => {}) });
    expect(visibleText(root)).not.toContain('田中');
    expect(surface.read().state).not.toBe('ready');
  });

  it('INV-1 an invalidation from another tab clears the objectives', async () => {
    const window = fakeWindow();
    const host = scripted();
    const root = new FakeElement('div');
    const view = createOwnObjectivesView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surfaceWindow: window });
    void view.load();
    await host.answer('/objectives', 200, OBJECTIVES('集中を守る'));
    expect(visibleText(root)).toContain('集中を守る');
    window.fromAnotherTab({ type: 'scope-invalidated', scopeKey: 'personal:owner:local' });
    expect(visibleText(root)).not.toContain('集中を守る');
    expect(visibleText(root)).toContain('表示の範囲が変わった');
  });

  it('INV-1 a 401 search answering after detach(), a newer search, or destroy() still clears the host-held surface', async () => {
    // 1. After detach()
    {
      const surface = createOwnShareSurface();
      const host = scripted();
      const root = new FakeElement('div');
      const view = createOwnShareView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
      void view.search('');
      await host.answer('/search', 200, OWN_SEARCH('田中'));
      const second = view.search('');
      view.detach();
      await host.answer('/search', 401, { error: { code: 'unauthorized' } });
      await second;
      expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
      view.attach({ revalidate: false });
      expect(visibleText(root)).not.toContain('田中');
      expect(visibleText(root)).toContain('ログインの状態が変わった');
      view.destroy();
      surface.dispose();
    }
    // 2. After a newer search started
    {
      const surface = createOwnShareSurface();
      const host = scripted();
      const root = new FakeElement('div');
      const view = createOwnShareView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
      void view.search('');
      await host.answer('/search', 200, OWN_SEARCH('田中'));
      const first = view.search('A');
      const second = view.search('B');
      await host.answer('/search', 401, { error: { code: 'unauthorized' } });
      await first;
      await host.answer('/search', 200, OWN_SEARCH('佐藤'));
      await second;
      expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(visibleText(root)).not.toContain('田中');
      expect(visibleText(root)).not.toContain('佐藤');
      expect(visibleText(root)).toContain('ログインの状態が変わった');
      view.destroy();
      surface.dispose();
    }
    // 3. After destroy() with host-held surface
    {
      const surface = createOwnShareSurface();
      const host = scripted();
      const root = new FakeElement('div');
      const view = createOwnShareView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
      void view.search('');
      await host.answer('/search', 200, OWN_SEARCH('田中'));
      const pending = view.search('');
      view.destroy();
      await host.answer('/search', 403, { error: { code: 'forbidden' } });
      await pending;
      expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
      surface.dispose();
    }
  });

  it('INV-1 a 403 objectives read answering after detach(), a newer read, or destroy() still clears the host-held surface', async () => {
    // 1. After detach()
    {
      const surface = createOwnShareSurface();
      const host = scripted();
      const root = new FakeElement('div');
      const view = createOwnObjectivesView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
      void view.load();
      await host.answer('/objectives', 200, OBJECTIVES('集中を守る'));
      const second = view.load();
      view.detach();
      await host.answer('/objectives', 403, { error: { code: 'forbidden' } });
      await second;
      expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
      view.attach({ revalidate: false });
      expect(visibleText(root)).not.toContain('集中を守る');
      expect(visibleText(root)).toContain('ログインの状態が変わった');
      view.destroy();
      surface.dispose();
    }
    // 2. After a newer read started
    {
      const surface = createOwnShareSurface();
      const host = scripted();
      const root = new FakeElement('div');
      const view = createOwnObjectivesView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
      void view.load();
      await host.answer('/objectives', 200, OBJECTIVES('集中を守る'));
      const first = view.load();
      const second = view.load();
      await host.answer('/objectives', 401, { error: { code: 'unauthorized' } });
      await first;
      await host.answer('/objectives', 200, OBJECTIVES('新しい目的'));
      await second;
      expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(visibleText(root)).not.toContain('集中を守る');
      expect(visibleText(root)).not.toContain('新しい目的');
      expect(visibleText(root)).toContain('ログインの状態が変わった');
      view.destroy();
      surface.dispose();
    }
    // 3. After destroy() with host-held surface
    {
      const surface = createOwnShareSurface();
      const host = scripted();
      const root = new FakeElement('div');
      const view = createOwnObjectivesView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
      void view.load();
      await host.answer('/objectives', 200, OBJECTIVES('集中を守る'));
      const pending = view.load();
      view.destroy();
      await host.answer('/objectives', 403, { error: { code: 'forbidden' } });
      await pending;
      expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
      surface.dispose();
    }
  });

  it('INV-1 a 403 record read answering after destroy() still clears the host-held surface', async () => {
    const surface = createOwnShareSurface();
    const host = scripted();
    const root = new FakeElement('div');
    const view = createOwnShareView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
    void view.search('');
    await host.answer('/search', 200, OWN_SEARCH('田中'));
    const opening = view.openEntity('person-0');
    view.destroy();
    await host.answer('/entities/person-0', 403, { error: { code: 'forbidden' } });
    await opening;
    expect(surface.read()).toMatchObject({ state: 'empty', data: undefined });
    surface.dispose();
  });

  it('INV-2 a failed re-read of the owner\'s snapshot shows the failure and never the old records as the latest', async () => {
    const host = scripted();
    const root = new FakeElement('div');
    const view = createOwnShareView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false });
    void view.search('');
    await host.answer('/search', 200, OWN_SEARCH('田中'));
    void view.search('');
    await host.answer('/search', 502, { error: { message: 'Read failed' } });
    expect(view.surface.read().state).toBe('stale_error');
    expect(view.state.search.state).toBe('error');
    expect(visibleText(root)).not.toContain('田中');
  });

  it('INV-3 該当操作なし: a search answers whole, and a partial snapshot is never drawn as records', async () => {
    const host = scripted();
    const surface = createOwnShareSurface();
    const root = new FakeElement('div');
    const view = createOwnShareView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, surface });
    void view.search('');
    surface.accept(surface.read().requestGen, { data: { applied: '', result: { state: 'ok', payload: OWN_SEARCH('途中') } }, isComplete: false });
    expect(visibleText(root)).not.toContain('途中');
    expect(skeletons(root)).toHaveLength(1);
  });

  it('INV-4 the first read shows the common skeleton; a left screen is not redrawn; a revisit shows the cache at once', async () => {
    const host = scripted();
    const root = new FakeElement('div');
    const view = createOwnObjectivesView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false });
    void view.load();
    expect(skeletons(root)).toHaveLength(1);
    void view.load();
    await host.answerLast('/objectives', 200, OBJECTIVES('新しい'));
    await host.answer('/objectives', 200, OBJECTIVES('古い'));
    expect(visibleText(root)).toContain('新しい');
    void view.load();
    view.detach();
    await host.answer('/objectives', 200, OBJECTIVES('離れた後'));
    expect(root.children).toEqual([]);
    view.attach();
    expect(visibleText(root)).toContain('新しい');
    expect(skeletons(root)).toHaveLength(0);
    view.destroy();
  });

  it('INV-5 該当操作なし: the own section only reads', async () => {
    const host = scripted();
    const view = createOwnShareView({ root: new FakeElement('div'), document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false });
    void view.search('');
    await host.answer('/search', 200, OWN_SEARCH('田中'));
    expect(host.calls.every((call) => call.method === 'GET')).toBe(true);
  });

  for (const [inv, what] of [['INV-6', 'no pending overlay over the snapshot'], ['INV-7', 'no write to roll back'], ['INV-8', 'no write to race with a read']]) {
    it(`${inv} 該当操作なし: the owner's snapshot is read only, so there is ${what}`, async () => {
      const host = scripted();
      const view = createOwnObjectivesView({ root: new FakeElement('div'), document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false });
      void view.load();
      await host.answer('/objectives', 200, OBJECTIVES('集中を守る'));
      expect(Object.keys(view)).not.toContain('correction');
      expect(host.calls.map((call) => call.method)).toEqual(['GET']);
    });
  }
});

describe('情報と関係 (graph-registry-view)', () => {
  function mount(options = {}) {
    const host = scripted();
    const root = new FakeElement('div');
    const view = createGraphRegistryView({ root, document: new FakeDocument(), fetcher: host.fetcher, autoLoad: false, ...options });
    return { host, root, view };
  }
  const names = (root) => findAll(section(root, '検索結果'), (node) => node.tagName === 'BUTTON' && String(node.className).includes('bb-ws-ledger-row'))
    .map((row) => row.children[0].children[0].textContent);

  it('INV-1 a 401 read clears the results and the kinds of the whole scope, and says why', async () => {
    const { host, root, view } = mount({ scope: ORG_SCOPE });
    expect(view.surface.scopeKey).toBe('org-a:person-1:epoch-7');
    void view.load();
    await host.answer('/ontology', 200, ONTOLOGY('v1'));
    await host.answer('/search', 200, SEARCH('田中'));
    expect(names(root)).toEqual(['田中']);
    void view.search();
    await host.answer('/search', 401, { error: { code: 'unauthorized' } });
    expect(view.surface.search.read().state).toBe('empty');
    expect(view.surface.ontology.read().state).toBe('empty');
    expect(visibleText(root)).toContain('ログインの状態が変わった');
    expect(visibleText(root)).not.toContain('田中');
  });

  it('INV-1 a fetcher that rejects with HTTP 403 clears the results and the kinds of the whole scope', async () => {
    const { host, view } = mount();
    void view.load();
    await host.answer('/ontology', 200, ONTOLOGY('v1'));
    await host.answer('/search', 200, SEARCH('田中'));
    expect(view.surface.search.read().state).toBe('ready');
    const rejecting = mount({ surface: view.surface, fetcher: async () => { throw Object.assign(new Error('forbidden'), { status: 403 }); } });
    await rejecting.view.load();
    expect(view.surface.search.read().state).toBe('empty');
    expect(view.surface.ontology.read().state).toBe('empty');
    expect(visibleText(rejecting.root)).toContain('ログインの状態が変わった');
    expect(visibleText(rejecting.root)).not.toContain('田中');
  });

  const nameField = (root) => findAll(root, (node) => node.attributes?.id === 'bb-gr-q')[0];

  it('INV-1 a 401 read that answers mid-conversion clears the results at once, without waiting for the conversion to end', async () => {
    const { host, root, view } = mount();
    void view.search();
    await host.answer('/search', 200, SEARCH('田中'));
    expect(names(root)).toEqual(['田中']);
    void view.search();
    nameField(root).dispatch('compositionstart');
    await host.answer('/search', 401, { error: { code: 'unauthorized' } });
    expect(view.surface.search.read().state).toBe('empty');
    expect(visibleText(root)).not.toContain('田中');
    expect(visibleText(root)).toContain('ログインの状態が変わった');
    view.destroy();
  });

  it('INV-1 an invalidation from another tab mid-conversion clears the results and cancels the search waiting to start', async () => {
    const window = fakeWindow();
    const { host, root, view } = mount({ scope: ORG_SCOPE, surfaceWindow: window, searchDelayMs: 20 });
    void view.search();
    await host.answer('/search', 200, SEARCH('田中'));
    const field = nameField(root);
    field.value = '佐';
    field.dispatch('input');
    field.dispatch('compositionstart');
    const reads = host.calls.length;
    window.fromAnotherTab({ type: 'session-invalidated', scopeKey: 'org-a:person-1:epoch-7' });
    expect(visibleText(root)).not.toContain('田中');
    expect(visibleText(root)).toContain('ログインの状態が変わった');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(host.calls.length).toBe(reads);
    view.destroy();
  });

  it('INV-1 a 403 on a record read answering after detach(), closing, switching records, or destroy() still clears the held caches', async () => {
    // 1. After detach()
    {
      const surface = createGraphRegistrySurface();
      const { host, root, view } = mount({ surface });
      void view.load();
      await host.answer('/ontology', 200, ONTOLOGY('v1'));
      await host.answer('/search', 200, SEARCH('PRIVATE-RECORD'));
      const opening = view.openEntity('person-0');
      view.detach();
      await host.answer('/entities/person-0', 403, { error: { code: 'forbidden' } });
      await opening;
      expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(surface.ontology.read()).toMatchObject({ state: 'empty', data: undefined });
      view.attach({ revalidate: false });
      expect(visibleText(root)).not.toContain('PRIVATE-RECORD');
      expect(visibleText(root)).toContain('ログインの状態が変わった');
      view.destroy();
      surface.dispose();
    }
    // 2. After closing or switching to another record
    {
      const surface = createGraphRegistrySurface();
      const { host, root, view } = mount({ surface });
      void view.load();
      await host.answer('/ontology', 200, ONTOLOGY('v1'));
      await host.answer('/search', 200, SEARCH('PRIVATE-RECORD', 'OTHER-RECORD'));
      const first = view.openEntity('person-0');
      const second = view.openEntity('person-1');
      await host.answer('/entities/person-0', 401, { error: { code: 'unauthorized' } });
      await first;
      await host.answer('/entities/person-1', 200, { status: 'ok', entity: entity('person-1', 'OTHER-RECORD'), outgoing: [], incoming: [], history: [], issues: [] });
      await second;
      expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(surface.ontology.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(visibleText(root)).not.toContain('PRIVATE-RECORD');
      expect(visibleText(root)).toContain('ログインの状態が変わった');
      view.destroy();
      surface.dispose();
    }
    // 3. After destroy() with host-held surface
    {
      const surface = createGraphRegistrySurface();
      const { host, view } = mount({ surface });
      void view.load();
      await host.answer('/ontology', 200, ONTOLOGY('v1'));
      await host.answer('/search', 200, SEARCH('PRIVATE-RECORD'));
      const opening = view.openEntity('person-0');
      view.destroy();
      await host.answer('/entities/person-0', 403, { error: { code: 'forbidden' } });
      await opening;
      expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(surface.ontology.read()).toMatchObject({ state: 'empty', data: undefined });
      surface.dispose();
    }
  });

  it('INV-1 an older search, refresh, or ontology read answering with 401/403 after a newer search or destroy() still clears the held caches', async () => {
    // 1. Older search answering 401 after newer search started
    {
      const surface = createGraphRegistrySurface();
      const { host, root, view } = mount({ surface });
      void view.load();
      await host.answer('/ontology', 200, ONTOLOGY('v1'));
      await host.answer('/search', 200, SEARCH('PRIVATE-RECORD'));
      view.state.query.q = 'A';
      const first = view.search();
      view.state.query.q = 'B';
      const second = view.search();
      await host.answer('q=A', 401, { error: { code: 'unauthorized' } });
      await first;
      await host.answer('q=B', 200, SEARCH('LATE-RECORD'));
      await second;
      expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(surface.ontology.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(visibleText(root)).not.toContain('PRIVATE-RECORD');
      expect(visibleText(root)).not.toContain('LATE-RECORD');
      expect(visibleText(root)).toContain('ログインの状態が変わった');
      view.destroy();
      surface.dispose();
    }
    // 2. Refresh answering 403 after destroy()
    {
      const surface = createGraphRegistrySurface();
      const { host, view } = mount({ surface });
      void view.load();
      await host.answer('/ontology', 200, ONTOLOGY('v1'));
      await host.answer('/search', 200, SEARCH('PRIVATE-RECORD'));
      const refreshing = view.refreshResults();
      view.destroy();
      await host.answer('/search', 403, { error: { code: 'forbidden' } });
      await refreshing;
      expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(surface.ontology.read()).toMatchObject({ state: 'empty', data: undefined });
      surface.dispose();
    }
    // 3. Ontology read answering 401 after destroy()
    {
      const surface = createGraphRegistrySurface();
      const { host, view } = mount({ surface });
      void view.load();
      await host.answer('/ontology', 200, ONTOLOGY('v1'));
      await host.answer('/search', 200, SEARCH('PRIVATE-RECORD'));
      const loading = view.loadOntology({ keep: true });
      view.destroy();
      await host.answer('/ontology', 401, { error: { code: 'unauthorized' } });
      await loading;
      expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(surface.ontology.read()).toMatchObject({ state: 'empty', data: undefined });
      surface.dispose();
    }
  });

  it('INV-2 a failed re-read of the same search keeps the results as not the latest; another search shows its failure', async () => {
    const { host, root, view } = mount();
    void view.search();
    await host.answer('/search', 200, SEARCH('田中'));
    void view.refreshResults();
    await host.answer('/search', 502, { error: { message: 'Read failed' } });
    expect(names(root)).toEqual(['田中']);
    expect(staleNotices(root)).toHaveLength(1);
    void view.refreshResults();
    await host.answer('/search', 200, SEARCH('田中', '佐藤'));
    expect(staleNotices(root)).toHaveLength(0);
    view.state.query.q = '鈴木';
    void view.search();
    await host.answer('q=%E9%88%B4%E6%9C%A8', 502, { error: { message: 'Read failed' } });
    expect(names(root)).toEqual([]);
    expect(staleNotices(root)).toHaveLength(0);
    expect(visibleText(root)).toContain('Read failed');
  });

  it('INV-3 該当操作なし: a search answers whole, and a partial snapshot is never drawn as the results', async () => {
    const surface = createGraphRegistrySurface();
    const { root, view } = mount({ surface });
    void view.search();
    surface.search.accept(surface.search.read().requestGen, { data: { applied: view.state.applied, result: { state: 'ok', payload: SEARCH('途中') } }, isComplete: false });
    expect(visibleText(root)).not.toContain('途中');
    expect(skeletons(root)).toHaveLength(1);
  });

  it('INV-4 the first read shows the common skeleton; a left screen is not redrawn; a revisit shows the cache at once', async () => {
    const { host, root, view } = mount();
    void view.search();
    expect(skeletons(section(root, '検索結果'))).toHaveLength(1);
    await host.answer('/search', 200, SEARCH('田中'));
    void view.refreshResults();
    view.detach();
    expect(root.children).toEqual([]);
    await host.answer('/search', 200, SEARCH('離れた後'));
    expect(root.children).toEqual([]);
    view.attach({ revalidate: false });
    expect(names(root)).toEqual(['田中']);
    view.destroy();
  });
});

describe('情報と関係: corrections through optimistic-action (graph-registry-view)', () => {
  let directory;
  let dataDir;
  let api;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'brainbase-graph-surface-inv-'));
    dataDir = join(directory, 'personal-os');
    await writeGraphV2(dataDir);
    api = await startGraphApi(dataDir);
  });

  afterEach(async () => {
    await api?.close();
    await rm(directory, { recursive: true, force: true });
  });

  async function openForm(fetcher = api.fetcher) {
    const root = new FakeElement('div');
    const view = createGraphRegistryView({ root, document: new FakeDocument(), fetcher, token: TOKEN, autoLoad: false });
    await view.load();
    await view.openEntity('person-tanaka');
    buttonsNamed(root, 'この記録を編集')[0].dispatch('click');
    type(root, 'aliases', 'Tanaka、タナカ');
    type(root, 'reason', '読みを別名に加える。');
    return { root, view };
  }

  it('INV-5 every correction is confirmed_only with an Idempotency-Key, and nothing shows as saved before the host answers', async () => {
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const { root, view } = await openForm(async (path, init) => {
      if (init?.method === 'POST') await held;
      return api.fetcher(path, init);
    });
    const saving = submit(root);
    await settle();
    expect(view.lastWrite).toMatchObject({ state: 'pending', mode: 'confirmed_only', pendingOverlay: undefined });
    expect(visibleText(root)).not.toContain('次にMCPの search');
    release();
    await saving;
    await waitFor(() => view.lastWrite?.state === 'confirmed');
    const [post] = api.posts();
    expect(post.headers['Idempotency-Key']).toBe(view.lastWrite.idempotencyKey);
    expect(post.method).toBe('POST');
  });

  it('INV-6 a correction never rewrites the canonical records: what is shown after it is the host read-back', async () => {
    const { root, view } = await openForm();
    const before = view.surface.search.read().data;
    const digestBefore = view.state.detail.payload.entity.digest;
    await submit(root);
    await waitFor(() => view.lastWrite?.state === 'confirmed');
    await waitFor(() => view.state.detail.payload.entity.aliases.includes('タナカ'));
    // The digest shown is the one the host read back, never one made in the browser.
    expect(view.state.detail.payload.entity.digest).not.toBe(digestBefore);
    const searched = await api.fetcher('/api/graph/entities/person-tanaka').then((response) => response.json());
    expect(view.state.detail.payload.entity.digest).toBe(searched.entity.digest);
    expect(before.result.payload.results.find((item) => item.id === 'person-tanaka').aliases).toEqual(['Tanaka']);
  });

  it('INV-7 a refusal leaves the last confirmed records, with nothing to roll back', async () => {
    const { root, view } = await openForm(async (path, init) => init?.method === 'POST'
      ? jsonResponse(400, { error: { code: 'invalid_correction', message: '直せない内容です' } })
      : api.fetcher(path, init));
    const before = view.state.detail.payload.entity;
    await submit(root);
    await waitFor(() => view.lastWrite?.state === 'rolled_back');
    expect(view.state.detail.payload.entity).toBe(before);
    expect(view.lastWrite.pendingOverlay).toBeUndefined();
    expect(visibleText(root)).toContain('直せない内容です');
  });

  for (const [answer, respond] of [
    ['a refusal', async () => jsonResponse(400, { error: { code: 'invalid_correction', message: '直せない内容です' } })],
    ['an unknown answer', async () => { throw new Error('connection reset'); }],
  ]) {
    it(`INV-1 a correction sent before the session ended reads nothing back when ${answer} arrives after it`, async () => {
      let releasePost;
      const postHeld = new Promise((resolve) => { releasePost = resolve; });
      let releaseSearch;
      let holdSearch = false;
      let readsAfterInvalidation = 0;
      let invalidated = false;
      const { root, view } = await openForm(async (path, init) => {
        if (init?.method === 'POST') {
          await postHeld;
          return respond();
        }
        if (invalidated) readsAfterInvalidation += 1;
        if (holdSearch && path.startsWith('/api/graph/search')) {
          holdSearch = false;
          await new Promise((resolve) => { releaseSearch = resolve; });
        }
        return api.fetcher(path, init);
      });
      holdSearch = true;
      void view.refreshResults();
      const saving = submit(root);
      await settle();
      expect(view.lastWrite?.state).toBe('pending');
      view.surface.search.invalidate({ type: 'session-invalidated' });
      view.surface.ontology.invalidate({ type: 'session-invalidated' });
      invalidated = true;
      expect(visibleText(root)).not.toContain('田中');
      releaseSearch();
      await settle();
      releasePost();
      await saving;
      await settle();
      expect(readsAfterInvalidation).toBe(0);
      expect(view.lastWrite?.state).toBe('canceled');
      expect(view.surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(visibleText(root)).toContain('ログインの状態が変わった');
      expect(visibleText(root)).not.toContain('田中');
    });
  }

  it('INV-1 a 403 on the counterpart candidates of 関係を加える ends the session: a revisit draws nothing from the cache', async () => {
    const surface = createGraphRegistrySurface(undefined, { window: fakeWindow() });
    const fetcher = async (path, init) => (path.includes('limit=100')
      ? jsonResponse(403, { error: { code: 'forbidden', message: 'candidate read denied' } })
      : api.fetcher(path, init));
    const root = new FakeElement('div');
    const view = createGraphRegistryView({ root, document: new FakeDocument(), fetcher, token: TOKEN, autoLoad: false, surface });
    await view.load();
    await view.openEntity('person-tanaka');
    expect(surface.search.read().state).toBe('ready');
    view.correction.openCreate(view.state.detail.payload.entity);
    await settle();
    expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(visibleText(root)).toContain('ログインの状態が変わった');
    view.destroy();
    root.replaceChildren();
    const held = new Promise(() => {});
    const revisited = createGraphRegistryView({ root, document: new FakeDocument(), fetcher: () => held, token: TOKEN, surface });
    await settle();
    expect(visibleText(root)).not.toContain('田中');
    expect(revisited.state.search.state).toBe('loading');
    revisited.destroy();
    surface.dispose();
  });

  it('INV-1 a correction POST whose fetcher rejects with HTTP 403 ends the session and clears the held caches', async () => {
    const surface = createGraphRegistrySurface();
    const root = new FakeElement('div');
    const view = createGraphRegistryView({
      root,
      document: new FakeDocument(),
      token: TOKEN,
      autoLoad: false,
      surface,
      fetcher: async (path, init) => {
        if (init?.method === 'POST') throw Object.assign(new Error('forbidden'), { status: 403 });
        return api.fetcher(path, init);
      },
    });
    await view.load();
    await view.openEntity('person-tanaka');
    buttonsNamed(root, 'この記録を編集')[0].dispatch('click');
    type(root, 'aliases', 'Tanaka、タナカ');
    type(root, 'reason', '読みを別名に加える。');
    await submit(root);
    await settle();
    expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(surface.ontology.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(visibleText(root)).not.toContain('田中');
    expect(visibleText(root)).toContain('ログインの状態が変わった');
    view.destroy();
    root.replaceChildren();
    const revisited = createGraphRegistryView({ root, document: new FakeDocument(), fetcher: () => new Promise(() => {}), token: TOKEN, autoLoad: false, surface });
    await settle();
    expect(visibleText(root)).not.toContain('田中');
    expect(revisited.state.search.state).toBe('loading');
    revisited.destroy();
    surface.dispose();
  });

  it('INV-1 a correction POST answering with 403 after destroy() still clears the host-held caches', async () => {
    const surface = createGraphRegistrySurface();
    const root = new FakeElement('div');
    let releasePost;
    const postGate = new Promise((resolve) => { releasePost = resolve; });
    const view = createGraphRegistryView({
      root,
      document: new FakeDocument(),
      token: TOKEN,
      autoLoad: false,
      surface,
      fetcher: async (path, init) => {
        if (init?.method === 'POST') {
          await postGate;
          return jsonResponse(403, { error: { code: 'forbidden', message: 'forbidden' } });
        }
        return api.fetcher(path, init);
      },
    });
    await view.load();
    await view.openEntity('person-tanaka');
    buttonsNamed(root, 'この記録を編集')[0].dispatch('click');
    type(root, 'aliases', 'Tanaka、タナカ');
    type(root, 'reason', '読みを別名に加える。');
    const saving = submit(root);
    await settle();
    view.destroy();
    releasePost();
    await saving;
    await settle();
    expect(surface.search.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(surface.ontology.read()).toMatchObject({ state: 'empty', data: undefined });
    surface.dispose();
  });

  it('INV-8 a search that left before a correction is dropped and read again; an unknown answer reconciles instead of rolling back', async () => {
    let holdSearch = false;
    let answerHeld;
    const { root, view } = await openForm(async (path, init) => {
      if (init?.method === 'POST') throw new Error('connection reset');
      if (holdSearch && path.startsWith('/api/graph/search')) {
        holdSearch = false;
        await new Promise((resolve) => { answerHeld = resolve; });
        return jsonResponse(200, SEARCH('古い読み込み'));
      }
      return api.fetcher(path, init);
    });
    holdSearch = true;
    void view.refreshResults();
    await settle();
    expect(view.surface.search.read().state).toBe('revalidating');
    await submit(root);
    await waitFor(() => view.lastWrite?.state === 'reconciling_unknown');
    answerHeld();
    await settle();
    expect(collectText(root)).not.toContain('古い読み込み');
    expect(view.state.search.payload.results.some((item) => item.name === '古い読み込み')).toBe(false);
    expect(visibleText(root)).toContain('保存されたかはまだ確定していません');
    expect(control(root, 'aliases').value).toBe('Tanaka、タナカ');
  });
});
