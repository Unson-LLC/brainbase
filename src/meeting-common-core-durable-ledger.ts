import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';
import { digestMeetingMinutesContext } from './meeting-minutes-context-receipt.js';
import type {
  MeetingMinutesContextReceipt,
  MeetingMinutesContextReceiptClaimRequest,
  MeetingMinutesContextReceiptPorts,
} from './meeting-minutes-context-receipt.js';
import type {
  MeetingAutomationRuntimeClaimRequest,
  MeetingAutomationRuntimeExecution,
  MeetingAutomationRuntimePorts,
  MeetingAutomationRuntimeRecord,
} from './meeting-automation-runtime.js';
import type {
  MeetingSourceSyncClaimRequest,
  MeetingSourceSyncPorts,
  MeetingSourceSyncResult,
} from './meeting-source-sync.js';

export interface DurableMeetingRepository {
  readonly ledger: Record<string, unknown>;
  transaction<T>(execute: () => Promise<T>): Promise<T>;
  _persist?(): void;
}

type Options = { repository: DurableMeetingRepository; namespace?: string };
type Kind = 'receipt' | 'source' | 'automation';
type Scope = Record<string, unknown> | null;
type ClaimRequest = MeetingMinutesContextReceiptClaimRequest | MeetingSourceSyncClaimRequest | MeetingAutomationRuntimeClaimRequest;
type Entry = {
  key: string;
  scope: Scope;
  fingerprint: string;
  committed_at: string;
  receipt?: MeetingMinutesContextReceipt;
  result?: MeetingSourceSyncResult;
  execution?: MeetingAutomationRuntimeExecution;
};
type Saved = MeetingMinutesContextReceipt | MeetingSourceSyncResult | MeetingAutomationRuntimeRecord;

function bucket<T>(repository: DurableMeetingRepository, namespace: string): Record<string, T> {
  if (!Object.hasOwn(repository.ledger, namespace)) {
    Object.defineProperty(repository.ledger, namespace, {
      value: {}, writable: true, enumerable: true, configurable: true,
    });
  }
  return repository.ledger[namespace] as Record<string, T>;
}

function lookup<T>(entries: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(entries, key) ? entries[key] : undefined;
}

function store<T>(entries: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(entries, key, { value, writable: true, enumerable: true, configurable: true });
}

function conflict(key: string, message: string): never {
  throw Object.assign(new Error(message), { code: 'idempotency_conflict', key });
}

/** The host transaction must serialize writers, commit dirty state, and roll back on failure. */
export function createDurableMeetingClaimLedger(options: Options & { kind: 'receipt' }):
  MeetingMinutesContextReceiptPorts['repository'] & { readback: MeetingMinutesContextReceiptPorts['repository']['get'] };
