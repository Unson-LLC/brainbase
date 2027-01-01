import { describe, expect, it } from 'vitest';

import { createOptimisticAction } from '../../ui/optimistic-action.js';
import { createSurfaceCache } from '../../ui/surface-cache.js';

const scope = { orgId: 'org', personId: 'person', sessionEpoch: 'epoch' };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function createCache() {
  return createSurfaceCache(scope, { window: null });
}

describe('ui/optimistic-action boundary', () => {
  it('confirms a successful action once and does not resubmit after settlement', async () => {
    let submissions = 0;
    const action = createOptimisticAction({
      mode: 'optimistic',
      overlay: { title: 'After', nested: { count: 1 } },
      idempotencyKey: 'fixed-key',
      submit: async (request) => {
        submissions += 1;
        expect(Object.isFrozen(request)).toBe(true);
        expect(Object.isFrozen(request.headers)).toBe(true);
        expect(Object.isFrozen(request.signal)).toBe(false);
        expect(request.headers['Idempotency-Key']).toBe('fixed-key');
        expect(request.signal.aborted).toBe(false);
        return { status: 200, body: { ok: true } };
      },
    });

    expect(action.read()).toMatchObject({
      state: 'idle',
      mode: 'optimistic',
      idempotencyKey: 'fixed-key',
      pendingOverlay: undefined,
    });

    const pending = action.run();
    expect(action.read().state).toBe('pending');
    expect(action.read().pendingOverlay).toEqual({ title: 'After', nested: { count: 1 } });

    const settled = await pending;
    expect(settled).toMatchObject({
      state: 'confirmed',
      mode: 'optimistic',
      idempotencyKey: 'fixed-key',
      pendingOverlay: undefined,
      response: { status: 200, body: { ok: true } },
    });
    expect(action.read()).toEqual(settled);
    expect(submissions).toBe(1);

    const afterSettlement = await action.run();
    expect(afterSettlement.state).toBe('confirmed');
    expect(submissions).toBe(1);
  });

  it.each([200, 201, 204])('confirms HTTP %i as a successful terminal outcome', async (status) => {
    const action = createOptimisticAction({
      mode: 'optimistic',
      overlay: { title: 'After' },
      idempotencyKey: `success-${status}`,
      submit: async () => ({ status }),
    });

    const result = await action.run();
    expect(result.state).toBe('confirmed');
    expect(result.pendingOverlay).toBeUndefined();
    expect(result.response.status).toBe(status);
  });

  it.each([400, 404, 409, 410, 429, 499])(
    'rolls back HTTP %i as a definitive client failure',
    async (status) => {
      const action = createOptimisticAction({
        mode: 'optimistic',
        overlay: { title: 'After' },
        idempotencyKey: `client-failure-${status}`,
        submit: async () => ({ status }),
      });

      const result = await action.run();
      expect(result.state).toBe('rolled_back');
      expect(result.pendingOverlay).toBeUndefined();
      expect(result.response.status).toBe(status);
    },
  );

  it.each([202, 300, 408, 500, 503])(
    'keeps HTTP %i reconciling as an inconclusive response',
    async (status) => {
      const action = createOptimisticAction({
        mode: 'optimistic',
        overlay: { title: 'After' },
        idempotencyKey: `inconclusive-${status}`,
        submit: async () => ({ status }),
      });

      const result = await action.run();
      expect(result.state).toBe('reconciling_unknown');
      expect(result.pendingOverlay).toEqual({ title: 'After' });
      expect(result.response.status).toBe(status);
    },
  );

  it('treats a thrown submit failure as unknown and reconciles without replaying the mutation', async () => {
    let submissions = 0;
    let lookups = 0;
    const action = createOptimisticAction({
      mode: 'optimistic',
      overlay: { completed: false },
      idempotencyKey: 'transport-key',
      submit: async () => {
        submissions += 1;
        throw new TypeError('network disconnected');
      },
      lookup: async ({ headers }) => {
        lookups += 1;
        expect(headers['Idempotency-Key']).toBe('transport-key');
        return { outcome: 'confirmed' };
      },
    });

    const unknown = await action.run();
    expect(unknown.state).toBe('reconciling_unknown');
    expect(unknown.pendingOverlay).toEqual({ completed: false });
    expect(unknown.response).toBeUndefined();

    const reconciled = await action.reconcile();
    expect(reconciled.state).toBe('confirmed');
    expect(reconciled.pendingOverlay).toBeUndefined();
    expect(submissions).toBe(1);
    expect(lookups).toBe(1);
  });

  it('coalesces overlapping run and reconcile calls while a submission is pending', async () => {
    const gate = deferred();
    let submissions = 0;
    let lookups = 0;
    const action = createOptimisticAction({
      idempotencyKey: 'in-flight-key',
      submit: () => {
        submissions += 1;
        return gate.promise;
      },
      lookup: async () => {
        lookups += 1;
        return { outcome: 'confirmed' };
      },
    });

    const first = action.run();
    const second = action.run();
    const reconciling = action.reconcile();

    expect(second).toBe(first);
    expect(reconciling).toBe(first);
    await Promise.resolve();
    expect(submissions).toBe(1);
    expect(lookups).toBe(0);

    gate.resolve({ status: 202 });
    const settled = await first;
    expect(settled.state).toBe('reconciling_unknown');
    expect(submissions).toBe(1);
    expect(lookups).toBe(0);
  });

  it('does not start reconcile work when the action is idle or already terminal', async () => {
    let lookups = 0;
    const action = createOptimisticAction({
      idempotencyKey: 'reconcile-guard',
      submit: async () => ({ status: 204 }),
      lookup: async () => {
        lookups += 1;
        return { outcome: 'confirmed' };
      },
    });

    expect((await action.reconcile()).state).toBe('idle');
    expect(lookups).toBe(0);

    expect((await action.run()).state).toBe('confirmed');
    expect((await action.reconcile()).state).toBe('confirmed');
    expect(lookups).toBe(0);
  });

  it('keeps a competing action for the same record idle until the active action settles', async () => {
    const cache = createCache();
    cache.accept(cache.begin(), { data: { version: 1 }, isComplete: true });
    const gate = deferred();
    let firstSubmissions = 0;
    let secondSubmissions = 0;

    const first = createOptimisticAction({
      cache,
      recordKey: 'row',
      version: 1,
      mode: 'optimistic',
      overlay: { label: 'first' },
      idempotencyKey: 'first-key',
      submit: () => {
        firstSubmissions += 1;
        return gate.promise;
      },
      lookup: async () => ({ outcome: 'confirmed', version: 2, data: { version: 2, label: 'first' } }),
    });
    const second = createOptimisticAction({
      cache,
      recordKey: 'row',
      version: 2,
      idempotencyKey: 'second-key',
      submit: async () => {
        secondSubmissions += 1;
        return { status: 204 };
      },
      lookup: async () => ({ outcome: 'confirmed', version: 3, data: { version: 3, label: 'second' } }),
    });

    const firstRun = first.run();
    const blocked = await second.run();
    expect(blocked.state).toBe('idle');
    expect(secondSubmissions).toBe(0);

    gate.resolve({ status: 200 });
    expect((await firstRun).state).toBe('confirmed');
    expect(firstSubmissions).toBe(1);

    const secondRun = await second.run();
    expect(secondRun.state).toBe('confirmed');
    expect(secondSubmissions).toBe(1);
    expect(cache.read().data).toEqual({ version: 3, label: 'second' });
  });

  it('resolves a queued stale action as a conflict without overwriting newer canonical data', async () => {
    const cache = createCache();
    cache.accept(cache.begin(), { data: { version: 1, label: 'base' }, isComplete: true });
    const gate = deferred();
    let conflictLookups = 0;

    const first = createOptimisticAction({
      cache,
      recordKey: 'row',
      version: 1,
      mode: 'optimistic',
      overlay: { label: 'first' },
      idempotencyKey: 'queue-first',
      submit: () => gate.promise,
      lookup: async () => ({ outcome: 'confirmed', version: 2, data: { version: 2, label: 'first' } }),
    });
    const second = createOptimisticAction({
      cache,
      recordKey: 'row',
      version: 1,
      mode: 'optimistic',
      overlay: { label: 'second' },
      idempotencyKey: 'queue-second',
      submit: async () => ({ status: 409 }),
      lookup: async ({ requestGen }) => {
        conflictLookups += 1;
        expect(requestGen).toBe(cache.read().requestGen);
        return { version: 2, data: { version: 2, label: 'canonical' } };
      },
    });

    const firstRun = first.run();
    expect((await second.run()).state).toBe('idle');

    gate.resolve({ status: 200 });
    expect((await firstRun).state).toBe('confirmed');

    const secondResult = await second.run();
    expect(secondResult.state).toBe('rolled_back');
    expect(secondResult.pendingOverlay).toBeUndefined();
    expect(conflictLookups).toBe(1);
    expect(cache.read().data).toEqual({ version: 2, label: 'canonical' });
  });

  it('keeps newer cache data when an older readback settles after a newer refresh', async () => {
    const cache = createCache();
    const base = { version: 1, label: 'base' };
    cache.accept(cache.begin(), { data: base, isComplete: true });
    const lookupStarted = deferred();
    const lookupGate = deferred();
    let lookups = 0;

    const action = createOptimisticAction({
      cache,
      recordKey: 'row',
      version: 1,
      mode: 'optimistic',
      overlay: { label: 'pending' },
      idempotencyKey: 'ordering-key',
      submit: async () => ({ status: 200 }),
      lookup: () => {
        lookups += 1;
        if (lookups === 1) {
          lookupStarted.resolve();
          return lookupGate.promise;
        }
        return Promise.resolve({
          outcome: 'confirmed',
          version: 3,
          data: { version: 3, label: 'fresh' },
        });
      },
    });

    const started = action.run();
    await lookupStarted.promise;

    const newerGeneration = cache.begin();
    const newer = { version: 2, label: 'newer-refresh' };
    expect(cache.accept(newerGeneration, { data: newer, isComplete: true })).toBe(true);

    lookupGate.resolve({
      outcome: 'confirmed',
      version: 2,
      data: { version: 2, label: 'stale-overwrite' },
    });

    const settled = await started;
    expect(settled.state).toBe('reconciling_unknown');
    expect(settled.pendingOverlay).toEqual({ label: 'pending' });
    expect(cache.read().data).toBe(newer);

    const reconciled = await action.reconcile();
    expect(reconciled.state).toBe('confirmed');
    expect(reconciled.pendingOverlay).toBeUndefined();
    expect(cache.read().data).toEqual({ version: 3, label: 'fresh' });
    expect(lookups).toBe(2);
  });

  it('requires a strictly newer version and canonical data to confirm a normal readback', async () => {
    const cache = createCache();
    const base = { version: 4, label: 'base' };
    cache.accept(cache.begin(), { data: base, isComplete: true });
    let attempt = 0;
    const action = createOptimisticAction({
      cache,
      recordKey: 'row',
      version: 4,
      mode: 'optimistic',
      overlay: { label: 'pending' },
      idempotencyKey: 'version-key',
      submit: async () => ({ status: 200 }),
      lookup: async () => {
        attempt += 1;
        if (attempt === 1) return { outcome: 'confirmed', version: 4, data: { version: 4 } };
        if (attempt === 2) return { outcome: 'confirmed', version: 5 };
        return { outcome: 'confirmed', version: 5, data: { version: 5, label: 'accepted' } };
      },
    });

    expect((await action.run()).state).toBe('reconciling_unknown');
    expect(cache.read().data).toBe(base);

    expect((await action.reconcile()).state).toBe('reconciling_unknown');
    expect(cache.read().data).toBe(base);

    const confirmed = await action.reconcile();
    expect(confirmed.state).toBe('confirmed');
    expect(confirmed.pendingOverlay).toBeUndefined();
    expect(cache.read().data).toEqual({ version: 5, label: 'accepted' });
    expect(attempt).toBe(3);
  });

  it('does not replace cached canonical data with an older conflict readback', async () => {
    const cache = createCache();
    const base = { version: 4, label: 'base' };
    cache.accept(cache.begin(), { data: base, isComplete: true });
    let lookedUp = false;

    const action = createOptimisticAction({
      cache,
      recordKey: 'row',
      version: 4,
      mode: 'optimistic',
      overlay: { label: 'pending' },
      idempotencyKey: 'conflict-key',
      submit: async () => ({ status: 409 }),
      lookup: async () => {
        lookedUp = true;
        expect(action.read().pendingOverlay).toBeUndefined();
        return { version: 3, data: { version: 3, label: 'older' } };
      },
    });

    const result = await action.run();
    expect(result.state).toBe('rolled_back');
    expect(result.pendingOverlay).toBeUndefined();
    expect(lookedUp).toBe(true);
    expect(cache.read().data).toBe(base);
  });

  it.each(['resolve', 'reject'])(
    'ignores a submission that finishes late after cancellation via %s',
    async (settlement) => {
      const gate = deferred();
      const submitStarted = deferred();
      let lookups = 0;
      let capturedSignal;
      const action = createOptimisticAction({
        mode: 'optimistic',
        overlay: { label: 'pending' },
        idempotencyKey: `late-submit-${settlement}`,
        submit: ({ signal }) => {
          capturedSignal = signal;
          submitStarted.resolve();
          return gate.promise;
        },
        lookup: async () => {
          lookups += 1;
          return { outcome: 'confirmed' };
        },
      });

      const started = action.run();
      await submitStarted.promise;
      action.cancel();
      expect(capturedSignal.aborted).toBe(true);

      if (settlement === 'resolve') gate.resolve({ status: 200 });
      else gate.reject(new Error('late transport failure'));

      const result = await started;
      expect(result.state).toBe('canceled');
      expect(result.response).toBeUndefined();
      expect(result.pendingOverlay).toBeUndefined();
      expect(lookups).toBe(0);
    },
  );

  it('ignores a readback that resolves late after cancellation without touching a newer refresh', async () => {
    const cache = createCache();
    cache.accept(cache.begin(), { data: { version: 1, label: 'base' }, isComplete: true });
    const lookupStarted = deferred();
    const lookupGate = deferred();

    const action = createOptimisticAction({
      cache,
      recordKey: 'row',
      version: 1,
      mode: 'optimistic',
      overlay: { label: 'pending' },
      idempotencyKey: 'late-readback',
      submit: async () => ({ status: 200 }),
      lookup: () => {
        lookupStarted.resolve();
        return lookupGate.promise;
      },
    });

    const started = action.run();
    await lookupStarted.promise;
    action.cancel();

    const generation = cache.begin();
    const newer = { version: 2, label: 'newer-refresh' };
    expect(cache.accept(generation, { data: newer, isComplete: true })).toBe(true);

    lookupGate.resolve({
      outcome: 'confirmed',
      version: 3,
      data: { version: 3, label: 'late-readback' },
    });

    const result = await started;
    expect(result.state).toBe('canceled');
    expect(result.pendingOverlay).toBeUndefined();
    expect(cache.read().data).toBe(newer);
  });

  it('cancels before run without submitting and aborts the request signal', async () => {
    let submissions = 0;
    let signal;
    const action = createOptimisticAction({
      mode: 'optimistic',
      overlay: { label: 'never-shown' },
      idempotencyKey: 'cancel-before-run',
      submit: (request) => {
        submissions += 1;
        signal = request.signal;
        return Promise.resolve({ status: 200 });
      },
    });

    action.cancel();
    const result = await action.run();
    expect(result.state).toBe('canceled');
    expect(result.pendingOverlay).toBeUndefined();
    expect(submissions).toBe(0);
    expect(signal).toBeUndefined();
  });

  it('rejects invalid scoped versions at the canonical-version boundary', () => {
    const cache = createCache();
    const submit = async () => ({ status: 200 });

    for (const version of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, Number.MAX_SAFE_INTEGER + 1, '1', null]) {
      expect(() => createOptimisticAction({ cache, recordKey: 'row', version, submit })).toThrow(TypeError);
    }
    expect(() => createOptimisticAction({ cache, recordKey: null, version: 1, submit })).toThrow(TypeError);
    expect(() => createOptimisticAction({ cache, recordKey: undefined, version: 1, submit })).toThrow(TypeError);
    expect(() => createOptimisticAction({ cache, recordKey: 'row', version: Number.MAX_SAFE_INTEGER, submit }))
      .not.toThrow(TypeError);
  });
});

