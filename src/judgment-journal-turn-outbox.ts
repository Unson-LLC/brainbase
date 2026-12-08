import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalJson, sha256Hex } from './judgment-resolution-contract.js';

/**
 * Durable writer-side outbox for hosted Stop journal turns.
 *
 * The outbox freezes the exact POST body at the Stop boundary, assigns it a
 * contiguous position inside its `(source, scope, destination)` stream, and
 * resends it only with a later verified request of the same person and tenant.
 * Credentials are never written. An entry becomes `acked` only when the
 * receiving API returns 201 `saved` or 200 `already_saved` for the same
 * resolution and content digest. Every other outcome stays visibly un-acked.
 */
export const JUDGMENT_JOURNAL_TURN_OUTBOX_SCHEMA = 'brainbase-judgment-journal-turn-outbox-v1';
export const JUDGMENT_JOURNAL_TURN_OUTBOX_DIRNAME = 'turn-publish-outbox';

export type JudgmentJournalTurnOutboxState =
  | 'reserved' | 'pending' | 'acked' | 'conflict' | 'scope_denied' | 'invalid'
  | 'ack_mismatch' | 'expired' | 'dropped_capacity' | 'duplicate' | 'local_conflict';

const TERMINAL = new Set<JudgmentJournalTurnOutboxState>([
  'acked', 'conflict', 'scope_denied', 'invalid', 'ack_mismatch', 'expired', 'dropped_capacity', 'duplicate',
  'local_conflict',
]);

export interface JudgmentJournalTurnOutboxScope {
  tenant_id: string;
  person_id: string;
  project_code: string;
}

export interface JudgmentJournalTurnAck {
  http_status: 200 | 201;
  status: 'saved' | 'already_saved';
  resolution_id: string;
  content_digest: string;
  record_id: string;
  acked_at: string;
}

export interface JudgmentJournalTurnOutboxEntry {
  schema_version: typeof JUDGMENT_JOURNAL_TURN_OUTBOX_SCHEMA;
  generation: string;
  source: string;
  scope: JudgmentJournalTurnOutboxScope;
  destination: string;
  position: number;
  artifact_id: string;
  resolution_id: string;
  content_digest: string;
  payload_digest: string;
  state: JudgmentJournalTurnOutboxState;
  attempts: number;
  created_at: string;
  updated_at: string;
  next_attempt_at: string | null;
  last_result: string | null;
  duplicate_of?: number;
  ack?: JudgmentJournalTurnAck;
  /** When the final outcome was recorded. */
  final_at?: string;
  /** Random per reservation, so a seal can tell its position from a later record at the same number. */
  reservation_id?: string;
}

export interface JudgmentJournalTurnOutboxLimits {
  /** Maximum number of un-acked entries holding a frozen payload. */
  maxPendingEntries: number;
  /** Maximum total bytes of frozen payloads awaiting ACK. */
  maxPendingBytes: number;
  maxAttempts: number;
  maxAgeMs: number;
  baseBackoffMs: number;
  maxBackoffMs: number;
  leaseMs: number;
  /** Maximum POSTs one verified hook request may make, the new turn included. */
  maxSendsPerDrain: number;
  /**
   * Maximum position records kept on disk across all streams, markers included.
   * Settled prefixes are compacted into a per-stream summary first; beyond the
   * cap a single per-stream overflow counter records what could not be positioned.
   */
  maxLedgerEntries: number;
  /** A `reserved` record older than this is treated as a crash hole. */
  reservedStaleMs: number;
}

export const DEFAULT_JUDGMENT_JOURNAL_TURN_OUTBOX_LIMITS: JudgmentJournalTurnOutboxLimits = Object.freeze({
  maxPendingEntries: 512,
  maxPendingBytes: 64 * 1024 * 1024,
  maxAttempts: 24,
  maxAgeMs: 7 * 24 * 60 * 60 * 1000,
  baseBackoffMs: 30_000,
  maxBackoffMs: 60 * 60 * 1000,
  leaseMs: 30_000,
  maxSendsPerDrain: 4,
  maxLedgerEntries: 4096,
  reservedStaleMs: 10 * 60 * 1000,
});

export interface JudgmentJournalTurnOutboxOptions {
  root: string;
  limits?: Partial<JudgmentJournalTurnOutboxLimits>;
  now?: () => number;
}

export interface EnqueueInput {
  source: string;
  scope: JudgmentJournalTurnOutboxScope;
  destination: string;
  /** The exact POST body. Must not contain credentials. */
  body: Record<string, unknown>;
}

export type EnqueueResult =
  | { kind: 'queued' | 'existing'; streamKey: string; position: number; state: JudgmentJournalTurnOutboxState }
  /** `position` is null when the ledger cap was reached and only the overflow counter moved. */
  | { kind: 'dropped_capacity'; streamKey: string; position: number | null }
  | { kind: 'local_conflict'; streamKey: string; position: number };

export type SendOutcome =
  | { kind: 'ack'; ack: JudgmentJournalTurnAck }
  | { kind: 'retry'; result: string }
  | { kind: 'terminal'; state: Exclude<JudgmentJournalTurnOutboxState, 'acked' | 'pending' | 'reserved'>; result: string };

export interface DrainInput {
  tenantId: string;
  personId: string;
  destination: string;
  /** Called once per frozen body; the caller owns the credential and HTTP. */
  send: (body: string, entry: JudgmentJournalTurnOutboxEntry) => Promise<SendOutcome>;
  /** Entries to try first, in order. */
  prefer?: { streamKey: string; position: number }[];
  deadline?: number;
}

