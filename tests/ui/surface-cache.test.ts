import { describe, expect, it } from 'vitest';

import {
  SURFACE_INVALIDATION_CHANNEL,
  SURFACE_INVALIDATION_TYPES,
  createSurfaceCache,
  surfaceScopeKey,
} from '../../ui/surface-cache.js';

// Ported from brainbase-organization tests/unit/surface-cache.test.mjs
// (d526ff42fc9f1b1e426bf61d0f46f47f548a2c04). Test names start with the INV-n
// they prove; INV-1..8 follow docs/formal/SwrOptimisticSurface.tla (org#1780).

const scope = { orgId: 'org-a', personId: 'person-a', sessionEpoch: 'epoch-a' };

type Tab = EventTarget & {
  BroadcastChannel?: unknown;
  localStorage: { setItem(key: string, value: string): void; removeItem(key: string): void };
};

function createTabs(useBroadcast: boolean) {
  const tabs: Tab[] = [];
  const channels: Channel[] = [];
  const posted: unknown[] = [];
  const stored: string[] = [];

  class Channel extends EventTarget {
    name: string;

    constructor(name: string) {
      super();
      this.name = name;
      channels.push(this);
    }

    closed = false;

    postMessage(data: unknown) {
      // As in browsers, a closed channel refuses to send.
      if (this.closed) throw new DOMException('BroadcastChannel is closed.', 'InvalidStateError');
      posted.push({ name: this.name, data });
      for (const peer of channels) {
        if (peer !== this && peer.name === this.name) {
          peer.dispatchEvent(new MessageEvent('message', { data }));
        }
      }
    }

    close() {
      this.closed = true;
      channels.splice(channels.indexOf(this), 1);
    }
  }

  const newTab = (): Tab => {
    const tab = new EventTarget() as Tab;
    tabs.push(tab);
    if (useBroadcast) tab.BroadcastChannel = Channel;
    function deliver(key: string, newValue: string | null) {
      if (newValue) stored.push(`${key}=${newValue}`);
      for (const peer of tabs.filter((item) => item !== tab)) {
        peer.dispatchEvent(Object.assign(new Event('storage'), { key, newValue }));
      }
    }
    tab.localStorage = {
      setItem: deliver,
      removeItem: (key) => deliver(key, null),
    };
    return tab;
  };
  return { newTab, posted, stored };
}