describe('createOptimisticAction execution boundaries', () => {
  it.each([
    [201, 'confirmed'],
    [422, 'rolled_back'],
  ])('shares one submission and clears the overlay on HTTP %i', async (status, state) => {
    const submission = deferred();
    const overlay = { title: 'Edited' };
    let submissions = 0;
    const action = createOptimisticAction({
      mode: 'optimistic',
      overlay,
      submit: () => {
        submissions++;
        return submission.promise;
      },
    });

    expect(action.read()).toMatchObject({ state: 'idle', pendingOverlay: undefined });
    const pending = action.run();
    expect(action.read()).toMatchObject({ state: 'pending', pendingOverlay: overlay });
    expect(action.run()).toBe(pending);
    expect(action.reconcile()).toBe(pending);

    submission.resolve({ status });
    const result = await pending;
    expect(result).toMatchObject({ state, pendingOverlay: undefined, response: { status } });
    expect(await action.run()).toEqual(result);
    expect(await action.reconcile()).toEqual(result);
    expect(submissions).toBe(1);
  });

  it('shares one lookup after a transport failure without replaying the write', async () => {
    const lookup = deferred();
    const overlay = { title: 'Edited' };
    const calls = [];
    const action = createOptimisticAction({
      mode: 'optimistic',
      overlay,
      idempotencyKey: 'edit',
      submit: async ({ headers }) => {
        calls.push(['submit', headers['Idempotency-Key']]);
        throw new Error('Connection lost');
      },
      lookup: ({ headers }) => {
        calls.push(['lookup', headers['Idempotency-Key']]);
        return lookup.promise;
      },
    });

    const unknown = await action.run();
    expect(unknown).toMatchObject({ state: 'reconciling_unknown', pendingOverlay: overlay });
    expect(await action.run()).toEqual(unknown);
    const checking = action.reconcile();
    expect(action.reconcile()).toBe(checking);
    expect(action.run()).toBe(checking);
    expect(action.read().pendingOverlay).toEqual(overlay);

    lookup.resolve({ outcome: 'rejected' });
    expect(await checking).toMatchObject({ state: 'rolled_back', pendingOverlay: undefined });
    expect(calls).toEqual([['submit', 'edit'], ['lookup', 'edit']]);
  });

  it('ignores a canceled lookup that finishes after a newer edit to the same record', async () => {
    const cache = createSurfaceCache({ personId: 'user', sessionEpoch: '1' }, { window: null });
    const started = deferred();
    const stale = deferred();
    const options = { cache, recordKey: 'row', version: 1, mode: 'optimistic' };
    const first = createOptimisticAction({
      ...options,
      overlay: { title: 'First' },
      submit: async () => ({ status: 200 }),
      lookup: () => {
        started.resolve();
        return stale.promise;
      },
    });
    const latest = { title: 'Second' };
    let submissions = 0;
    const second = createOptimisticAction({
      ...options,
      overlay: latest,
      submit: async () => {
        submissions++;
        return { status: 200 };
      },
      lookup: async () => ({ outcome: 'confirmed', version: 3, data: latest }),
    });

    const pending = first.run();
    await started.promise;
    expect(await second.run()).toMatchObject({ state: 'idle', pendingOverlay: undefined });
    expect(submissions).toBe(0);
    first.cancel();
    expect(first.read()).toMatchObject({ state: 'canceled', pendingOverlay: undefined });
    const confirmed = await second.run();
    expect(confirmed).toMatchObject({ state: 'confirmed', pendingOverlay: undefined });
    expect(submissions).toBe(1);
    expect(cache.read().data).toEqual(latest);

    stale.resolve({ outcome: 'confirmed', version: 2, data: { title: 'First' } });
    expect(await pending).toMatchObject({ state: 'canceled', response: undefined, pendingOverlay: undefined });
    expect(second.read()).toEqual(confirmed);
    expect(cache.read().data).toEqual(latest);
  });
});
