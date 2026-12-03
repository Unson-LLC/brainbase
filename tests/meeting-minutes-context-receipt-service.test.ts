import { expect, it, vi } from 'vitest';
import {
  createDurableMeetingClaimLedger,
  createDurableMeetingRunOnce,
  type DurableMeetingRepository,
} from '../src/meeting-common-core-durable-ledger.js';
import { createMeetingMinutesContextReceiptService } from '../src/meeting-minutes-context-receipt-service.js';

function repository(ledger: Record<string, unknown> = {}): DurableMeetingRepository {
  let tail = Promise.resolve();
  return {
    ledger,
    transaction(execute) {
      const result = tail.then(execute);
      tail = result.then(() => undefined, () => undefined);
      return result;
    },
  };
}

it('resolves once, then reads and replays the committed receipt through a new service', async () => {
  const store = repository();
  const identity = { run_id: 'run-1', project_code: 'test', transcript_sha256: 'a'.repeat(64) };
  const graph = vi.fn(() => ({ entities: [] }));
  const authorize = vi.fn();
  const scope = { project_id: 'project-1' };
  const createService = (host: DurableMeetingRepository) => createMeetingMinutesContextReceiptService({
    graph,
    tasks: () => [],
    actor: { resolve: () => ({}) },
    auth: { authorize },
    tenant: { authorize },
    project: { authorize },
    repository: createDurableMeetingClaimLedger({ repository: host, kind: 'receipt' }),
    scope,
  });
  const service = createService(store);
  const [receipt, replay] = await Promise.all([service.create(identity), service.create(identity)]);
  expect(receipt.status).toBe('confirmed_empty');
  expect(replay).toEqual(receipt);
  expect(graph).toHaveBeenCalledTimes(1);

  const reopened = repository(structuredClone(store.ledger));
  const reopenedService = createService(reopened);
  await expect(reopenedService.read(receipt.receipt_id, identity)).resolves.toEqual(receipt);
  await expect(reopenedService.create(identity)).resolves.toEqual(receipt);
  await expect(reopenedService.read(receipt.receipt_id, { ...identity, run_id: 'other' }))
    .rejects.toMatchObject({ code: 'meeting_minutes_context_identity_mismatch' });
  expect(graph).toHaveBeenCalledTimes(1);
  expect(authorize).toHaveBeenCalledTimes(15);

  const ledger = createDurableMeetingClaimLedger({ repository: reopened, kind: 'receipt' });
  await expect(ledger.get(receipt.receipt_id, { project_id: 'other' }))
    .rejects.toMatchObject({ code: 'idempotency_conflict' });
  await expect(ledger.claimOrReplay({
    receipt_id: receipt.receipt_id, scope, fingerprint: 'other', execute: () => receipt,
  })).rejects.toMatchObject({ code: 'idempotency_conflict' });
});

it('retries failed outbox effects and replays the successful result across workers', async () => {
  const store = repository();
  const runOnce = createDurableMeetingRunOnce({ repository: store });
  const anotherWorker = createDurableMeetingRunOnce({ repository: store });
  const effect = vi.fn().mockRejectedValueOnce(new Error('retry me')).mockResolvedValue('saved');
  await expect(runOnce('__proto__', effect)).rejects.toThrow('retry me');
  await expect(Promise.all([runOnce('__proto__', effect), anotherWorker('__proto__', effect)]))
    .resolves.toEqual(['saved', 'saved']);
  const reopenedWorker = createDurableMeetingRunOnce({ repository: repository(structuredClone(store.ledger)) });
  await expect(reopenedWorker('__proto__', effect)).resolves.toBe('saved');
  expect(effect).toHaveBeenCalledTimes(2);
});
