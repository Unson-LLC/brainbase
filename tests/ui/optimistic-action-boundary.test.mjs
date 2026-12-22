import { describe, it, expect } from 'vitest';

import { createOptimisticAction } from '../../ui/optimistic-action.js';
import { createSurfaceCache } from '../../ui/surface-cache.js';

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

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