export interface DrainResult {
  attempted: number;
  acked: number;
  outcomes: { streamKey: string; position: number; state: JudgmentJournalTurnOutboxState; result: string | null }[];
}

export interface JudgmentJournalTurnStreamCoverage {
  stream_key: string;
  generation: string;
  source: string;
  scope: JudgmentJournalTurnOutboxScope;
  destination: string;
  next_position: number;
  /** Highest position p such that every position 0..p is acked; -1 when none. */
  local_ack_prefix: number;
  counts: Partial<Record<JudgmentJournalTurnOutboxState | 'missing', number>>;
  /** Positions that block the prefix and are not acked, with their state (compacted ones sampled). */
  gaps: { position: number; state: JudgmentJournalTurnOutboxState | 'missing' }[];
  gap_count: number;
  compacted_through: number;
  /** Turns that reached the stream while the ledger cap was full and got no position. */
  overflow_unpositioned: number;
  /** Writer-side evidence only; source completion is decided by the receiver. */
  complete: false;
}

const POSITION_FILE = /^(\d{12})\.json$/u;
const HEX = /^[a-f0-9]{64}$/u;
const pad = (position: number) => String(position).padStart(12, '0');
const iso = (ms: number) => new Date(ms).toISOString();
const code = (error: unknown) => (error as NodeJS.ErrnoException | undefined)?.code;

export function judgmentJournalTurnStreamKey(source: string, scope: JudgmentJournalTurnOutboxScope, destination: string): string {
  return sha256Hex(canonicalJson({ source, scope, destination }));
}

/** sha256 of the canonical frozen body, including events. */
export function judgmentJournalTurnPayloadDigest(body: Record<string, unknown>): string {
  return sha256Hex(canonicalJson(body));
}

/** Same definition as the receiving store's `content_digest`. */
export function judgmentJournalTurnContentDigest(body: Record<string, unknown>): string {
  return `sha256:${sha256Hex(canonicalJson({
    episode: body.episode,
    final: body.final,
    turn_input: body.turn_input ?? null,
    value_proof: body.value_proof ?? null,
    entrypoint: body.entrypoint,
    turn_ref: body.turn_ref,
  }))}`;
}

