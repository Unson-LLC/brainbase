import { performance } from 'node:perf_hooks';

export interface ReceiptQueueEntry {
  id: string;
  group: string;
  observedAtMs: number;
}

interface Closed {
  phase: 'closed';
  failures: number;
  cursor: string | null;
}

interface Open {
  phase: 'open';
  retryAtMs: number;
  cooldownMs: number;
  cursor: string | null;
}

// Half-open exists only while the exclusive owner is sending a probe.
// Its next open deadline is persisted before the probe starts.
export type ReceiptSenderState = Closed | Open;

export type RecordedReceiptOutcome =
  | { kind: 'delivered' | 'permanent' }
  | { kind: 'retry'; retryAfterMs?: number };

export type ReceiptSendResult = RecordedReceiptOutcome | { kind: 'fatal'; code: string };

export interface ReceiptSenderPolicy {
  failureThreshold: number;
  baseCooldownMs: number;
  maxCooldownMs: number;
  budgetMs: number;
  attemptMs: number;
  limit: number;
}

export interface ReceiptSenderPort<Entry extends ReceiptQueueEntry> {
  /** Hold a crash-released exclusive lock across the whole operation. */
  withExclusive<T>(run: () => Promise<T>): Promise<T | 'busy'>;
  /** Return undefined for an absent file, null for unreadable JSON, and throw on I/O errors. */
  loadState(): unknown;
  /** Atomically replace the state before returning. */
  saveState(state: ReceiptSenderState): void;
  /** Read the current hot queue while the exclusive lock is held. */
  list(): Iterable<Entry>;
  /** Use the stable entry ID and settle promptly on abort. Throws count as transport retries. */
  send(entry: Entry, signal: AbortSignal): Promise<ReceiptSendResult>;
  /** Commit the outcome. A retry must leave a deliverable payload and its stable ID. */
  record(entry: Entry, outcome: RecordedReceiptOutcome): void;
}

export type ReceiptSenderSummary = {
  attempted: number;
  recovered?: 'corrupt-state';
} & (
  | { stop: 'open' | 'budget' | 'limit' | 'empty' }
  | { stop: 'fatal'; fatalCode: string }
);

function closed(cursor: string | null = null, failures = 0): Closed {
  return { phase: 'closed', failures, cursor };
}

function readState(value: unknown, policy: ReceiptSenderPolicy): ReceiptSenderState | null {
  if (value === undefined) return closed();
  if (value === null || typeof value !== 'object' || !('cursor' in value)) return null;
  const cursor = value.cursor;
  if (cursor !== null && typeof cursor !== 'string') return null;
  if ('phase' in value && value.phase === 'closed' && 'failures' in value
    && typeof value.failures === 'number' && Number.isSafeInteger(value.failures)
    && value.failures >= 0) {
    return closed(cursor, Math.min(value.failures, policy.failureThreshold - 1));
  }
  if ('phase' in value && value.phase === 'open' && 'retryAtMs' in value && 'cooldownMs' in value
    && typeof value.retryAtMs === 'number' && Number.isSafeInteger(value.retryAtMs) && value.retryAtMs >= 0
    && typeof value.cooldownMs === 'number' && Number.isSafeInteger(value.cooldownMs)
    && value.cooldownMs > 0) {
    const cooldownMs = Math.max(policy.baseCooldownMs, Math.min(value.cooldownMs, policy.maxCooldownMs));
    return { phase: 'open', cursor, retryAtMs: value.retryAtMs, cooldownMs };
  }
  return null;
}

/** Convert Retry-After delta-seconds or an HTTP-date to a nonnegative delay. */
export function receiptRetryAfterMs(header: string | null, nowMs: number): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) {
    return Math.min(Number(value) * 1000, Number.MAX_SAFE_INTEGER - nowMs);
  }
  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*[ ,]/i.test(value)) return undefined;
  const asctime = /^[a-z]{3} [a-z]{3} {1,2}\d{1,2} \d{2}:\d{2}:\d{2} \d{4}$/i.test(value);
  const stamp = Date.parse(asctime ? value + ' GMT' : value);
  return Number.isFinite(stamp) ? Math.max(0, stamp - nowMs) : undefined;
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Partition by group and retain the newest entries, with stable ID tie-breaking. */
export function partitionReceiptQueue<Entry extends ReceiptQueueEntry>(
  entries: Iterable<Entry>,
  hotPerGroup: number
): { hot: Map<string, Entry[]>; archive: Entry[] } {
  if (!Number.isSafeInteger(hotPerGroup) || hotPerGroup < 1) throw new RangeError('invalid hot queue limit');
  const hot = new Map<string, Entry[]>();
  for (const entry of entries) {
    const group = hot.get(entry.group);
    if (group) group.push(entry);
    else hot.set(entry.group, [entry]);
  }
  const archive: Entry[] = [];
  for (const group of hot.values()) {
    group.sort((left, right) => right.observedAtMs - left.observedAtMs || compareText(left.id, right.id));
    for (const entry of group.splice(hotPerGroup)) archive.push(entry);
  }
  return { hot, archive };
}

