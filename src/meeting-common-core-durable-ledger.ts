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
  /**
   * `pending` + `stage: 'claimed'`: a worker owns the key but has not started the effect.
   * `pending` + `stage: 'started'`: the effect may have run; only its owner may commit the result.
   * `unknown`: a started effect lost its owner before the result was committed.
   */
  status: 'pending' | 'succeeded' | 'failed' | 'unknown';
  stage?: 'claimed' | 'started';
  worker_id: string;
  claim_id?: string;
  attempt?: number;
  claimed_at?: string;
  started_at?: string;
  lease_expires_at?: string;
  completed_at?: string;
  failed_at?: string;
  value?: unknown;
  error?: { name: string; message: string };
};

/** What the host found when it checked whether an effect whose outcome is unknown actually happened. */
export type DurableMeetingEffectReconciliation<T = unknown> =
  | { executed: false }
  | { executed: true; value: T };

export interface DurableMeetingRunOnceOptions extends Options {
  /** How long a caller waits for another live worker before `outbox_effect_pending`. */
  waitMs?: number;
  /**
   * How long a claim or a started effect stays owned without a result. Set it above the
   * longest effect duration. After a claim lease expires another worker may take the key
   * over, because the effect never started. After a started lease expires the outcome is
   * unknown and the effect is never re-run without `reconcile`.
   */
  leaseMs?: number;
  /**
   * Optional host check for an effect whose outcome is unknown. Return `executed: true`
   * with the stored value when the external effect already happened, or `executed: false`
   * when it surely did not, which allows one new attempt. Without it, such keys fail with
   * `outbox_effect_outcome_unknown` until the host resolves them.
   */
  reconcile?: (effectKey: string) => Promise<DurableMeetingEffectReconciliation> | DurableMeetingEffectReconciliation;
}

type Decision =
  | { kind: 'run'; claimId: string }
  | { kind: 'done'; value: unknown }
  | { kind: 'wait' }
  | { kind: 'unknown'; claimId: string | undefined };

function outboxError(message: string, code: string, key: string): Error {
  return Object.assign(new Error(message), { code, effect_key: key });
}