async function readJson<T>(path: string): Promise<T> {
  const value: unknown = JSON.parse(await readFile(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('judgment_journal_outbox_corrupt');
  return value as T;
}

/** Publish a fully written file at `path`, failing with EEXIST if it already exists. */
async function writeExclusive(path: string, value: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(value);
    await handle.sync();
  } finally {
    await handle.close();
  }
  try { await link(temp, path); } finally { await unlink(temp).catch(() => undefined); }
}

async function replaceAtomic(path: string, value: string): Promise<void> {
  const temp = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temp, 'wx', 0o600);
  try {
    await handle.writeFile(value);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await rename(temp, path);
}

export function createJudgmentJournalTurnOutbox(options: JudgmentJournalTurnOutboxOptions) {
  const limits: JudgmentJournalTurnOutboxLimits = { ...DEFAULT_JUDGMENT_JOURNAL_TURN_OUTBOX_LIMITS, ...options.limits };
  const now = options.now ?? Date.now;
  const streamsDir = join(options.root, 'streams');
  const streamDir = (key: string) => join(streamsDir, key);
  const entryPath = (key: string, position: number) => join(streamDir(key), 'positions', `${pad(position)}.json`);
  const payloadPath = (key: string, position: number) => join(streamDir(key), 'positions', `${pad(position)}.payload.json`);
  const leasePath = (key: string, position: number) => join(streamDir(key), 'positions', `${pad(position)}.lease`);
  /** Non-ACK outcome evidence; the first writer wins. It is not the decision; the seal is. */
  const donePath = (key: string, position: number) => join(streamDir(key), 'positions', `${pad(position)}.done.json`);
  /** ACK evidence: a matched 201/200 the sender received. It is not the decision; the seal is. */
  const ackPath = (key: string, position: number) => join(streamDir(key), 'positions', `${pad(position)}.ack.json`);
  /**
   * The one decision point of a position: created exclusively, never replaced, and the only
   * outcome coverage and compaction trust. An ACK counts only once it holds the seal, and the
   * compactor folds an outcome only after sealing it, so an ACK can never be shown and then
   * folded away. Correctness does not depend on a lease or a grace period expiring.
   */
  const sealPath = (key: string, position: number) => join(streamDir(key), 'positions', `${pad(position)}.seal.json`);
  const keyPath = (key: string, artifactId: string) => join(streamDir(key), 'keys', `${sha256Hex(artifactId)}.json`);
  /** Summaries are versioned by `settled_through`; the highest version wins, so a stale compactor cannot roll one back. */
  const summaryDir = (key: string) => join(streamDir(key), 'summaries');
  const summaryPath = (key: string, through: number) => join(summaryDir(key), `${pad(through)}.json`);
  const overflowPath = (key: string) => join(streamDir(key), 'overflow.json');

  interface StreamSummary {
    settled_through: number;
    acked_prefix: number;
    counts: Partial<Record<JudgmentJournalTurnOutboxState | 'missing', number>>;
    gap_count: number;
    gap_sample: { position: number; state: JudgmentJournalTurnOutboxState | 'missing' }[];
  }
  const EMPTY_SUMMARY: StreamSummary = { settled_through: -1, acked_prefix: -1, counts: {}, gap_count: 0, gap_sample: [] };
  const GAP_SAMPLE = 64;

  async function readOptional<T>(path: string, fallback: T): Promise<T> {
    try { return await readJson<T>(path); } catch (error) {
      if (code(error) === 'ENOENT') return fallback;
      throw error;
    }
  }
  async function readSummary(key: string): Promise<StreamSummary> {
    let names: string[];
    try { names = await readdir(summaryDir(key)); } catch (error) {
      if (code(error) === 'ENOENT') return EMPTY_SUMMARY;
      throw error;
    }
    const latest = names.map(name => POSITION_FILE.exec(name)?.[1]).filter((v): v is string => !!v).sort().at(-1);
    if (!latest) return EMPTY_SUMMARY;
    const summary = await readJson<StreamSummary>(join(summaryDir(key), `${latest}.json`));
    if (summary.settled_through !== Number(latest)) throw new Error('judgment_journal_outbox_corrupt');
    return summary;
  }
  async function writeSummary(key: string, summary: StreamSummary): Promise<void> {
    await mkdir(summaryDir(key), { recursive: true, mode: 0o700 });
    try { await writeExclusive(summaryPath(key, summary.settled_through), JSON.stringify(summary)); } catch (error) {
      if (code(error) !== 'EEXIST') throw error; // the same version was already written
    }
    // Keep only the newest two versions.
    const versions = (await readdir(summaryDir(key))).map(name => POSITION_FILE.exec(name)?.[1])
      .filter((v): v is string => !!v).sort();
    for (const old of versions.slice(0, -2)) await unlink(join(summaryDir(key), `${old}.json`)).catch(() => undefined);
  }
  /** Remove a JSON file only if it still satisfies `matches`; anything else found there is put back. */
  async function removeIf(path: string, matches: (value: Record<string, unknown>) => boolean): Promise<void> {
    const aside = `${path}.${randomUUID()}.aside`;
    try { await rename(path, aside); } catch (error) {
      if (code(error) === 'ENOENT') return;
      throw error;
    }
    let moved: Record<string, unknown>;
    try { moved = await readJson(aside); } catch { moved = {}; }
    if (!matches(moved)) await link(aside, path).catch(() => undefined);
    await unlink(aside).catch(() => undefined);
  }

  /**
   * Token lock file. A stale lock is taken over only by moving aside exactly the
   * lock that was read as expired; any other lock found there is put back.
   */
  async function acquireFileLock(path: string): Promise<string | undefined> {
    const token = randomUUID();
    const value = JSON.stringify({ token, expires_at: now() + limits.leaseMs });
    for (let round = 0; round < 3; round += 1) {
      try {
        await writeExclusive(path, value);
        return token;
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
      }
      let current: { token?: unknown; expires_at?: unknown };
      try { current = await readJson(path); } catch (error) {
        if (code(error) === 'ENOENT') continue;
        current = {};
      }
      if (typeof current.expires_at === 'number' && current.expires_at > now()) return undefined;
      if (!(await moveAsideIf(path, current.token))) return undefined;
    }
    return undefined;
  }

  /** Remove the lock at `path` only if it still carries `token`. */
  async function moveAsideIf(path: string, token: unknown): Promise<boolean> {
    const aside = `${path}.${randomUUID()}.aside`;
    try { await rename(path, aside); } catch (error) {
      if (code(error) === 'ENOENT') return true;
      throw error;
    }
    let moved: { token?: unknown };
    try { moved = await readJson(aside); } catch { moved = {}; }
    if (moved.token !== token) {
      await link(aside, path).catch(() => undefined);
      await unlink(aside).catch(() => undefined);
      return false;
    }
    await unlink(aside).catch(() => undefined);
    return true;
  }

  async function withLock<T>(path: string, operation: () => Promise<T>): Promise<T | undefined> {
    const token = await acquireFileLock(path);
    if (!token) return undefined;
    try { return await operation(); } finally { await moveAsideIf(path, token); }
  }

  async function withLockWait<T>(path: string, operation: () => Promise<T>, waitMs = 2000): Promise<T> {
    const started = Date.now();
    for (;;) {
      const result = await withLock(path, async () => ({ value: await operation() }));
      if (result) return result.value;
      if (Date.now() - started > waitMs) throw new Error('judgment_journal_outbox_contended');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }

  interface StreamMeta {
    schema_version: string; stream_key: string; generation: string; source: string;
    scope: JudgmentJournalTurnOutboxScope; destination: string; created_at: string;
  }

  async function ensureStream(source: string, scope: JudgmentJournalTurnOutboxScope, destination: string): Promise<StreamMeta> {
    const key = judgmentJournalTurnStreamKey(source, scope, destination);
    await mkdir(join(streamDir(key), 'positions'), { recursive: true, mode: 0o700 });
    await mkdir(join(streamDir(key), 'keys'), { recursive: true, mode: 0o700 });
    const metaPath = join(streamDir(key), 'stream.json');
    const meta: StreamMeta = {
      schema_version: JUDGMENT_JOURNAL_TURN_OUTBOX_SCHEMA, stream_key: key, generation: randomUUID(),
      source, scope, destination, created_at: iso(now()),
    };
    try {
      await writeExclusive(metaPath, JSON.stringify(meta));
      return meta;
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
    }
    const existing = await readJson<StreamMeta>(metaPath);
    if (existing.stream_key !== key || existing.source !== source || existing.destination !== destination
      || canonicalJson(existing.scope) !== canonicalJson(scope) || typeof existing.generation !== 'string') {
      throw new Error('judgment_journal_outbox_corrupt');
    }
    return existing;
  }

  async function readMeta(key: string): Promise<StreamMeta> {
    const meta = await readJson<StreamMeta>(join(streamDir(key), 'stream.json'));
    if (meta.stream_key !== key) throw new Error('judgment_journal_outbox_corrupt');
    return meta;
  }

  async function positions(key: string): Promise<number[]> {
    let names: string[];
    try { names = await readdir(join(streamDir(key), 'positions')); } catch (error) {
      if (code(error) === 'ENOENT') return [];
      throw error;
    }
    return names.map(name => POSITION_FILE.exec(name)?.[1]).filter((v): v is string => !!v)
      .map(Number).sort((a, b) => a - b);
  }

  async function streamKeys(): Promise<string[]> {
    try {
      return (await readdir(streamsDir)).filter(name => HEX.test(name)).sort();
    } catch (error) {
      if (code(error) === 'ENOENT') return [];
      throw error;
    }
  }

  interface DoneRecord {
    state: JudgmentJournalTurnOutboxState; last_result: string | null; ack?: JudgmentJournalTurnAck; at: string;
    /** Binds the outcome to the frozen body it was recorded for. */
    payload_digest: string;
  }
  interface PositionRecord {
    /** The entry with its sealed outcome applied, or else its unsealed non-ACK outcome; never an unsealed ACK. */
    entry: JudgmentJournalTurnOutboxEntry;
    sealed: boolean;
    /** ACK evidence that does not hold the seal (yet). */
    unsealedAck: DoneRecord | null;
  }
  async function readPosition(key: string, position: number): Promise<PositionRecord> {
    const entry = await readJson<JudgmentJournalTurnOutboxEntry>(entryPath(key, position));
    // An outcome recorded for another body at this position must never be applied to this one.
    const check = (record: DoneRecord | null, want?: 'acked' | 'not_acked' | 'seal') => {
      // Only a seal may close a crash hole that never left `reserved`.
      if (record && (!(TERMINAL.has(record.state) || (want === 'seal' && record.state === 'reserved'))
        || record.payload_digest !== entry.payload_digest
        || (want === 'acked' && record.state !== 'acked') || (want === 'not_acked' && record.state === 'acked')
        || (record.state === 'acked' && (record.ack?.resolution_id !== entry.resolution_id
          || record.ack?.content_digest !== entry.content_digest)))) {
        throw new Error('judgment_journal_outbox_corrupt');
      }
      return record;
    };
    const apply = (record: DoneRecord): JudgmentJournalTurnOutboxEntry => ({ ...entry, state: record.state,
      last_result: record.last_result, next_attempt_at: null, final_at: record.at, ...(record.ack ? { ack: record.ack } : {}) });
    const sealed = check(await readOptional<DoneRecord | null>(sealPath(key, position), null), 'seal');
    if (sealed) return { entry: apply(sealed), sealed: true, unsealedAck: null };
    const ack = check(await readOptional<DoneRecord | null>(ackPath(key, position), null), 'acked');
    const done = check(await readOptional<DoneRecord | null>(donePath(key, position), null), 'not_acked');
    return { entry: done ? apply(done) : entry, sealed: false, unsealedAck: ack };
  }
  /** The entry as it may be reported: `acked` only once the ACK holds the seal. */
  const readEntry = async (key: string, position: number) => (await readPosition(key, position)).entry;

  const sameReservation = (a: JudgmentJournalTurnOutboxEntry, b: Pick<JudgmentJournalTurnOutboxEntry, 'reservation_id' | 'created_at' | 'payload_digest'>) =>
    a.reservation_id === b.reservation_id && a.created_at === b.created_at && a.payload_digest === b.payload_digest;
  /**
   * Take the position's seal for `record`; returns the record that holds it, which may be another
   * one, or `undefined` when the position was folded without this seal. A fold deletes the entry
   * before the seal, so a seal created after another fold's seal was deleted always finds the
   * entry gone. Such a stray seal is removed and never reported.
   */
  async function takeSeal(key: string, bound: Pick<JudgmentJournalTurnOutboxEntry, 'position' | 'reservation_id' | 'created_at' | 'payload_digest'>,
    record: DoneRecord): Promise<DoneRecord | undefined> {
    const path = sealPath(key, bound.position);
    let won = true;
    try {
      await writeExclusive(path, JSON.stringify(record));
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
      won = false;
    }
    const current = await readOptional<JudgmentJournalTurnOutboxEntry | null>(entryPath(key, bound.position), null);
    if (!current || !sameReservation(current, bound)) {
      if (won) await removeIf(path, value => value.at === record.at && value.state === record.state);
      return undefined;
    }
    if (won) return record;
    const winner = await readJson<DoneRecord>(path);
    if (winner.payload_digest !== record.payload_digest) throw new Error('judgment_journal_outbox_corrupt');
    return winner;
  }
  /** What a sender reports when the position was folded without its ACK. */
  const FOLDED_WITHOUT_ACK = (payloadDigest: string): DoneRecord =>
    ({ state: 'expired', last_result: 'compacted_before_ack', at: iso(now()), payload_digest: payloadDigest });

  /**
   * Record an outcome. An ACK is written as evidence and then takes the seal; the sender
   * reports `acked` only if it got the seal. A non-ACK outcome is evidence only: the compactor
   * seals it when it folds, and still prefers ACK evidence found at that moment.
   */
  async function finalize(key: string,
    entry: Pick<JudgmentJournalTurnOutboxEntry, 'position' | 'payload_digest' | 'reservation_id' | 'created_at'>,
    record: Omit<DoneRecord, 'at' | 'payload_digest'>): Promise<DoneRecord> {
    const position = entry.position;
    const done: DoneRecord = { ...record, at: iso(now()), payload_digest: entry.payload_digest };
    const path = record.state === 'acked' ? ackPath(key, position) : donePath(key, position);
    let evidence = done;
    try {
      await writeExclusive(path, JSON.stringify(done));
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
      evidence = await readJson<DoneRecord>(path);
      if (evidence.payload_digest !== entry.payload_digest) throw new Error('judgment_journal_outbox_corrupt');
    }
    let outcome: DoneRecord | undefined = evidence;
    if (record.state === 'acked') {
      outcome = await takeSeal(key, entry, evidence);
    } else {
      const sealed = await readOptional<DoneRecord | null>(sealPath(key, position), null);
      const ack = sealed ? null : await readOptional<DoneRecord | null>(ackPath(key, position), null);
      // Help an ACK found here to its seal; never report an ACK that does not hold it.
      if (sealed) outcome = sealed;
      else if (ack) outcome = await takeSeal(key, entry, ack);
    }
    if (!outcome) {
      // The position was folded without this ACK; evidence this sender wrote there is stray.
      if (path === ackPath(key, position) && evidence === done) await removeIf(path, value => value.at === done.at);
      return FOLDED_WITHOUT_ACK(entry.payload_digest);
    }
    if (outcome.payload_digest !== entry.payload_digest) throw new Error('judgment_journal_outbox_corrupt');
    await unlink(payloadPath(key, position)).catch(() => undefined);
    return outcome;
  }
  const saveEntry = (key: string, entry: JudgmentJournalTurnOutboxEntry) =>
    replaceAtomic(entryPath(key, entry.position), JSON.stringify({ ...entry, updated_at: iso(now()) }));

  /** Reserve the next contiguous position with an initial record. */
  async function reserve(meta: StreamMeta, base: Omit<JudgmentJournalTurnOutboxEntry, 'position'>): Promise<JudgmentJournalTurnOutboxEntry> {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const existing = await positions(meta.stream_key);
      const floor = (await readSummary(meta.stream_key)).settled_through + 1;
      const position = Math.max(floor, existing.length ? existing[existing.length - 1] + 1 : 0);
      const entry = { ...base, position, reservation_id: randomUUID() };
      try {
        await writeExclusive(entryPath(meta.stream_key, position), JSON.stringify(entry));
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
        continue;
      }
      // A paused writer must not reuse a number that was compacted meanwhile.
      if (position <= (await readSummary(meta.stream_key)).settled_through) {
        await unlink(entryPath(meta.stream_key, position)).catch(() => undefined);
        continue;
      }
      return entry;
    }
    throw new Error('judgment_journal_outbox_contended');
  }

  const staleReserved = (entry: JudgmentJournalTurnOutboxEntry) => entry.state === 'reserved'
    && now() - Date.parse(entry.updated_at) > limits.reservedStaleMs;

  async function ledgerSize(): Promise<number> {
    let total = 0;
    for (const key of await streamKeys()) total += (await positions(key)).length;
    return total;
  }

  const enqueueLockPath = () => join(options.root, 'enqueue.lock');
  /** Outcomes no position ever sent for, so no late ACK can arrive for them. */
  const UNSENT = new Set<JudgmentJournalTurnOutboxState>(['dropped_capacity', 'duplicate', 'local_conflict']);
  /** A non-ACK outcome folds only after any send still in flight for it must have ended. */
  const foldable = (entry: JudgmentJournalTurnOutboxEntry) => entry.state === 'acked' || UNSENT.has(entry.state)
    || staleReserved(entry)
    || (TERMINAL.has(entry.state) && !!entry.final_at && now() - Date.parse(entry.final_at) > limits.reservedStaleMs);

  async function reclaimTemps(directory: string): Promise<void> {
    for (const name of await readdir(directory).catch(() => [] as string[])) {
      if (!name.endsWith('.tmp') && !name.endsWith('.aside')) continue;
      const path = join(directory, name);
      try {
        if (now() - (await stat(path)).mtimeMs > limits.reservedStaleMs) await unlink(path);
      } catch { /* already gone */ }
    }
  }

  /**
   * The only way files of a folded position are removed, by a fold and by the recovery of an
   * interrupted one alike. The entry always goes first and the seal last: while the entry is there
   * its seal stays, so a seal taken at this number afterwards always finds the entry gone.
   */
  async function deleteFolded(key: string, position: number): Promise<void> {
    for (const path of [entryPath(key, position), payloadPath(key, position), donePath(key, position),
      ackPath(key, position), sealPath(key, position)]) {
      await unlink(path).catch(() => undefined);
    }
  }

  /** Fold the settled prefix into the summary. Callers hold the enqueue lock. */
  async function compactLocked(key: string): Promise<void> {
    const summary = structuredClone(await readSummary(key));
    const all = await positions(key);
    // Recover a compaction interrupted after its summary write, and stray outcome files at folded numbers.
    const leftovers = new Set(all.filter(position => position <= summary.settled_through));
    for (const name of await readdir(join(streamDir(key), 'positions')).catch(() => [] as string[])) {
      const folded = /^(\d{12})\.(?:seal|ack|done)\.json$/u.exec(name);
      if (folded && Number(folded[1]) <= summary.settled_through) leftovers.add(Number(folded[1]));
    }
    for (const position of [...leftovers].sort((a, b) => a - b)) await deleteFolded(key, position);
    for (const directory of [join(streamDir(key), 'positions'), join(streamDir(key), 'keys'), streamDir(key), options.root]) {
      await reclaimTemps(directory);
    }
    const present = new Set(all);
    const folded: { position: number; artifactId: string }[] = [];
    for (let position = summary.settled_through + 1; present.has(position); position += 1) {
      let record: PositionRecord;
      try { record = await readPosition(key, position); } catch { break; }
      const { entry } = record;
      // Fold only what holds the seal. ACK evidence is preferred; any other outcome is sealed only
      // once foldable. Whatever wins the seal is what is folded, so an ACK that wins is never lost
      // and one that loses was never reported.
      let sealed: DoneRecord;
      if (record.sealed) {
        sealed = { state: entry.state, last_result: entry.last_result, at: entry.final_at!, payload_digest: entry.payload_digest };
      } else if (record.unsealedAck || foldable(entry)) {
        // A compactor whose lock lapsed may find the position folded by another one; stop there.
        const won = await takeSeal(key, entry, record.unsealedAck ?? { state: entry.state, last_result: entry.last_result,
          at: entry.final_at ?? iso(now()), payload_digest: entry.payload_digest });
        if (!won) break;
        sealed = won;
      } else {
        break;
      }
      const state = sealed.state;
      summary.counts[state] = (summary.counts[state] ?? 0) + 1;
      // Only an ACK passes the prefix. A duplicate's artifact is covered by its winner's position.
      if (state === 'acked') {
        if (summary.acked_prefix === position - 1) summary.acked_prefix = position;
      } else {
        summary.gap_count += 1;
        if (summary.gap_sample.length < GAP_SAMPLE) summary.gap_sample.push({ position, state });
      }
      summary.settled_through = position;
      folded.push({ position, artifactId: entry.artifact_id });
    }
    if (!folded.length) return;
    // Summary first: an index or file left by a crash below it is recognised as compacted.
    await writeSummary(key, summary);
    for (const { position, artifactId } of folded) {
      // Drop the index only when it points at this position; a later position may own the artifact now.
      await removeIf(keyPath(key, artifactId), index => index.position === position);
      await deleteFolded(key, position);
    }
  }

  const compact = (key: string) => withLockWait(enqueueLockPath(), () => compactLocked(key));

  async function recordOverflow(key: string): Promise<void> {
    for (let attempt = 0; attempt < 32; attempt += 1) {
      const done = await withLock(join(streamDir(key), 'overflow.lock'), async () => {
        const current = await readOptional<{ count: number; first_at: string | null; last_at: string | null }>(
          overflowPath(key), { count: 0, first_at: null, last_at: null });
        const at = iso(now());
        await replaceAtomic(overflowPath(key), JSON.stringify({ count: current.count + 1, first_at: current.first_at ?? at, last_at: at }));
        return true;
      });
      if (done) return;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    throw new Error('judgment_journal_outbox_contended');
  }

  async function pendingUsage(exclude?: { key: string; position: number }): Promise<{ entries: number; bytes: number }> {
    let entries = 0;
    let bytes = 0;
    for (const key of await streamKeys()) {
      for (const position of await positions(key)) {
        let entry: JudgmentJournalTurnOutboxEntry;
        try { entry = await readEntry(key, position); } catch { continue; }
        if (TERMINAL.has(entry.state) || staleReserved(entry)) continue;
        if (exclude && exclude.key === key && exclude.position === position) continue;
        entries += 1;
        try { bytes += (await stat(payloadPath(key, position))).size; } catch { /* reserved without payload */ }
      }
    }
    return { entries, bytes };
  }

  async function enqueue(input: EnqueueInput): Promise<EnqueueResult> {
    const { body } = input;
    if (typeof body.turn_ref !== 'string' || typeof body.resolution_id !== 'string') {
      throw new Error('judgment_journal_outbox_input_invalid');
    }
    const meta = await ensureStream(input.source, input.scope, input.destination);
    const key = meta.stream_key;
    const artifactId = body.turn_ref;
    const resolutionId = body.resolution_id;
    const payloadDigest = judgmentJournalTurnPayloadDigest(body);
    const serialized = canonicalJson(body);
    // One reservation at a time across processes, so the caps cannot be overrun.
    return withLockWait(enqueueLockPath(), async (): Promise<EnqueueResult> => {
      // 1. Same artifact already indexed: identical frozen body is idempotent, a different one is never replaced.
      const indexed = await readIndexed(key, artifactId);
      if (indexed) {
        if (indexed.payload_digest !== payloadDigest) {
          return { kind: 'local_conflict', streamKey: key, position: indexed.position };
        }
        // Recover a crash between indexing and marking pending.
        if (indexed.state === 'reserved') {
          let frozen: string | undefined;
          try { frozen = await readFile(payloadPath(key, indexed.position), 'utf8'); } catch { frozen = undefined; }
          if (frozen !== undefined && sha256Hex(frozen) === payloadDigest) {
            const usage = await pendingUsage({ key, position: indexed.position });
            if (usage.entries + 1 > limits.maxPendingEntries
              || usage.bytes + Buffer.byteLength(frozen, 'utf8') > limits.maxPendingBytes) {
              await finalize(key, indexed, { state: 'dropped_capacity', last_result: 'outbox_capacity' });
              return { kind: 'dropped_capacity', streamKey: key, position: indexed.position };
            }
            await saveEntry(key, { ...indexed, state: 'pending', next_attempt_at: iso(now()) });
            return { kind: 'existing', streamKey: key, position: indexed.position, state: 'pending' };
          }
        }
        return { kind: 'existing', streamKey: key, position: indexed.position, state: indexed.state };
      }

      const timestamp = iso(now());
      const base: Omit<JudgmentJournalTurnOutboxEntry, 'position'> = {
        schema_version: JUDGMENT_JOURNAL_TURN_OUTBOX_SCHEMA, generation: meta.generation, source: meta.source,
        scope: meta.scope, destination: meta.destination, artifact_id: artifactId,
        resolution_id: resolutionId, content_digest: judgmentJournalTurnContentDigest(body),
        payload_digest: payloadDigest, state: 'reserved', attempts: 0, created_at: timestamp, updated_at: timestamp,
        next_attempt_at: null, last_result: null,
      };

      // 2. Ledger cap: compact settled prefixes, then count only what could not be positioned.
      if (await ledgerSize() >= limits.maxLedgerEntries) {
        for (const stream of await streamKeys()) await compactLocked(stream);
        if (await ledgerSize() >= limits.maxLedgerEntries) {
          await recordOverflow(key);
          return { kind: 'dropped_capacity', streamKey: key, position: null };
        }
      }

      // 3. Capacity: the position is still consumed so the gap stays explained.
      const usage = await pendingUsage();
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (usage.entries + 1 > limits.maxPendingEntries || usage.bytes + bytes > limits.maxPendingBytes) {
        const dropped = await reserve(meta, { ...base, state: 'dropped_capacity', last_result: 'outbox_capacity' });
        return { kind: 'dropped_capacity', streamKey: key, position: dropped.position };
      }

      // 4. Reserve, freeze payload, index, then mark pending. Only pending entries are ever sent.
      //    A crash leaves a visible `reserved` hole; one after indexing is recovered by the next Stop.
      const entry = await reserve(meta, base);
      await writeExclusive(payloadPath(key, entry.position), serialized);
      try {
        await writeExclusive(keyPath(key, artifactId), JSON.stringify({ position: entry.position, payload_digest: payloadDigest }));
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
        const winner = await readIndexed(key, artifactId);
        // Without a readable winner the frozen bodies cannot be compared; keep a visible gap.
        const conflict = !winner || winner.payload_digest !== payloadDigest;
        await finalize(key, entry, { state: conflict ? 'local_conflict' : 'duplicate', last_result: 'concurrent_enqueue' });
        return conflict
          ? { kind: 'local_conflict', streamKey: key, position: winner?.position ?? entry.position }
          : { kind: 'existing', streamKey: key, position: winner?.position ?? entry.position, state: winner?.state ?? 'pending' };
      }
      await saveEntry(key, { ...entry, state: 'pending', next_attempt_at: timestamp });
      return { kind: 'queued', streamKey: key, position: entry.position, state: 'pending' };
    });
  }

  async function readIndexed(key: string, artifactId: string): Promise<JudgmentJournalTurnOutboxEntry | undefined> {
    let index: { position?: unknown; payload_digest?: unknown };
    try { index = await readJson(keyPath(key, artifactId)); } catch (error) {
      if (code(error) === 'ENOENT') return undefined;
      throw error;
    }
    if (typeof index.position !== 'number') throw new Error('judgment_journal_outbox_corrupt');
    if (index.position <= (await readSummary(key)).settled_through) {
      await unlink(keyPath(key, artifactId)).catch(() => undefined);
      return undefined;
    }
    let entry: JudgmentJournalTurnOutboxEntry;
    try { entry = await readEntry(key, index.position); } catch (error) {
      // Compaction removes the record after the index; a leftover index is stale.
      if (code(error) !== 'ENOENT' || index.position > (await readSummary(key)).settled_through) throw error;
      await unlink(keyPath(key, artifactId)).catch(() => undefined);
      return undefined;
    }
    if (entry.artifact_id !== artifactId || entry.payload_digest !== index.payload_digest) {
      throw new Error('judgment_journal_outbox_corrupt');
    }
    return entry;
  }

  const acquireLease = (key: string, position: number) => acquireFileLock(leasePath(key, position));
  const releaseLease = (key: string, position: number, token: string) => moveAsideIf(leasePath(key, position), token);

  function backoff(attempts: number): number {
    return Math.min(limits.maxBackoffMs, limits.baseBackoffMs * 2 ** Math.max(0, attempts - 1));
  }

  async function attempt(key: string, position: number, input: DrainInput):
  Promise<(DrainResult['outcomes'][number] & { sent: boolean }) | undefined> {
    if (position <= (await readSummary(key)).settled_through) return undefined;
    const lease = await acquireLease(key, position);
    if (!lease) return undefined;
    let bound: Pick<JudgmentJournalTurnOutboxEntry, 'position' | 'payload_digest' | 'reservation_id' | 'created_at'> | undefined;
    const settle = async (record: Omit<DoneRecord, 'at' | 'payload_digest'>, sent: boolean) => {
      const won = await finalize(key, bound!, record);
      return { streamKey: key, position, state: won.state, result: won.last_result, sent };
    };
    try {
      let record: PositionRecord;
      try { record = await readPosition(key, position); } catch (error) {
        if (code(error) === 'ENOENT') return undefined; // compacted under a stale drain
        throw error;
      }
      const { entry } = record;
      bound = entry;
      if (entry.scope.tenant_id !== input.tenantId || entry.scope.person_id !== input.personId
        || entry.destination !== input.destination) return undefined;
      // ACK evidence left by a sender that stopped before its seal: finish that seal, never resend.
      if (record.unsealedAck) return settle({ state: 'acked', last_result: record.unsealedAck.last_result, ack: record.unsealedAck.ack }, false);
      if (entry.state !== 'pending') return undefined;
      // A repeated Stop of the same turn does not skip the backoff of an earlier attempt.
      if (entry.attempts > 0 && entry.next_attempt_at && Date.parse(entry.next_attempt_at) > now()) return undefined;
      if (now() - Date.parse(entry.created_at) > limits.maxAgeMs || entry.attempts >= limits.maxAttempts) {
        return settle({ state: 'expired', last_result: entry.last_result ?? 'expired' }, false);
      }
      let body: string;
      try { body = await readFile(payloadPath(key, position), 'utf8'); } catch (error) {
        if (code(error) !== 'ENOENT') throw error;
        return settle({ state: 'invalid', last_result: 'payload_missing' }, false);
      }
      if (sha256Hex(body) !== entry.payload_digest) {
        return settle({ state: 'invalid', last_result: 'payload_digest_mismatch' }, false);
      }
      if (input.deadline !== undefined && now() >= input.deadline) return undefined;
      // Count the attempt before sending, so a crash after the POST still consumes it.
      const attempts = entry.attempts + 1;
      await saveEntry(key, { ...entry, attempts, next_attempt_at: iso(now() + backoff(attempts)), last_result: 'sending' });
      if (input.deadline !== undefined && now() >= input.deadline) {
        return { streamKey: key, position, state: 'pending', result: 'deadline', sent: false };
      }
      const outcome = await input.send(body, entry);
      if (outcome.kind === 'ack') {
        return settle({ state: 'acked', last_result: outcome.ack.status, ack: outcome.ack }, true);
      }
      if (outcome.kind === 'terminal') return settle({ state: outcome.state, last_result: outcome.result }, true);
      const latest = await readEntry(key, position).catch(() => undefined);
      if (latest?.state === 'pending' && latest.attempts === attempts
        && position > (await readSummary(key)).settled_through) {
        await saveEntry(key, { ...latest, last_result: outcome.result });
      }
      return { streamKey: key, position, state: latest?.state ?? 'pending', result: outcome.result, sent: true };
    } finally {
      await releaseLease(key, position, lease);
    }
  }

  async function drain(input: DrainInput): Promise<DrainResult> {
    const result: DrainResult = { attempted: 0, acked: 0, outcomes: [] };
    const tried = new Set<string>();
    const deadlinePassed = () => input.deadline !== undefined && now() >= input.deadline;
    const run = async (key: string, position: number) => {
      const id = `${key}:${position}`;
      if (tried.has(id) || result.attempted >= limits.maxSendsPerDrain || deadlinePassed()) return;
      tried.add(id);
      const outcome = await attempt(key, position, input);
      if (!outcome) return;
      if (outcome.sent) result.attempted += 1;
      if (outcome.state === 'acked') result.acked += 1;
      result.outcomes.push({ streamKey: outcome.streamKey, position: outcome.position, state: outcome.state, result: outcome.result });
    };
    for (const preferred of input.prefer ?? []) await run(preferred.streamKey, preferred.position);
    for (const key of await streamKeys()) {
      if (result.attempted >= limits.maxSendsPerDrain || deadlinePassed()) break;
      let meta: StreamMeta;
      try { meta = await readMeta(key); } catch { continue; }
      if (meta.scope.tenant_id !== input.tenantId || meta.scope.person_id !== input.personId
        || meta.destination !== input.destination) continue;
      const floor = (await readSummary(key)).settled_through;
      for (const position of (await positions(key)).filter(value => value > floor)) {
        if (result.attempted >= limits.maxSendsPerDrain || deadlinePassed()) break;
        let record: PositionRecord;
        try { record = await readPosition(key, position); } catch { continue; }
        const { entry } = record;
        if (record.unsealedAck) { await run(key, position); continue; }
        if (entry.state !== 'pending') continue;
        if (entry.next_attempt_at && Date.parse(entry.next_attempt_at) > now()) continue;
        await run(key, position);
      }
    }
    return result;
  }

  async function coverage(): Promise<JudgmentJournalTurnStreamCoverage[]> {
    const streams: JudgmentJournalTurnStreamCoverage[] = [];
    for (const key of await streamKeys()) {
      const meta = await readMeta(key);
      // Re-read when a compaction moved the summary during the scan, so folded ACKs never read as missing.
      for (let round = 0; ; round += 1) {
      const summary = await readSummary(key);
      const overflow = await readOptional<{ count?: number }>(overflowPath(key), {});
      const list = await positions(key);
      const next = Math.max(summary.settled_through + 1, list.length ? list[list.length - 1] + 1 : 0);
      const present = new Set(list);
      const counts: JudgmentJournalTurnStreamCoverage['counts'] = { ...summary.counts };
      const gaps: JudgmentJournalTurnStreamCoverage['gaps'] = [...summary.gap_sample];
      let gapCount = summary.gap_count;
      let prefix = summary.acked_prefix;
      let prefixOpen = summary.acked_prefix === summary.settled_through;
      for (let position = summary.settled_through + 1; position < next; position += 1) {
        let state: JudgmentJournalTurnOutboxState | 'missing' = 'missing';
        if (present.has(position)) {
          try { state = (await readEntry(key, position)).state; } catch { state = 'missing'; }
        }
        counts[state] = (counts[state] ?? 0) + 1;
        if (state === 'acked') {
          if (prefixOpen) prefix = position;
        } else {
          prefixOpen = false;
          gapCount += 1;
          gaps.push({ position, state });
        }
      }
      if ((await readSummary(key)).settled_through !== summary.settled_through && round < 10) continue;
      streams.push({ stream_key: key, generation: meta.generation, source: meta.source, scope: meta.scope,
        destination: meta.destination, next_position: next, local_ack_prefix: prefix, counts, gaps,
        gap_count: gapCount, compacted_through: summary.settled_through,
        overflow_unpositioned: typeof overflow.count === 'number' ? overflow.count : 0, complete: false });
      break;
      }
    }
    return streams;
  }

  return { enqueue, drain, coverage, compact, limits, root: options.root };
}

export type JudgmentJournalTurnOutbox = ReturnType<typeof createJudgmentJournalTurnOutbox>;

/** Read-only writer-side coverage of an outbox directory. */
export async function readJudgmentJournalTurnOutboxCoverage(root: string): Promise<JudgmentJournalTurnStreamCoverage[]> {
  return createJudgmentJournalTurnOutbox({ root }).coverage();
}
