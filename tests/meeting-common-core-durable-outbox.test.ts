import { expect, it, vi } from 'vitest';
import {
  createDurableMeetingRunOnce,
  type DurableMeetingRepository,
} from '../src/meeting-common-core-durable-ledger.js';

type Ledger = Record<string, unknown>;

function repository(ledger: Ledger = {}, { failOnCall }: { failOnCall?: number } = {}): DurableMeetingRepository {
  let tail = Promise.resolve();
  let calls = 0;
  return {
    ledger,
    transaction(execute) {
      calls += 1;
      const call = calls;
      const result = tail.then(() => {
        // Simulates the worker process stopping at this transaction: nothing after it runs.
        if (call === failOnCall) throw Object.assign(new Error('worker stopped'), { code: 'worker_stopped' });
        return execute();
      });
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

/** What a new worker reads back after the previous one stopped: the serialized ledger only. */
const persisted = (store: DurableMeetingRepository): Ledger => JSON.parse(JSON.stringify(store.ledger));
const outbox = (ledger: Ledger) => ledger.meeting_common_outbox as Record<string, Record<string, unknown>>;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Time passes past every stored lease. */
function expireLeases(ledger: Ledger): Ledger {
  for (const entry of Object.values(outbox(ledger))) entry.lease_expires_at = new Date(Date.now() - 1).toISOString();
  return ledger;
}

async function stopInsideEffect(): Promise<Ledger> {
  const first = repository();
  const run = createDurableMeetingRunOnce({ repository: first, waitMs: 0 });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  void run('effect-1', () => {
    started();
    return new Promise(() => {});
  });
  await ready;
  return persisted(first);
}

it('re-runs an effect whose worker stopped after claiming but before starting it', async () => {
  // Transaction 1 claims the key; the worker stops at transaction 2, before the effect.
  const first = repository({}, { failOnCall: 2 });
  const firstEffect = vi.fn(() => 'never');
  await expect(createDurableMeetingRunOnce({ repository: first, waitMs: 0 })('effect-1', firstEffect))
    .rejects.toMatchObject({ code: 'worker_stopped' });
  expect(firstEffect).not.toHaveBeenCalled();
  const ledger = persisted(first);
  expect(outbox(ledger)['effect-1']).toMatchObject({ status: 'pending', stage: 'claimed', attempt: 1 });

  const reopened = repository(ledger);
  const effect = vi.fn(() => 'saved');
  // While the lease is live the claim still belongs to the stopped worker.
  const retry = createDurableMeetingRunOnce({ repository: reopened, waitMs: 0, leaseMs: 60_000 });
  await expect(retry('effect-1', effect)).rejects.toMatchObject({ code: 'outbox_effect_pending' });
  expect(effect).not.toHaveBeenCalled();

  expireLeases(reopened.ledger);
  const afterLease = createDurableMeetingRunOnce({ repository: reopened, waitMs: 0 });
  await expect(afterLease('effect-1', effect)).resolves.toBe('saved');
  await expect(afterLease('effect-1', effect)).resolves.toBe('saved');
  expect(effect).toHaveBeenCalledTimes(1);
  expect(outbox(reopened.ledger)['effect-1']).toMatchObject({ status: 'succeeded', attempt: 2, value: 'saved' });

  // A second reopen replays the committed result.
  const again = createDurableMeetingRunOnce({ repository: repository(persisted(reopened)), waitMs: 0 });
  await expect(again('effect-1', effect)).resolves.toBe('saved');
  expect(effect).toHaveBeenCalledTimes(1);
});

it('takes over an expired claim after waiting for its lease', async () => {
  const first = repository({}, { failOnCall: 2 });
  await expect(createDurableMeetingRunOnce({ repository: first, waitMs: 0, leaseMs: 40 })('effect-1', () => 'never'))
    .rejects.toMatchObject({ code: 'worker_stopped' });
  const effect = vi.fn(() => 'saved');
  const retry = createDurableMeetingRunOnce({ repository: repository(persisted(first)), waitMs: 2_000, leaseMs: 40 });
  await expect(retry('effect-1', effect)).resolves.toBe('saved');
  expect(effect).toHaveBeenCalledTimes(1);
});

it('never re-runs an effect that may have run when its worker stopped before committing the result', async () => {
  const ledger = await stopInsideEffect();
  expect(outbox(ledger)['effect-1']).toMatchObject({ status: 'pending', stage: 'started' });

  const reopened = repository(ledger);
  const effect = vi.fn(() => 'twice');
  const live = createDurableMeetingRunOnce({ repository: reopened, waitMs: 0, leaseMs: 60_000 });
  await expect(live('effect-1', effect)).rejects.toMatchObject({ code: 'outbox_effect_pending' });

  expireLeases(reopened.ledger);
  const expired = createDurableMeetingRunOnce({ repository: reopened, waitMs: 0 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    await expect(expired('effect-1', effect)).rejects.toMatchObject({ code: 'outbox_effect_outcome_unknown', effect_key: 'effect-1' });
  }
  expect(effect).not.toHaveBeenCalled();
  expect(outbox(reopened.ledger)['effect-1'].status).toBe('unknown');

  // The unknown state survives another reopen; a waiting worker gets the same answer at once.
  const later = createDurableMeetingRunOnce({ repository: repository(persisted(reopened)), waitMs: 5_000 });
  await expect(later('effect-1', effect)).rejects.toMatchObject({ code: 'outbox_effect_outcome_unknown' });
  expect(effect).not.toHaveBeenCalled();
});

it('treats a stage-less pending entry from the earlier adapter as an unknown outcome', async () => {
  const ledger: Ledger = {
    meeting_common_outbox: { 'effect-1': { status: 'pending', worker_id: 'old', claimed_at: '2026-12-01T00:00:00.000Z' } },
  };
  const effect = vi.fn(() => 'twice');
  await expect(createDurableMeetingRunOnce({ repository: repository(ledger), waitMs: 0 })('effect-1', effect))
    .rejects.toMatchObject({ code: 'outbox_effect_outcome_unknown' });
  expect(effect).not.toHaveBeenCalled();
});

it('commits the host reconciliation instead of running an unknown effect again', async () => {
  const reopened = repository(expireLeases(await stopInsideEffect()));
  const effect = vi.fn(() => 'twice');
  const reconcile = vi.fn(() => ({ executed: true as const, value: 'found' }));
  const run = createDurableMeetingRunOnce({ repository: reopened, waitMs: 0, reconcile });
  await expect(run('effect-1', effect)).resolves.toBe('found');
  await expect(run('effect-1', effect)).resolves.toBe('found');
  expect(effect).not.toHaveBeenCalled();
  expect(reconcile).toHaveBeenCalledTimes(1);
  expect(outbox(reopened.ledger)['effect-1']).toMatchObject({ status: 'succeeded', value: 'found' });
});

it('runs an unknown effect once when the host confirms it never happened', async () => {
  const reopened = repository(expireLeases(await stopInsideEffect()));
  const effect = vi.fn(() => 'saved');
  const reconcile = vi.fn(() => ({ executed: false as const }));
  const run = createDurableMeetingRunOnce({ repository: reopened, waitMs: 0, reconcile });
  const other = createDurableMeetingRunOnce({ repository: reopened, waitMs: 2_000, leaseMs: 60_000, reconcile });
  await expect(Promise.all([run('effect-1', effect), other('effect-1', effect)])).resolves.toEqual(['saved', 'saved']);
  expect(effect).toHaveBeenCalledTimes(1);
  expect(outbox(reopened.ledger)['effect-1']).toMatchObject({ status: 'succeeded', attempt: 2 });
});

it('keeps the result of a slow owner whose lease expired while the effect was running', async () => {
  const store = repository();
  const owner = createDurableMeetingRunOnce({ repository: store, waitMs: 0, leaseMs: 0 });
  const other = createDurableMeetingRunOnce({ repository: store, waitMs: 0, leaseMs: 0 });
  let finish!: (value: string) => void;
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  const effect = vi.fn(() => {
    started();
    return new Promise<string>((resolve) => { finish = resolve; });
  });
  const running = owner('effect-1', effect);
  await ready;
  await expect(other('effect-1', effect)).rejects.toMatchObject({ code: 'outbox_effect_outcome_unknown' });
  finish('saved');
  await expect(running).resolves.toBe('saved');
  await expect(other('effect-1', effect)).resolves.toBe('saved');
  expect(effect).toHaveBeenCalledTimes(1);
});

it('does not start the effect when another worker took the claim over first', async () => {
  const store = repository();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const slowStore: DurableMeetingRepository = {
    ledger: store.ledger,
    transaction: async (execute) => {
      const result = await store.transaction(execute);
      await gate;
      return result;
    },
  };
  const effect = vi.fn(() => 'saved');
  // The first worker claims, then stalls before recording the start.
  const stalled = createDurableMeetingRunOnce({ repository: slowStore, waitMs: 0, leaseMs: 0 })('effect-1', effect);
  await sleep(5);
  const winner = createDurableMeetingRunOnce({ repository: store, waitMs: 0, leaseMs: 0 });
  await expect(winner('effect-1', effect)).resolves.toBe('saved');
  release();
  await expect(stalled).resolves.toBe('saved');
  expect(effect).toHaveBeenCalledTimes(1);
});

it('validates its lease and reconcile options', () => {
  expect(() => createDurableMeetingRunOnce({ repository: repository(), leaseMs: -1 })).toThrow(TypeError);
  expect(() => createDurableMeetingRunOnce({ repository: repository(), reconcile: 'no' as never })).toThrow(TypeError);
});