export function createDurableMeetingRunOnce({
  repository, namespace = 'meeting_common_outbox', waitMs = 5000, leaseMs = 60_000, reconcile,
}: DurableMeetingRunOnceOptions) {
  if (!Number.isFinite(leaseMs) || leaseMs < 0) throw new TypeError('meeting outbox leaseMs must be a non-negative number');
  if (reconcile !== undefined && typeof reconcile !== 'function') throw new TypeError('meeting outbox reconcile must be a function');
  const workerId = `${process.pid}:${randomUUID()}`;
  const entries = () => bucket<EffectEntry>(repository, namespace);
  function write(key: string, entry: EffectEntry) {
    store(entries(), key, entry);
    repository._persist?.();
  }
  const leaseUntil = (now: number) => new Date(now + leaseMs).toISOString();
  const leaseExpired = (entry: EffectEntry, now: number) => {
    const until = entry.lease_expires_at ? Date.parse(entry.lease_expires_at) : Number.NaN;
    // A pending entry without a lease predates leases; treat it as expired.
    return !Number.isFinite(until) || until <= now;
  };
  function claim(key: string, previous: EffectEntry | undefined, now: number): Decision {
    const claimId = randomUUID();
    write(key, {
      status: 'pending',
      stage: 'claimed',
      worker_id: workerId,
      claim_id: claimId,
      attempt: (previous?.attempt ?? 0) + 1,
      claimed_at: new Date(now).toISOString(),
      lease_expires_at: leaseUntil(now),
    });
    return { kind: 'run', claimId };
  }
  const ownedBy = (entry: EffectEntry | undefined, claimId: string) =>
    entry !== undefined && entry.claim_id === claimId && (entry.status === 'pending' || entry.status === 'unknown');

  // Record that the effect is about to start. A stop before this point leaves a claim
  // that another worker can take over; a stop after it leaves an unknown outcome.
  // Returns false when another worker took the claim over first.
  function markStarted(key: string, claimId: string): Promise<boolean> {
    return repository.transaction(async () => {
      const current = lookup(entries(), key);
      if (!ownedBy(current, claimId) || current?.status !== 'pending' || current.stage !== 'claimed') return false;
      const now = Date.now();
      write(key, { ...current, stage: 'started', started_at: new Date(now).toISOString(), lease_expires_at: leaseUntil(now) });
      return true;
    });
  }

  return async function runOnce<T>(effectKey: string, effect: () => T | Promise<T>): Promise<T> {
    const key = effectKey.trim();
    if (!key) throw new Error('meeting outbox effect key is required');
    if (typeof effect !== 'function') throw new TypeError('meeting outbox effect is required');
    const deadline = Date.now() + waitMs;

    let decision: Decision;
    for (;;) {
      decision = await repository.transaction(async () => {
        const current = lookup(entries(), key);
        const now = Date.now();
        if (!current || current.status === 'failed') return claim(key, current, now);
        if (current.status === 'succeeded') return { kind: 'done', value: structuredClone(current.value) };
        if (current.status === 'unknown') return { kind: 'unknown', claimId: current.claim_id };
        if (!leaseExpired(current, now)) return { kind: 'wait' };
        // The owner stopped before committing. A claim that never started is safe to take
        // over; a started (or legacy, stage-less) effect may already have happened.
        if (current.stage === 'claimed') return claim(key, current, now);
        write(key, { ...current, status: 'unknown' });
        return { kind: 'unknown', claimId: current.claim_id };
      });
      if (decision.kind === 'done') return decision.value as T;
      if (decision.kind === 'run') {
        if (await markStarted(key, decision.claimId)) break;
        continue;
      }
      if (decision.kind === 'unknown') {
        if (!reconcile) {
          throw outboxError(
            'meeting outbox effect may have run, but its result was not committed; reconcile it before retrying',
            'outbox_effect_outcome_unknown', key,
          );
        }
        const found = await reconcile(key);
        const unknownClaimId = decision.claimId;
        const resolved: Decision = await repository.transaction(async () => {
          const current = lookup(entries(), key);
          // Someone else resolved or re-claimed the key meanwhile; evaluate again.
          if (current?.status !== 'unknown' || current.claim_id !== unknownClaimId) return { kind: 'wait' };
          const now = Date.now();
          if (found?.executed === true) {
            write(key, {
              ...current,
              status: 'succeeded',
              stage: undefined,
              lease_expires_at: undefined,
              completed_at: new Date(now).toISOString(),
              value: structuredClone(found.value),
            });
            return { kind: 'done', value: structuredClone(found.value) };
          }
          if (found?.executed === false) return claim(key, current, now);
          throw new TypeError('meeting outbox reconcile must return { executed: boolean }');
        });
        if (resolved.kind === 'done') return resolved.value as T;
        if (resolved.kind === 'run') {
          decision = resolved;
          if (await markStarted(key, resolved.claimId)) break;
        }
        continue;
      }
      if (Date.now() >= deadline) {
        throw outboxError('meeting outbox effect has no successful result', 'outbox_effect_pending', key);
      }
      await setTimeout(20);
    }

    const { claimId } = decision;
    let value: T;
    try {
      value = await effect();
    } catch (error) {
      await repository.transaction(async () => {
        // Keep whatever a reconciler already decided for this key.
        if (!ownedBy(lookup(entries(), key), claimId)) return;
        write(key, {
          status: 'failed',
          worker_id: workerId,
          claim_id: claimId,
          attempt: lookup(entries(), key)?.attempt,
          failed_at: new Date().toISOString(),
          error: error instanceof Error ? { name: error.name, message: error.message } : { name: 'Error', message: String(error) },
        });
      });
      throw error;
    }
    await repository.transaction(async () => {
      const current = lookup(entries(), key);
      if (!ownedBy(current, claimId)) return;
      write(key, {
        status: 'succeeded',
        worker_id: workerId,
        claim_id: claimId,
        attempt: current?.attempt,
        completed_at: new Date().toISOString(),
        value: structuredClone(value),
      });
    });
    return value;
  };
}