function* byGroupRound<Entry extends ReceiptQueueEntry>(entries: Iterable<Entry>, cursor: string | null) {
  const { hot } = partitionReceiptQueue(entries, Number.MAX_SAFE_INTEGER);
  const groups = [...hot.keys()].sort(compareText);
  const start = cursor === null ? 0 : groups.findIndex(group => group > cursor);
  const order = start > 0 ? [...groups.slice(start), ...groups.slice(0, start)] : groups;
  for (let depth = 0, remaining = order; remaining.length; depth += 1) {
    for (const group of remaining) yield hot.get(group)![depth];
    remaining = remaining.filter(group => hot.get(group)!.length > depth + 1);
  }
}

function open(
  cursor: string,
  cooldownMs: number,
  nowMs: number,
  delayMs = cooldownMs
): Open {
  return {
    phase: 'open',
    cursor,
    cooldownMs,
    retryAtMs: nowMs + Math.min(delayMs, Number.MAX_SAFE_INTEGER - nowMs)
  };
}

export async function scheduleReceiptDelivery<Entry extends ReceiptQueueEntry>(
  port: ReceiptSenderPort<Entry>,
  policy: ReceiptSenderPolicy,
  clock = { wall: Date.now, monotonic: () => performance.now() }
): Promise<ReceiptSenderSummary | 'busy'> {
  if (![policy.failureThreshold, policy.baseCooldownMs, policy.maxCooldownMs, policy.budgetMs,
    policy.attemptMs, policy.limit].every(value => Number.isSafeInteger(value) && value > 0)
    || policy.baseCooldownMs > policy.maxCooldownMs || policy.attemptMs > 2_147_483_647) {
    throw new RangeError('invalid receipt sender policy');
  }

  const deadline = clock.monotonic() + policy.budgetMs;
  return port.withExclusive<ReceiptSenderSummary>(async () => {
    let state = readState(port.loadState(), policy);
    if (state?.phase === 'open' && clock.wall() < state.retryAtMs) {
      return { attempted: 0, stop: 'open' };
    }
    const recovery = state === null ? { recovered: 'corrupt-state' as const } : {};
    let attempted = 0;
    for (const entry of byGroupRound(port.list(), state?.cursor ?? null)) {
      if (attempted >= policy.limit) return { attempted, stop: 'limit', ...recovery };
      const remainingMs = Math.floor(deadline - clock.monotonic());
      if (remainingMs <= 0) return { attempted, stop: 'budget', ...recovery };
      const cooldownMs = state?.phase === 'open'
        ? Math.min(policy.maxCooldownMs, state.cooldownMs * 2)
        : policy.baseCooldownMs;
      const beforeSend = state?.phase === 'closed'
        ? closed(entry.group, state.failures)
        : open(entry.group, cooldownMs, clock.wall());
      if (clock.monotonic() >= deadline) return { attempted, stop: 'budget', ...recovery };
      port.saveState(beforeSend);
      const sendMs = Math.min(policy.attemptMs, Math.floor(deadline - clock.monotonic()));
      if (sendMs <= 0) {
        // A slow state write can consume the budget before the transport starts.
        port.saveState(state ?? open(entry.group, policy.baseCooldownMs, clock.wall(), 0));
        return { attempted, stop: 'budget', ...recovery };
      }
      const signal = AbortSignal.timeout(sendMs);
      let outcome: ReceiptSendResult;
      try {
        outcome = await port.send(entry, signal);
      } catch {
        outcome = { kind: 'retry' };
      }
      attempted += 1;
      if (outcome.kind === 'fatal') {
        return { attempted, stop: 'fatal', fatalCode: outcome.code, ...recovery };
      }
      if (outcome.kind === 'retry') {
        const advertised = outcome.retryAfterMs;
        const retryAfter = typeof advertised === 'number' && Number.isFinite(advertised) && advertised >= 0
          ? Math.ceil(advertised)
          : undefined;
        outcome = retryAfter === undefined ? { kind: 'retry' } : { kind: 'retry', retryAfterMs: retryAfter };
        const failures = beforeSend.phase === 'closed' ? beforeSend.failures + 1 : policy.failureThreshold;
        if (failures >= policy.failureThreshold) {
          state = open(entry.group, cooldownMs, clock.wall(), Math.max(cooldownMs, retryAfter ?? 0));
        } else if (retryAfter !== undefined) {
          state = open(entry.group, cooldownMs, clock.wall(), retryAfter);
        } else {
          state = closed(entry.group, failures);
        }
      } else {
        state = closed(entry.group);
      }
      // Save circuit state before queue mutation. A crash can replay the same ID.
      port.saveState(state);
      port.record(entry, outcome);
      if (state.phase === 'open') return { attempted, stop: 'open', ...recovery };
    }
    return { attempted, stop: 'empty', ...recovery };
  });
}
