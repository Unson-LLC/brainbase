import { describe, expect, it } from 'vitest';
import {
  createDurableMeetingClaimLedger,
  createDurableMeetingRunOnce,
  type DurableMeetingRepository,
} from '../src/meeting-common-core-durable-ledger.js';
import type { MeetingAutomationRuntimeExecution } from '../src/meeting-automation-runtime.js';
import type { MeetingMinutesContextReceipt } from '../src/meeting-minutes-context-receipt.js';
import type { MeetingSourceSyncResult } from '../src/meeting-source-sync.js';

type MemoryRepository = DurableMeetingRepository & { persisted: number; transactions: number };

/**
 * In-memory host that honours the documented contract: transactions run one at a time,
 * and a failed transaction rolls the ledger back to the state it started from.
 */
function memoryRepository(ledger: Record<string, unknown> = {}): MemoryRepository {
  let tail: Promise<unknown> = Promise.resolve();
  const host: MemoryRepository = {
    ledger,
    persisted: 0,
    transactions: 0,
    transaction<T>(execute: () => Promise<T>): Promise<T> {
      const run = tail.then(async () => {
        host.transactions += 1;
        const snapshot = structuredClone(ledger);
        try {
          return await execute();
        } catch (error) {
          for (const key of Object.keys(ledger)) delete ledger[key];
          Object.assign(ledger, snapshot);
          throw error;
        }
      });
      tail = run.then(() => undefined, () => undefined);
      return run;
    },
    _persist() {
      host.persisted += 1;
    },
  };
  return host;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function sourceResult(key: string, marker = 'first'): MeetingSourceSyncResult {
  return {
    schema_version: 'meeting-source-sync.v1',
    idempotency_key: key,
    provider: 'fixture',
    artifacts: [],
    clusters: [],
    cursor: { marker },
    synced_at: '2026-01-01T00:00:00.000Z',
    fingerprint: `fp-${marker}`,
  } as unknown as MeetingSourceSyncResult;
}

function receipt(id: string, marker = 'first'): MeetingMinutesContextReceipt {
  return { receipt_id: id, marker } as unknown as MeetingMinutesContextReceipt;
}

function execution(recordId: string, key: string): MeetingAutomationRuntimeExecution {
  return {
    record: {
      record_id: recordId,
      idempotency_key: key,
      fingerprint: 'fp',
      org_id: 'org-1',
      project_id: 'project-1',
      state: 'waiting_human',
      review_package: {},
      verified_loop_intents: [],
      created_at: '2026-01-01T00:00:00.000Z',
      actor_id: null,
    },
    attempts: 1,
    workflow: null,
    knowledge: null,
  };
}

describe('createDurableMeetingClaimLedger', () => {
  it('rejects an unsupported kind', () => {
    expect(() => createDurableMeetingClaimLedger({
      repository: memoryRepository(),
      kind: 'other' as 'source',
    })).toThrow(TypeError);
  });

  it('rejects a blank claim key before opening a transaction', () => {
    const host = memoryRepository();
    const ledger = createDurableMeetingClaimLedger({ repository: host, kind: 'source' });
    expect(() => ledger.claimOrReplay({
      idempotency_key: '   ',
      fingerprint: 'fp',
      execute: () => sourceResult('x'),
    })).toThrow('meeting source claim key is required');
    expect(host.transactions).toBe(0);
  });

  it('persists the first claim and replays later claims without running execute again', async () => {
    const host = memoryRepository();
    const ledger = createDurableMeetingClaimLedger({ repository: host, kind: 'source' });
    let calls = 0;
    const request = {
      idempotency_key: 'sync-1',
      fingerprint: 'fp',
      execute: () => {
        calls += 1;
        return sourceResult('sync-1', `call-${calls}`);
      },
    };

    const first = await ledger.claimOrReplay(request);
    const second = await ledger.claimOrReplay({ ...request, idempotency_key: '  sync-1  ' });

    expect(first.status).toBe('persisted');
    expect(second.status).toBe('replayed');
    expect(calls).toBe(1);
    expect(second.result).toEqual(first.result);
    expect(second.result.cursor).toEqual({ marker: 'call-1' });
    expect(host.persisted).toBe(1);
    expect(await ledger.findByIdempotencyKey!('sync-1')).toEqual(first.result);
    expect(await ledger.findByIdempotencyKey!('missing')).toBeNull();
  });

  it('lets only one of two concurrent claims for the same key execute', async () => {
    const ledger = createDurableMeetingClaimLedger({ repository: memoryRepository(), kind: 'source' });
    let calls = 0;
    const gate = deferred<void>();
    const request = {
      idempotency_key: 'sync-race',
      fingerprint: 'fp',
      execute: async () => {
        calls += 1;
        await gate.promise;
        return sourceResult('sync-race');
      },
    };

    const both = Promise.all([ledger.claimOrReplay(request), ledger.claimOrReplay(request)]);
    gate.resolve();
    const statuses = (await both).map(result => result.status).sort();

    expect(statuses).toEqual(['persisted', 'replayed']);
    expect(calls).toBe(1);
  });

  it('raises an idempotency conflict when the same key arrives with a different fingerprint', async () => {
    const ledger = createDurableMeetingClaimLedger({ repository: memoryRepository(), kind: 'source' });
    await ledger.claimOrReplay({ idempotency_key: 'sync-2', fingerprint: 'fp-a', execute: () => sourceResult('sync-2') });

    await expect(ledger.claimOrReplay({
      idempotency_key: 'sync-2',
      fingerprint: 'fp-b',
      execute: () => sourceResult('sync-2', 'second'),
    })).rejects.toMatchObject({ code: 'idempotency_conflict', key: 'sync-2' });
  });

  it('keeps claims and reads inside the scope they were committed with', async () => {
    const ledger = createDurableMeetingClaimLedger({ repository: memoryRepository(), kind: 'receipt' });
    const scope = { project_id: 'project-1' };
    await ledger.claimOrReplay({ receipt_id: 'r-1', fingerprint: 'fp', scope, execute: () => receipt('r-1') });

    await expect(ledger.claimOrReplay({
      receipt_id: 'r-1',
      fingerprint: 'fp',
      scope: { project_id: 'project-2' },
      execute: () => receipt('r-1', 'other'),
    })).rejects.toMatchObject({ code: 'idempotency_conflict' });
    await expect(ledger.get('r-1', { project_id: 'project-2' })).rejects.toMatchObject({ code: 'idempotency_conflict' });
    await expect(ledger.get('r-1')).rejects.toMatchObject({ code: 'idempotency_conflict' });
    expect(await ledger.get('r-1', { project_id: 'project-1' })).toEqual(receipt('r-1'));
  });

  it('releases the claim when execute fails so a retry can persist', async () => {
    const host = memoryRepository();
    const ledger = createDurableMeetingClaimLedger({ repository: host, kind: 'source' });

    await expect(ledger.claimOrReplay({
      idempotency_key: 'sync-3',
      fingerprint: 'fp',
      execute: () => {
        throw new Error('provider down');
      },
    })).rejects.toThrow('provider down');
    expect(await ledger.findByIdempotencyKey!('sync-3')).toBeNull();
    expect(host.persisted).toBe(0);

    const retry = await ledger.claimOrReplay({ idempotency_key: 'sync-3', fingerprint: 'fp', execute: () => sourceResult('sync-3') });
    expect(retry.status).toBe('persisted');
    expect(host.persisted).toBe(1);
  });

  it('refuses to commit a claim that produced no durable value', async () => {
    const ledger = createDurableMeetingClaimLedger({ repository: memoryRepository(), kind: 'source' });

    await expect(ledger.claimOrReplay({
      idempotency_key: 'sync-4',
      fingerprint: 'fp',
      execute: () => null as unknown as MeetingSourceSyncResult,
    })).rejects.toThrow('meeting source claim completed without a durable value');
    expect(await ledger.findByIdempotencyKey!('sync-4')).toBeNull();
  });

  it('only accepts save inside an open claim and prefers the saved value over the return value', async () => {
    const ledger = createDurableMeetingClaimLedger({ repository: memoryRepository(), kind: 'receipt' });
    await expect(ledger.put(receipt('r-2'))).rejects.toThrow('meeting receipt save must run inside claimOrReplay');

    const outcome = await ledger.claimOrReplay({
      receipt_id: 'r-2',
      fingerprint: 'fp',
      scope: null,
      execute: async () => {
        await ledger.put(receipt('r-2', 'saved'));
        return receipt('r-2', 'returned');
      },
    });

    expect(outcome.receipt).toEqual(receipt('r-2', 'saved'));
    expect(await ledger.readback('r-2')).toEqual(receipt('r-2', 'saved'));
  });

  it('returns copies so callers cannot change committed entries', async () => {
    const ledger = createDurableMeetingClaimLedger({ repository: memoryRepository(), kind: 'source' });
    const first = await ledger.claimOrReplay({ idempotency_key: 'sync-5', fingerprint: 'fp', execute: () => sourceResult('sync-5') });
    (first.result.cursor as Record<string, unknown>).marker = 'mutated';
    const read = await ledger.findByIdempotencyKey!('sync-5');
    (read!.cursor as Record<string, unknown>).marker = 'mutated-again';

    expect((await ledger.findByIdempotencyKey!('sync-5'))?.cursor).toEqual({ marker: 'first' });
  });

  it('reads automation entries back by record id but not through the key lookup', async () => {
    const ledger = createDurableMeetingClaimLedger({ repository: memoryRepository(), kind: 'automation' });
    const scope = { org_id: 'org-1', project_id: 'project-1' };
    await ledger.claimOrReplay({ idempotency_key: 'auto-1', fingerprint: 'fp', scope, execute: () => execution('rec-1', 'auto-1') });

    expect(await ledger.readback('rec-1', scope)).toEqual(execution('rec-1', 'auto-1').record);
    expect(await ledger.readback('auto-1', scope)).toBeNull();
    expect(await ledger.findByIdempotencyKey!('auto-1', scope)).toEqual(execution('rec-1', 'auto-1').record);
    expect(await ledger.findByIdempotencyKey!('rec-1', scope)).toBeNull();
  });

  it('keeps separate namespaces apart in one repository', async () => {
    const host = memoryRepository();
    const left = createDurableMeetingClaimLedger({ repository: host, kind: 'source', namespace: 'left' });
    const right = createDurableMeetingClaimLedger({ repository: host, kind: 'source', namespace: 'right' });
    await left.claimOrReplay({ idempotency_key: 'shared', fingerprint: 'fp', execute: () => sourceResult('shared') });

    expect(await right.findByIdempotencyKey!('shared')).toBeNull();
    expect((await right.claimOrReplay({
      idempotency_key: 'shared',
      fingerprint: 'other',
      execute: () => sourceResult('shared', 'right'),
    })).status).toBe('persisted');
    expect(Object.keys(host.ledger).sort()).toEqual(['left', 'right']);
  });

  it('stores keys such as __proto__ as plain entries', async () => {
    const host = memoryRepository();
    const ledger = createDurableMeetingClaimLedger({ repository: host, kind: 'source' });
    const first = await ledger.claimOrReplay({ idempotency_key: '__proto__', fingerprint: 'fp', execute: () => sourceResult('__proto__') });

    expect(first.status).toBe('persisted');
    expect(Object.hasOwn(host.ledger.meeting_common_claims as object, '__proto__')).toBe(true);
    expect(({} as Record<string, unknown>).fingerprint).toBeUndefined();
    expect((await ledger.claimOrReplay({ idempotency_key: '__proto__', fingerprint: 'fp', execute: () => sourceResult('__proto__') })).status)
      .toBe('replayed');
  });
});

describe('createDurableMeetingRunOnce', () => {
  it('validates the effect key and the effect', async () => {
    const runOnce = createDurableMeetingRunOnce({ repository: memoryRepository() });
    await expect(runOnce('  ', () => 1)).rejects.toThrow('meeting outbox effect key is required');
    await expect(runOnce('k', 'nope' as unknown as () => number)).rejects.toThrow(TypeError);
  });

  it('runs an effect once and returns the stored value to later callers', async () => {
    const host = memoryRepository();
    const runOnce = createDurableMeetingRunOnce({ repository: host });
    let calls = 0;
    const effect = () => {
      calls += 1;
      return { sent: calls };
    };

    expect(await runOnce('notify-1', effect)).toEqual({ sent: 1 });
    expect(await runOnce(' notify-1 ', effect)).toEqual({ sent: 1 });
    expect(calls).toBe(1);
    const entry = (host.ledger.meeting_common_outbox as Record<string, Record<string, unknown>>)['notify-1'];
    expect(entry).toMatchObject({ status: 'succeeded', value: { sent: 1 } });
    expect(typeof entry.worker_id).toBe('string');
  });

  it('records a failure, rethrows it, and lets a retry converge on success', async () => {
    const host = memoryRepository();
    const runOnce = createDurableMeetingRunOnce({ repository: host });

    await expect(runOnce('notify-2', () => {
      throw new Error('smtp down');
    })).rejects.toThrow('smtp down');
    expect((host.ledger.meeting_common_outbox as Record<string, unknown>)['notify-2'])
      .toMatchObject({ status: 'failed', error: { name: 'Error', message: 'smtp down' } });

    expect(await runOnce('notify-2', () => 'delivered')).toBe('delivered');
    expect(await runOnce('notify-2', () => 'again')).toBe('delivered');
  });

  it('records non-Error throws as text', async () => {
    const host = memoryRepository();
    const runOnce = createDurableMeetingRunOnce({ repository: host });

    await expect(runOnce('notify-3', () => {
      throw 'plain';
    })).rejects.toBe('plain');
    expect((host.ledger.meeting_common_outbox as Record<string, unknown>)['notify-3'])
      .toMatchObject({ status: 'failed', error: { name: 'Error', message: 'plain' } });
  });

  it('makes a concurrent caller wait for the running effect instead of running it twice', async () => {
    const host = memoryRepository();
    const first = createDurableMeetingRunOnce({ repository: host, waitMs: 2000 });
    const second = createDurableMeetingRunOnce({ repository: host, waitMs: 2000 });
    const gate = deferred<string>();
    let calls = 0;

    const running = first('notify-4', () => {
      calls += 1;
      return gate.promise;
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const waiting = second('notify-4', () => {
      calls += 1;
      return 'second';
    });
    gate.resolve('first');

    await expect(Promise.all([running, waiting])).resolves.toEqual(['first', 'first']);
    expect(calls).toBe(1);
  });

  it('gives up with outbox_effect_pending when the running effect does not finish in time', async () => {
    const host = memoryRepository();
    const owner = createDurableMeetingRunOnce({ repository: host });
    const waiter = createDurableMeetingRunOnce({ repository: host, waitMs: 60 });
    const gate = deferred<string>();

    const running = owner('notify-5', () => gate.promise);
    await new Promise(resolve => setTimeout(resolve, 10));
    await expect(waiter('notify-5', () => 'never')).rejects.toMatchObject({
      code: 'outbox_effect_pending',
      effect_key: 'notify-5',
    });

    gate.resolve('late');
    await expect(running).resolves.toBe('late');
    expect(await waiter('notify-5', () => 'never')).toBe('late');
  });

  it('lets a waiter take over and run its own effect once when the running effect fails', async () => {
    const host = memoryRepository();
    const owner = createDurableMeetingRunOnce({ repository: host });
    const waiter = createDurableMeetingRunOnce({ repository: host, waitMs: 2000 });
    const gate = deferred<string>();
    let ownerCalls = 0;
    let waiterCalls = 0;

    const running = owner('notify-6', () => {
      ownerCalls += 1;
      return gate.promise;
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    const waiting = waiter('notify-6', () => {
      waiterCalls += 1;
      return 'recovered';
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(waiterCalls).toBe(0);
    gate.reject(new Error('boom'));

    await expect(running).rejects.toThrow('boom');
    await expect(waiting).resolves.toBe('recovered');
    expect(ownerCalls).toBe(1);
    expect(waiterCalls).toBe(1);
    expect((host.ledger.meeting_common_outbox as Record<string, unknown>)['notify-6'])
      .toMatchObject({ status: 'succeeded', attempt: 2, value: 'recovered' });
    expect(await owner('notify-6', () => 'never')).toBe('recovered');
  });

  it('keeps different effect keys and namespaces independent', async () => {
    const host = memoryRepository();
    const left = createDurableMeetingRunOnce({ repository: host, namespace: 'left_outbox' });
    const right = createDurableMeetingRunOnce({ repository: host, namespace: 'right_outbox' });

    expect(await left('k', () => 'left')).toBe('left');
    expect(await left('k2', () => 'left-2')).toBe('left-2');
    expect(await right('k', () => 'right')).toBe('right');
    // Each effect is saved three times: claimed, started, succeeded.
    expect(host.persisted).toBe(9);
  });
});