describe('ui/surface-cache', () => {
  for (const useBroadcast of [true, false]) {
    const via = useBroadcast ? 'BroadcastChannel' : 'storage';
    it(`INV-1 isolates scoped snapshots and clears only matching tabs via ${via}`, () => {
      const { newTab } = createTabs(useBroadcast);
      const makeCache = (input: typeof scope | Record<string, unknown>) =>
        createSurfaceCache(input, { window: newTab() });
      const source = makeCache(scope);
      const matching = makeCache(scope);
      const isolated = [
        makeCache({ ...scope, orgId: 'org-b' }),
        makeCache({ ...scope, orgId: null }),
        makeCache({ ...scope, personId: 'person-b' }),
        makeCache({ ...scope, sessionEpoch: 'epoch-b' }),
      ];

      for (const cache of [source, ...isolated]) {
        cache.accept(cache.begin(), { data: cache.scopeKey, isComplete: true });
      }
      expect(matching.read().state).toBe('empty');
      const request = matching.begin();
      matching.accept(request, { data: 'partial', isComplete: false });
      source.invalidate();
      for (const cache of [source, matching]) {
        expect(cache.read().state).toBe('empty');
        expect(cache.read().data).toBeUndefined();
      }
      expect(matching.accept(request, { data: 'late', isComplete: true })).toBe(false);
      for (const cache of isolated) expect(cache.read().data).toBe(cache.scopeKey);
      matching.accept(matching.begin(), { data: 'new', isComplete: true });
      source.invalidate();
      expect(matching.read().state).toBe('empty');

      for (const cache of [source, matching, ...isolated]) cache.dispose();
    });

    it(`INV-1 sends sign-out as session-invalidated on the one shared key via ${via}`, () => {
      const { newTab, posted, stored } = createTabs(useBroadcast);
      const source = createSurfaceCache(scope, { window: newTab() });
      const other = createSurfaceCache(scope, { window: newTab() });
      const reasons: unknown[] = [];
      other.onInvalidate((event: unknown) => reasons.push(event));
      other.accept(other.begin(), { data: ['kept'], isComplete: true });

      source.invalidate({ type: 'session-invalidated' });

      expect(other.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(reasons).toEqual([{ type: 'session-invalidated' }]);
      const message = { type: 'session-invalidated', scopeKey: 'org-a:person-a:epoch-a' };
      if (useBroadcast) {
        expect(posted).toEqual([{ name: SURFACE_INVALIDATION_CHANNEL, data: message }]);
        expect(stored).toEqual([]);
      } else {
        expect(posted).toEqual([]);
        expect(stored).toEqual([`${SURFACE_INVALIDATION_CHANNEL}=${JSON.stringify(message)}`]);
      }
      source.dispose();
      other.dispose();
    });
  }

  for (const useBroadcast of [true, false]) {
    const via = useBroadcast ? 'BroadcastChannel' : 'storage';
    it(`INV-1 tells other tabs even when a listener disposes the invalidated cache via ${via}`, () => {
      const { newTab } = createTabs(useBroadcast);
      const source = createSurfaceCache(scope, { window: newTab() });
      const other = createSurfaceCache(scope, { window: newTab() });
      other.accept(other.begin(), { data: ['kept'], isComplete: true });
      // A screen that owns its cache tears down (and disposes it) when it is invalidated.
      source.onInvalidate(() => source.dispose());

      expect(() => source.invalidate({ type: 'session-invalidated' })).not.toThrow();

      expect(source.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(other.read()).toMatchObject({ state: 'empty', data: undefined });
      other.dispose();
    });
  }

  it('INV-1 storage fallback also clears other surfaces in the same document that sent the signal', () => {
    // A browser never fires the storage event in the document that wrote the value.
    const tab = Object.assign(new EventTarget(), {
      localStorage: { setItem() {}, removeItem() {} },
    }) as Tab;
    const source = createSurfaceCache(scope, { window: tab });
    const peer = createSurfaceCache(scope, { window: tab });
    const otherScope = createSurfaceCache({ ...scope, orgId: 'org-b' }, { window: tab });
    const reasons: unknown[] = [];
    peer.onInvalidate((event: unknown) => reasons.push(event));
    peer.accept(peer.begin(), { data: ['private'], isComplete: true });
    otherScope.accept(otherScope.begin(), { data: ['kept'], isComplete: true });

    expect(source.fail(source.begin(), { status: 401 })).toBe(true);

    expect(source.read().state).toBe('empty');
    expect(peer.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(reasons).toEqual([{ type: 'session-invalidated' }]);
    expect(otherScope.read()).toMatchObject({ state: 'ready', data: ['kept'] });

    // A disposed cache no longer receives same-document signals.
    peer.dispose();
    otherScope.dispose();
    const late = createSurfaceCache(scope, { window: tab });
    late.accept(late.begin(), { data: ['again'], isComplete: true });
    source.invalidate();
    expect(late.read().state).toBe('empty');
    source.dispose();
    late.dispose();
  });

  it('INV-1 a throwing subscriber does not stop same-document delivery or the storage signal', () => {
    const stored: string[] = [];
    const reported: unknown[] = [];
    const tab = Object.assign(new EventTarget(), {
      localStorage: { setItem(key: string, value: string) { stored.push(`${key}=${value}`); }, removeItem() {} },
      reportError: (error: unknown) => reported.push(error),
    }) as Tab;
    const source = createSurfaceCache(scope, { window: tab });
    const peer = createSurfaceCache(scope, { window: tab });
    const third = createSurfaceCache(scope, { window: tab });
    for (const cache of [source, peer, third]) cache.accept(cache.begin(), { data: ['private'], isComplete: true });
    const renderError = new Error('render error');
    const listenerError = new Error('listener error');
    peer.attach(({ state }: { state: string }) => { if (state === 'empty') throw renderError; });
    peer.onInvalidate(() => { throw listenerError; });
    const reasons: unknown[] = [];
    peer.onInvalidate((event: unknown) => reasons.push(event));
    source.attach(({ state }: { state: string }) => { if (state === 'empty') throw renderError; });

    expect(source.fail(source.begin(), { status: 401 })).toBe(true);

    expect(source.read().state).toBe('empty');
    expect(peer.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(third.read()).toMatchObject({ state: 'empty', data: undefined });
    expect(reasons).toEqual([{ type: 'session-invalidated' }]);
    expect(stored).toEqual([
      `${SURFACE_INVALIDATION_CHANNEL}=${JSON.stringify({ type: 'session-invalidated', scopeKey: source.scopeKey })}`,
    ]);
    expect(reported).toEqual([renderError, listenerError, renderError]);
    for (const cache of [source, peer, third]) cache.dispose();
  });

  it('INV-4 isolates a throwing initial attach notification and keeps the subscriber attached', () => {
    const reported: unknown[] = [];
    const tab = Object.assign(new EventTarget(), { reportError: (error: unknown) => reported.push(error) }) as Tab;
    const cache = createSurfaceCache(scope, { window: tab });
    const initialError = new Error('initial render failed');
    const seen: string[] = [];
    let first = true;
    expect(() => cache.attach(({ state }: { state: string }) => {
      seen.push(state);
      if (first) { first = false; throw initialError; }
    })).not.toThrow();
    expect(reported).toEqual([initialError]);

    cache.accept(cache.begin(), { data: ['x'], isComplete: true });
    expect(seen).toEqual(['empty', 'loading_initial', 'ready']);
    cache.detach();
    cache.begin();
    expect(seen).toHaveLength(3);
    cache.dispose();
  });

  it('INV-1 uses one channel name and clears on untyped (org Wave 1) and typed messages alike', () => {
    expect(SURFACE_INVALIDATION_CHANNEL).toBe('brainbase:surface-cache:invalidate');
    expect(SURFACE_INVALIDATION_TYPES).toEqual(['scope-invalidated', 'session-invalidated']);
    const tab = new EventTarget() as Tab;
    const cache = createSurfaceCache(scope, { window: tab });
    const reasons: unknown[] = [];
    const fire = (newValue: string) => {
      cache.onInvalidate((event: unknown) => reasons.push(event));
      cache.accept(cache.begin(), { data: 'x', isComplete: true });
      tab.dispatchEvent(Object.assign(new Event('storage'), { key: SURFACE_INVALIDATION_CHANNEL, newValue }));
      return cache.read().state;
    };
    expect(fire(JSON.stringify({ scopeKey: cache.scopeKey }))).toBe('empty');
    expect(fire(JSON.stringify({ type: 'session-invalidated', scopeKey: cache.scopeKey }))).toBe('empty');
    expect(fire(JSON.stringify({ type: 'future-kind', scopeKey: cache.scopeKey }))).toBe('empty');
    expect(reasons).toEqual([
      { type: 'scope-invalidated' },
      { type: 'session-invalidated' },
      { type: 'scope-invalidated' },
    ]);
    expect(fire(JSON.stringify({ type: 'session-invalidated', scopeKey: 'org-b:person-a:epoch-a' }))).toBe('ready');
    expect(fire('not json')).toBe('ready');
    expect(() => cache.invalidate({ type: 'logout' })).toThrow(TypeError);
    expect(cache.read().state).toBe('ready');
    cache.dispose();
  });

  it('INV-1 treats HTTP 401 and 403 as a session end that clears the scope', () => {
    for (const status of [401, 403]) {
      const cache = createSurfaceCache(scope);
      const reasons: unknown[] = [];
      cache.onInvalidate((event: unknown) => reasons.push(event));
      cache.accept(cache.begin(), { data: ['secret'], isComplete: true });
      const revision = cache.scopeRevision;
      expect(cache.fail(cache.begin(), { status })).toBe(true);
      expect(cache.read()).toMatchObject({ state: 'empty', data: undefined, isComplete: false });
      expect(cache.scopeRevision).toBe(revision + 1);
      expect(reasons).toEqual([{ type: 'session-invalidated' }]);
    }
  });

  it('INV-1 uses the personal scope fallback and rejects ambiguous scope components', () => {
    expect(surfaceScopeKey({ ...scope, orgId: '' })).toBe('personal:person-a:epoch-a');
    expect(() => surfaceScopeKey({ ...scope, sessionEpoch: undefined })).toThrow(TypeError);
    expect(() => surfaceScopeKey({ ...scope, orgId: 'ambiguous:key' })).toThrow(TypeError);
  });

  it('INV-2 a failed revalidation becomes stale_error, never ready, and an initial failure shows no data', () => {
    const cache = createSurfaceCache(scope);
    expect(cache.read().state).toBe('empty');
    const first = cache.begin();
    expect(cache.read().state).toBe('loading_initial');
    cache.accept(first, { data: ['partial'], isComplete: false });
    const initialError = new Error('initial failure');
    cache.fail(first, initialError);
    expect(cache.read()).toMatchObject({ state: 'error', data: undefined, error: initialError });

    cache.accept(cache.begin(), { data: ['complete'], isComplete: true });
    expect(cache.read().state).toBe('ready');
    const refresh = cache.begin();
    expect(cache.read()).toMatchObject({ state: 'revalidating', data: ['complete'] });
    cache.accept(refresh, { data: ['partial refresh'], isComplete: false });
    const refreshError = new Error('refresh failure');
    cache.fail(refresh, refreshError);
    expect(cache.read()).toMatchObject({
      state: 'stale_error', isComplete: true, data: ['complete'], error: refreshError,
    });
    // Superseding while stale keeps the warning instead of claiming ready.
    cache.supersede();
    expect(cache.read().state).toBe('stale_error');
    // Only a new complete response clears the warning.
    cache.accept(cache.begin(), { data: ['fresh'], isComplete: true });
    expect(cache.read()).toMatchObject({ state: 'ready', data: ['fresh'], error: null });
  });

  it('INV-2 a retry superseded before its response keeps stale_error instead of claiming ready', () => {
    const cache = createSurfaceCache(scope);
    const delivered: Array<{ state: string; data: unknown }> = [];
    cache.attach(({ state, data }: { state: string; data: unknown }) => delivered.push({ state, data }));
    cache.accept(cache.begin(), { data: { version: 1 }, isComplete: true });
    const error = new Error('refresh failure');
    cache.fail(cache.begin(), error);
    expect(cache.read()).toMatchObject({ state: 'stale_error', error });

    const retry = cache.begin();
    cache.supersede();
    expect(cache.read()).toMatchObject({ state: 'stale_error', data: { version: 1 }, error });
    expect(delivered.at(-1)).toEqual({ state: 'stale_error', data: { version: 1 } });
    expect(delivered.slice(3).some(({ state }) => state === 'ready')).toBe(false);
    expect(cache.accept(retry, { data: { version: 2 }, isComplete: true })).toBe(false);

    // A partial retry response does not clear the warning either.
    const partialRetry = cache.begin();
    cache.accept(partialRetry, { data: { version: 2 }, isComplete: false });
    cache.supersede();
    expect(cache.read()).toMatchObject({ state: 'stale_error', data: { version: 1 }, error });

    cache.accept(cache.begin(), { data: { version: 2 }, isComplete: true });
    cache.supersede();
    expect(cache.read()).toMatchObject({ state: 'ready', data: { version: 2 }, error: null });
  });

  for (const reason of [null, undefined]) {
    it(`INV-2 a failure carrying ${reason} keeps stale_error through a superseded retry`, () => {
      const cache = createSurfaceCache(scope);
      cache.accept(cache.begin(), { data: { version: 1 }, isComplete: true });
      expect(cache.fail(cache.begin(), reason)).toBe(true);
      expect(cache.read()).toMatchObject({ state: 'stale_error', data: { version: 1 } });

      cache.supersede();
      expect(cache.read()).toMatchObject({ state: 'stale_error', data: { version: 1 }, isComplete: true });
      cache.begin();
      cache.supersede();
      expect(cache.read()).toMatchObject({ state: 'stale_error', data: { version: 1 } });

      cache.accept(cache.begin(), { data: { version: 2 }, isComplete: true });
      cache.supersede();
      expect(cache.read()).toMatchObject({ state: 'ready', data: { version: 2 }, error: null });
    });
  }

  it('INV-3 partial_streaming is never complete and is never compared', () => {
    const calls: unknown[] = [];
    const cache = createSurfaceCache(scope, {
      equal(previous: unknown, next: unknown) {
        calls.push([previous, next]);
        return false;
      },
    });
    const first = cache.begin();
    cache.accept(first, { data: ['page 1'], isComplete: false });
    expect(cache.read()).toMatchObject({ state: 'partial_streaming', isComplete: false, data: ['page 1'] });
    cache.accept(first, { data: ['page 1', 'page 2'], isComplete: true });
    expect(calls).toEqual([]);

    const refresh = cache.begin();
    cache.accept(refresh, { data: ['page 1 changed'], isComplete: false });
    expect(cache.read().isComplete).toBe(false);
    expect(calls).toEqual([]);
    cache.accept(refresh, { data: ['page 1 changed', 'page 2'], isComplete: true });
    expect(calls).toEqual([[['page 1', 'page 2'], ['page 1 changed', 'page 2']]]);
    // A partial result never becomes the last complete snapshot used after a failure.
    const failing = cache.begin();
    cache.accept(failing, { data: ['incomplete'], isComplete: false });
    cache.fail(failing, new Error('stream cut'));
    expect(cache.read().data).toEqual(['page 1 changed', 'page 2']);
  });

  it('INV-4 compares only complete snapshots and discards callbacks from superseded and settled requests', () => {
    const calls: unknown[] = [];
    const cache = createSurfaceCache(scope, {
      equal(previous: { id: number }, next: { id: number }) {
        calls.push([previous, next]);
        return previous.id === next.id;
      },
    });
    const previous = { id: 1 };
    cache.accept(cache.begin(), { data: previous, isComplete: true });
    const superseded = cache.begin();
    const refresh = cache.begin();
    expect(refresh).toBeGreaterThan(superseded);
    expect(cache.fail(superseded, new Error('late'))).toBe(false);
    expect(cache.accept(superseded, { data: {}, isComplete: true })).toBe(false);
    cache.accept(refresh, { data: { id: 2 }, isComplete: false });
    expect(calls).toEqual([]);
    const next = { id: 1 };
    cache.accept(refresh, { data: next, isComplete: true });
    expect(calls).toEqual([[previous, next]]);
    expect(cache.read().data).toBe(previous);
    expect(cache.accept(refresh, { data: {}, isComplete: false })).toBe(false);
  });

  it('INV-4 supersede() bumps the generation so a closed request cannot reopen the view', () => {
    const cache = createSurfaceCache(scope);
    cache.accept(cache.begin(), { data: ['list'], isComplete: true });
    const detail = cache.begin();
    cache.supersede();
    expect(cache.read()).toMatchObject({ state: 'ready', data: ['list'] });
    expect(cache.read().requestGen).toBeGreaterThan(detail);
    expect(cache.accept(detail, { data: ['detail'], isComplete: true })).toBe(false);
    expect(cache.fail(detail, new Error('late'))).toBe(false);
    expect(cache.read()).toMatchObject({ state: 'ready', data: ['list'] });
  });

  it('INV-4 detach suspends delivery while attach immediately delivers the cached state', () => {
    const cache = createSurfaceCache(scope);
    const delivered: string[] = [];
    const listener = ({ state }: { state: string }) => delivered.push(state);
    cache.attach(listener);
    const request = cache.begin();
    cache.detach();
    cache.accept(request, { data: [], isComplete: true });
    expect(delivered).toEqual(['empty', 'loading_initial']);
    cache.attach(listener);
    expect(delivered).toEqual(['empty', 'loading_initial', 'ready']);
    cache.dispose();
    expect(() => cache.begin()).toThrow(/disposed/);
  });
});
