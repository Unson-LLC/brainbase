import { describe, it, expect } from 'vitest';

import {
  SURFACE_INVALIDATION_CHANNEL,
  SURFACE_INVALIDATION_TYPES,
  createSurfaceCache,
  surfaceScopeKey,
} from '../../ui/surface-cache.js';

const scope = { orgId: 'team', personId: 'user', sessionEpoch: 0 };

describe('surfaceScopeKey', () => {
  it.each([undefined, null, ''])('uses personal for orgId %j and preserves epoch zero', (orgId) => {
    expect(surfaceScopeKey({ ...scope, orgId })).toBe('personal:user:0');
  });

  it('normalizes numeric components to their string representation', () => {
    expect(surfaceScopeKey({ ...scope, personId: 42 })).toBe('team:42:0');
    expect(surfaceScopeKey({ ...scope, personId: '42', sessionEpoch: '0' })).toBe('team:42:0');
  });

  it.each([
    ['orgId', 'a:b'],
    ['personId', 'a:b'],
    ['sessionEpoch', 'a:b'],
    ['personId', ''],
    ['personId', null],
    ['personId', undefined],
    ['sessionEpoch', ''],
    ['sessionEpoch', null],
    ['sessionEpoch', undefined],
  ])('rejects %s set to %j', (field, value) => {
    expect(() => surfaceScopeKey({ ...scope, [field]: value })).toThrow(TypeError);
  });
});

describe('surface cache lifetime', () => {
  it('uses the last complete response as a hit even when its data is falsy', () => {
    const cache = createSurfaceCache(scope, { window: null });
    expect(cache.read().state).toBe('empty');
    const first = cache.begin();
    expect(cache.read().state).toBe('loading_initial');
    cache.accept(first, { data: 0 });
    expect(cache.read()).toMatchObject({ state: 'ready', data: 0, isComplete: true });

    const retry = cache.begin();
    expect(cache.read()).toMatchObject({ state: 'revalidating', data: 0, isComplete: true });
    cache.fail(retry, { status: 500 });
    expect(cache.read()).toMatchObject({ state: 'stale_error', data: 0, isComplete: true });
    expect(cache.scopeRevision).toBe(0);
  });

  it.each(['scope-invalidated', 'session-invalidated'])(
    '%s drops the complete snapshot and fences off in-flight responses',
    (type) => {
      const cache = createSurfaceCache(scope, { window: null });
      cache.accept(cache.begin(), { data: 'saved' });
      const pending = cache.begin();
      cache.accept(pending, { data: 'partial', isComplete: false });
      const events = [];
      cache.onInvalidate((event) => events.push(event));
      cache.invalidate({ type });
      expect(events).toEqual([{ type }]);
      expect(cache.scopeRevision).toBe(1);
      expect(cache.read()).toMatchObject({ state: 'empty', data: undefined, isComplete: false });

      const next = cache.begin();
      expect(cache.read()).toMatchObject({ state: 'loading_initial', data: undefined });
      expect(cache.accept(pending, { data: 'late' })).toBe(false);
      expect(cache.fail(pending, { status: 401 })).toBe(false);
      expect(cache.accept(next, { data: 'fresh' })).toBe(true);
      expect(cache.read().data).toBe('fresh');
    },
  );

  it('rejects an unknown local type without interrupting the active request', () => {
    expect(SURFACE_INVALIDATION_TYPES).toEqual(['scope-invalidated', 'session-invalidated']);
    const cache = createSurfaceCache(scope, { window: null });
    const pending = cache.begin();
    expect(() => cache.invalidate({ type: 'unknown' })).toThrow(TypeError);
    expect(cache.scopeRevision).toBe(0);
    expect(cache.accept(pending, { data: 'result' })).toBe(true);
  });

  it('defaults unknown incoming types to scope invalidation only for the exact key', () => {
    expect(SURFACE_INVALIDATION_CHANNEL).toBe('brainbase:surface-cache:invalidate');
    const host = new EventTarget();
    const cache = createSurfaceCache(scope, { window: host });
    const events = [];
    cache.onInvalidate((event) => events.push(event));
    cache.accept(cache.begin(), { data: 'saved' });

    function send(scopeKey) {
      host.dispatchEvent(Object.assign(new Event('storage'), {
        key: SURFACE_INVALIDATION_CHANNEL,
        newValue: JSON.stringify({ scopeKey, type: 'unknown' }),
      }));
    }

    send('other:user:0');
    send('team:other:0');
    send('team:user:01');
    expect(cache.read().data).toBe('saved');
    expect(cache.scopeRevision).toBe(0);

    send('team:user:0');
    expect(events).toEqual([{ type: 'scope-invalidated' }]);
    expect(cache.read().state).toBe('empty');
    cache.dispose();
  });
});