export function createDurableMeetingClaimLedger(options: Options & { kind: 'source' }): MeetingSourceSyncPorts['sink'];
export function createDurableMeetingClaimLedger(options: Options & { kind: 'automation' }): MeetingAutomationRuntimePorts['ledger'];
export function createDurableMeetingClaimLedger({ repository, namespace = 'meeting_common_claims', kind }: Options & { kind: Kind }): unknown {
  if (!['receipt', 'source', 'automation'].includes(kind)) throw new TypeError('unsupported meeting claim kind');
  const active = new AsyncLocalStorage<{ value?: Saved; open: boolean }>();
  const payload = (entry: Entry) => entry.execution?.record ?? entry.result ?? entry.receipt ?? null;

  function assertScope(entry: Entry, scope: Scope): void {
    if (digestMeetingMinutesContext(entry.scope) !== digestMeetingMinutesContext(scope)) {
      conflict(entry.key, 'meeting claim belongs to a different scope');
    }
  }

  function read(key: string, scope: Scope, byPayloadId: boolean) {
    return repository.transaction(async () => {
      const entries = bucket<Entry>(repository, namespace);
      const direct = kind === 'automation' && byPayloadId ? undefined : lookup(entries, key);
      const entry = direct ?? (byPayloadId ? Object.values(entries).find(candidate =>
        candidate.execution?.record.record_id === key
        || candidate.result?.idempotency_key === key
        || candidate.receipt?.receipt_id === key,
      ) : undefined);
      if (!entry) return null;
      assertScope(entry, scope);
      return structuredClone(payload(entry));
    });
  }

  async function save(value: Saved) {
    const claim = active.getStore();
    if (!claim?.open) throw new Error(`meeting ${kind} save must run inside claimOrReplay`);
    claim.value = structuredClone(value);
    return structuredClone(value);
  }

  function response(status: 'persisted' | 'replayed', entry: Entry) {
    if (kind === 'automation') return { status, execution: structuredClone(entry.execution) };
    if (kind === 'source') return { status, result: structuredClone(entry.result) };
    return { status, receipt: structuredClone(entry.receipt) };
  }

  function claimOrReplay(request: ClaimRequest) {
    const key = ('receipt_id' in request ? request.receipt_id : request.idempotency_key).trim();
    if (!key) throw new Error(`meeting ${kind} claim key is required`);
    const scope = structuredClone('scope' in request ? request.scope : null);
    return repository.transaction(async () => {
      const entries = bucket<Entry>(repository, namespace);
      const existing = lookup(entries, key);
      if (existing) {
        assertScope(existing, scope);
        if (existing.fingerprint && request.fingerprint && existing.fingerprint !== request.fingerprint) {
          conflict(key, 'meeting claim fingerprint differs for the same key');
        }
        return response('replayed', existing);
      }
      const claim: { value?: Saved; open: boolean } = { open: true };
      const executed = await active.run(claim, async () => {
        try {
          return await request.execute();
        } finally {
          claim.open = false;
        }
      });
      const entry: Entry = { key, scope, fingerprint: request.fingerprint, committed_at: new Date().toISOString() };
      if (kind === 'automation') {
        entry.execution = structuredClone(executed as MeetingAutomationRuntimeExecution);
      } else if (kind === 'source') {
        entry.result = structuredClone((claim.value ?? executed) as MeetingSourceSyncResult);
      } else {
        entry.receipt = structuredClone((claim.value ?? executed) as MeetingMinutesContextReceipt);
      }
      if (!payload(entry)) throw new Error(`meeting ${kind} claim completed without a durable value`);
      store(entries, key, entry);
      repository._persist?.();
      return response('persisted', entry);
    });
  }

  const find = (key: string, scope: Scope = null) => read(key, scope, false);
  return Object.freeze({
    claimOrReplay, save, put: save,
    readback: (key: string, scope: Scope = null) => read(key, scope, true),
    ...(kind === 'receipt' ? { get: find } : { findByIdempotencyKey: find }),
  });
}

type EffectEntry = {
  status: 'pending' | 'succeeded' | 'failed';
  worker_id: string;
  claimed_at?: string;
  completed_at?: string;
  failed_at?: string;
  value?: unknown;
  error?: { name: string; message: string };
};

export function createDurableMeetingRunOnce({
  repository, namespace = 'meeting_common_outbox', waitMs = 5000,
}: Options & { waitMs?: number }) {
  const workerId = `${process.pid}:${randomUUID()}`;
  function write(key: string, entry: EffectEntry) {
    store(bucket<EffectEntry>(repository, namespace), key, entry);
    repository._persist?.();
  }

  return async function runOnce<T>(effectKey: string, effect: () => T | Promise<T>): Promise<T> {
    const key = effectKey.trim();
    if (!key) throw new Error('meeting outbox effect key is required');
    if (typeof effect !== 'function') throw new TypeError('meeting outbox effect is required');
    const deadline = Date.now() + waitMs;
    const existing = await repository.transaction(async () => {
      const current = lookup(bucket<EffectEntry>(repository, namespace), key);
      if (current?.status === 'pending' || current?.status === 'succeeded') return structuredClone(current);
      write(key, { status: 'pending', worker_id: workerId, claimed_at: new Date().toISOString() });
      return null;
    });

    if (existing) {
      let state: EffectEntry | undefined = existing;
      while (state?.status === 'pending' && Date.now() < deadline) {
        await setTimeout(20);
        state = await repository.transaction(async () => structuredClone(lookup(bucket<EffectEntry>(repository, namespace), key)));
      }
      if (state?.status === 'succeeded') return state.value as T;
      throw Object.assign(new Error('meeting outbox effect has no successful result'), {
        code: 'outbox_effect_pending', effect_key: key,
      });
    }

    let value: T;
    try {
      value = await effect();
    } catch (error) {
      await repository.transaction(async () => write(key, {
        status: 'failed',
        worker_id: workerId,
        failed_at: new Date().toISOString(),
        error: error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) },
      }));
      throw error;
    }
    await repository.transaction(async () => write(key, {
      status: 'succeeded', worker_id: workerId, completed_at: new Date().toISOString(), value: structuredClone(value),
    }));
    return value;
  };
}
