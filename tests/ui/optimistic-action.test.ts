import { describe, expect, it } from 'vitest';

import { createOptimisticAction } from '../../ui/optimistic-action.js';
import { createSurfaceCache } from '../../ui/surface-cache.js';

// Ported from brainbase-organization tests/unit/optimistic-action.test.mjs
// (d526ff42fc9f1b1e426bf61d0f46f47f548a2c04). Test names start with the INV-n
// they prove; INV-1..8 follow docs/formal/SwrOptimisticSurface.tla (org#1780).

const scope = { orgId: 'org', personId: 'person', sessionEpoch: 'epoch' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('ui/optimistic-action', () => {
  it('INV-5 defaults to confirmed_only and rejects an unknown mode', async () => {
    const action = createOptimisticAction({
      overlay: { title: 'After' },
      submit: async () => ({ status: 200 }),
    });
    const result = action.run();
    expect(action.read()).toMatchObject({ state: 'pending', mode: 'confirmed_only', pendingOverlay: undefined });
    expect((await result).state).toBe('confirmed');
    expect(() => createOptimisticAction({ mode: 'eager', submit: async () => ({ status: 200 }) })).toThrow(TypeError);
  });

  it('INV-5 forces irreversible actions into confirmed_only even when optimistic mode is requested', async () => {
    const action = createOptimisticAction({
      mode: 'optimistic',
      irreversible: true,
      overlay: { approved: true },
      submit: async () => ({ status: 204 }),
    });
    const result = action.run();
    expect(action.read().mode).toBe('confirmed_only');
    expect(action.read().pendingOverlay).toBeUndefined();
    expect((await result).state).toBe('confirmed');
  });

  it('INV-5 a DELETE without a restore API is declared irreversible and never shows an optimistic removal', async () => {
    const submitted = deferred<{ status: number }>();
    const cache = createSurfaceCache(scope);
    const canonical = { version: 4, id: 'row' };
    cache.accept(cache.begin(), { data: canonical, isComplete: true });
    const action = createOptimisticAction({
      cache, recordKey: 'row', version: 4,
      mode: 'optimistic', irreversible: true, overlay: { deleted: true },
      submit: () => submitted.promise,
      lookup: async () => ({ outcome: 'confirmed', version: 5, data: { version: 5, deleted: true } }),
    });
    const result = action.run();
    expect(action.read()).toMatchObject({ state: 'pending', mode: 'confirmed_only', pendingOverlay: undefined });
    expect(cache.read().data).toBe(canonical);
    submitted.resolve({ status: 204 });
    expect((await result).state).toBe('confirmed');
    expect(cache.read().data).toEqual({ version: 5, deleted: true });
  });

  it('INV-6 keeps the pending overlay separate from canonical digest, version and approved_at', async () => {
    const canonical = Object.freeze({ title: 'Before', digest: 'original', version: 3, approved_at: null });
    const overlay = { title: 'After', nested: { value: 1 } };
    const action = createOptimisticAction({
      mode: 'optimistic',
      overlay,
      submit: async () => ({ status: 200 }),
    });
    const result = action.run();
    expect(action.read().state).toBe('pending');
    overlay.nested.value = 2;
    action.read().pendingOverlay.nested.value = 3;
    expect(action.read().pendingOverlay).toEqual({ title: 'After', nested: { value: 1 } });
    expect((await result).state).toBe('confirmed');
    expect(action.read().pendingOverlay).toBeUndefined();
    expect(canonical).toEqual({ title: 'Before', digest: 'original', version: 3, approved_at: null });
  });

  it('INV-6 a scoped overlay never writes into the cached canonical record', async () => {
    const submitted = deferred<{ status: number }>();
    const cache = createSurfaceCache(scope);
    const canonical = Object.freeze({ version: 4, digest: 'server', approved_at: '2026-12-01' });
    cache.accept(cache.begin(), { data: canonical, isComplete: true });
    const action = createOptimisticAction({
      cache, recordKey: 'row', version: 4, mode: 'optimistic',
      overlay: { title: 'After', digest: 'forged', version: 99, approved_at: 'now' },
      submit: () => submitted.promise,
      lookup: async () => ({ outcome: 'confirmed', version: 5, data: { version: 5, digest: 'server-2', approved_at: '2026-12-01' } }),
    });
    const result = action.run();
    expect(action.read().pendingOverlay).toMatchObject({ digest: 'forged' });
    expect(cache.read().data).toBe(canonical);
    submitted.resolve({ status: 200 });
    await result;
    expect(cache.read().data).toEqual({ version: 5, digest: 'server-2', approved_at: '2026-12-01' });
  });

  it('INV-6 scoped actions require a record key and a numeric canonical version', () => {
    const cache = createSurfaceCache(scope);
    const submit = async () => ({ status: 200 });
    expect(() => createOptimisticAction({ cache, version: 1, submit })).toThrow(TypeError);
    expect(() => createOptimisticAction({ cache, recordKey: 'row', version: '1', submit })).toThrow(TypeError);
  });

  for (const status of [400, 403, 409, 422]) {
    it(`INV-7 rolls back HTTP ${status} and clears the pending overlay`, async () => {
      const action = createOptimisticAction({
        mode: 'optimistic',
        overlay: { title: 'After' },
        submit: async () => ({ status }),
      });
      const result = await action.run();
      expect(result.state).toBe('rolled_back');
      expect(result.pendingOverlay).toBeUndefined();
      expect(result.response.status).toBe(status);
    });
  }

  it('INV-7 scoped 409 clears the overlay before refetching the target', async () => {
    const cache = createSurfaceCache(scope);
    const canonical = { version: 4, digest: 'server', approved_at: null };
    const action = createOptimisticAction({
      cache, recordKey: 'row', version: 4, mode: 'optimistic', overlay: { title: 'After' },
      submit: async () => ({ status: 409 }),
      lookup: async () => {
        expect(action.read().pendingOverlay).toBeUndefined();
        return { version: 4, data: canonical };
      },
    });
    expect((await action.run()).state).toBe('rolled_back');
    expect(cache.read().data).toBe(canonical);
  });

  for (const status of [401, 403]) {
    it(`INV-7 scoped HTTP ${status} clears the cache and the pending overlay`, async () => {
      const cache = createSurfaceCache(scope);
      const reasons: unknown[] = [];
      cache.accept(cache.begin(), { data: { version: 4 }, isComplete: true });
      cache.onInvalidate((event: unknown) => reasons.push(event));
      const action = createOptimisticAction({
        cache, recordKey: 'row', version: 4, mode: 'optimistic', overlay: { title: 'After' },
        submit: async () => ({ status }),
      });
      expect((await action.run()).state).toBe('canceled');
      expect(cache.read().data).toBeUndefined();
      expect(action.read().pendingOverlay).toBeUndefined();
      expect(reasons).toEqual([{ type: 'session-invalidated' }]);
    });
  }

  for (const status of [401, 403]) {
    it(`INV-7 a readback that throws HTTP ${status} ends the session even after a newer refresh`, async () => {
      const cache = createSurfaceCache(scope);
      const reasons: unknown[] = [];
      cache.accept(cache.begin(), { data: ['private'], isComplete: true });
      cache.onInvalidate((event: unknown) => reasons.push(event));
      const lookupStarted = deferred<void>();
      let rejectLookup!: (error: unknown) => void;
      const action = createOptimisticAction({
        cache, recordKey: 'row', version: 1, mode: 'optimistic', overlay: { pending: true },
        submit: async () => ({ status: 200 }),
        lookup: () => new Promise((_, reject) => {
          rejectLookup = reject;
          lookupStarted.resolve();
        }),
      });
      const started = action.run();
      await lookupStarted.promise;
      const revision = cache.scopeRevision;
      // An ordinary refresh moves the generation past the readback.
      cache.accept(cache.begin(), { data: ['private'], isComplete: true });
      rejectLookup(Object.assign(new Error('Unauthorized'), { status }));
      const settled = await started;
      expect(settled.state).not.toBe('reconciling_unknown');
      expect(settled.pendingOverlay).toBeUndefined();
      expect(cache.read()).toMatchObject({ state: 'empty', data: undefined });
      expect(cache.scopeRevision).toBe(revision + 1);
      expect(reasons).toEqual([{ type: 'session-invalidated' }]);
    });
  }

  for (const status of [401, 403]) {
    it(`INV-7 a canceled readback that later throws HTTP ${status} leaves the session and cache alone`, async () => {
      const cache = createSurfaceCache(scope);
      const reasons: unknown[] = [];
      cache.accept(cache.begin(), { data: ['private'], isComplete: true });
      cache.onInvalidate((event: unknown) => reasons.push(event));
      const lookupStarted = deferred<void>();
      let rejectLookup!: (error: unknown) => void;
      const action = createOptimisticAction({
        cache, recordKey: 'row', version: 1,
        submit: async () => ({ status: 200 }),
        lookup: () => new Promise((_, reject) => {
          rejectLookup = reject;
          lookupStarted.resolve();
        }),
      });
      const started = action.run();
      await lookupStarted.promise;
      action.cancel();
      const revision = cache.scopeRevision;
      cache.accept(cache.begin(), { data: ['fresh'], isComplete: true });
      rejectLookup(Object.assign(new Error('Unauthorized'), { status }));

      expect((await started).state).toBe('canceled');
      expect(cache.read()).toMatchObject({ state: 'ready', data: ['fresh'] });
      expect(cache.scopeRevision).toBe(revision);
      expect(reasons).toEqual([]);
    });
  }

  for (const reason of [undefined, null]) {
    it(`INV-2 a readback rejected with ${reason} keeps stale_error until a complete response`, async () => {
      const cache = createSurfaceCache(scope);
      cache.accept(cache.begin(), { data: { value: 'last complete' }, isComplete: true });
      const action = createOptimisticAction({
        cache, recordKey: 'row', version: 1,
        submit: async () => ({ status: 200 }),
        lookup: () => Promise.reject(reason),
      });
      expect((await action.run()).state).toBe('reconciling_unknown');
      expect(cache.read().state).toBe('stale_error');
      cache.begin();
      cache.supersede();
      expect(cache.read()).toMatchObject({ state: 'stale_error', data: { value: 'last complete' } });
    });
  }

  for (const error of [new TypeError('network disconnected'), new DOMException('timed out', 'TimeoutError')]) {
    it(`INV-8 reconciles a ${error.name} through reconciling_unknown without replaying the mutation`, async () => {
      const mutations: string[] = [];
      const lookups: string[] = [];
      const action = createOptimisticAction({
        mode: 'optimistic',
        overlay: { title: 'After' },
        submit: async ({ headers }: { headers: Record<string, string> }) => {
          mutations.push(headers['Idempotency-Key']);
          throw error;
        },
        lookup: async ({ headers }: { headers: Record<string, string> }) => {
          lookups.push(headers['Idempotency-Key']);
          return { outcome: lookups.length === 1 ? 'unknown' : 'confirmed' };
        },
      });
      const submission = action.run();
      expect(action.run()).toBe(submission);
      const unknown = await submission;
      expect(unknown.state).toBe('reconciling_unknown');
      expect(unknown.pendingOverlay).toEqual({ title: 'After' });
      expect((await action.run()).state).toBe('reconciling_unknown');
      const lookup = action.reconcile();
      expect(action.reconcile()).toBe(lookup);
      expect((await lookup).state).toBe('reconciling_unknown');
      expect((await action.reconcile()).state).toBe('confirmed');
      expect(action.read().pendingOverlay).toBeUndefined();
      expect(unknown.idempotencyKey).toBeTruthy();
      expect(mutations).toEqual([unknown.idempotencyKey]);
      expect(lookups).toEqual([unknown.idempotencyKey, unknown.idempotencyKey]);
    });
  }

  it('INV-8 an ambiguous response stays unknown through a failed lookup and rolls back only on definitive rejection', async () => {
    let lookups = 0;
    const action = createOptimisticAction({
      submit: async () => ({ status: 408 }),
      lookup: async () => {
        if (++lookups === 1) throw new Error('lookup unavailable');
        return { outcome: 'rejected' };
      },
    });
    expect((await action.run()).state).toBe('reconciling_unknown');
    expect(action.read().pendingOverlay).toBeUndefined();
    expect((await action.reconcile()).state).toBe('reconciling_unknown');
    expect((await action.reconcile()).state).toBe('rolled_back');
  });

  it('INV-8 scoped actions serialize by record, drop pre-write reads and await a current readback with a newer version', async () => {
    const cache = createSurfaceCache(scope);
    const before = { version: 4, digest: 'original', approved_at: null };
    cache.accept(cache.begin(), { data: before, isComplete: true });
    const preWrite = cache.begin();
    const after = { version: 5, digest: 'server', approved_at: null };
    let attempt = 0;
    const action = createOptimisticAction({
      cache, recordKey: 'row', version: 4, mode: 'optimistic', overlay: { title: 'After' },
      submit: async () => ({ status: 200 }),
      lookup: async ({ requestGen }: { requestGen: number }) => {
        expect(requestGen).toBe(cache.read().requestGen);
        attempt++;
        if (attempt === 1) return { outcome: 'confirmed', version: 4, data: before };
        if (attempt === 2) cache.begin();
        return { outcome: 'confirmed', version: 5, data: after };
      },
    });
    let competingSubmissions = 0;
    const competing = createOptimisticAction({
      cache, recordKey: 'row', version: 5,
      submit: async () => {
        competingSubmissions++;
        return { status: 409 };
      },
      lookup: async () => ({ version: 5, data: after }),
    });
    const started = action.run();
    expect(cache.accept(preWrite, { data: before, isComplete: true })).toBe(false);
    expect((await competing.run()).state).toBe('idle');
    expect((await started).state).toBe('reconciling_unknown');
    expect(cache.read().data).toBe(before);
    expect((await action.reconcile()).state).toBe('reconciling_unknown');
    expect(action.read().pendingOverlay).toEqual({ title: 'After' });
    expect((await action.reconcile()).state).toBe('confirmed');
    expect(cache.read().data).toBe(after);
    expect(action.read().pendingOverlay).toBeUndefined();
    expect((await competing.run()).state).toBe('rolled_back');
    expect(competingSubmissions).toBe(1);
  });

  it('INV-1 scope invalidation removes overlays immediately and prevents a late readback from restoring data', async () => {
    const cache = createSurfaceCache(scope);
    const readback = deferred<unknown>();
    const lookupStarted = deferred<void>();
    let lookupSignal: AbortSignal | undefined;
    const action = createOptimisticAction({
      cache, recordKey: 'row', version: 4, mode: 'optimistic', overlay: { title: 'After' },
      submit: async () => ({ status: 200 }),
      lookup: ({ signal }: { signal: AbortSignal }) => {
        lookupSignal = signal;
        lookupStarted.resolve();
        return readback.promise;
      },
    });
    const started = action.run();
    await lookupStarted.promise;
    cache.invalidate();
    expect(lookupSignal?.aborted).toBe(true);
    expect(action.read().pendingOverlay).toBeUndefined();
    expect(action.read().state).toBe('canceled');
    readback.resolve({ outcome: 'confirmed', version: 5, data: { version: 5 } });
    expect((await started).state).toBe('canceled');
    expect(cache.read().state).toBe('empty');
  });

  it('INV-1 does not submit an idle action created before a scope invalidation', async () => {
    const cache = createSurfaceCache(scope);
    let submissions = 0;
    const action = createOptimisticAction({
      cache, recordKey: 'row', version: 4,
      submit: async () => {
        submissions++;
        return { status: 200 };
      },
    });
    cache.invalidate();
    expect((await action.run()).state).toBe('canceled');
    expect(submissions).toBe(0);
  });
});
