import { randomUUID } from 'node:crypto';
import { link, mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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
 *
 * Each position has one decision: a file created exclusively and never replaced.
 * Entries, payloads and leases steer resends only. Readers read the decision and
 * then the summary; a decision file is removed only after a summary covers its
 * number, so a failed unlink, a late write of the same reservation, or a restart
 * cannot change an outcome once it was reported.
 *
 * States of one position (undecided ones live in the entry file, decided ones in the decision):
 *
 *   reserved --(payload, index, then entry rewrite)--> pending --(matched 201/200)--> acked
 *   reserved --(payload and index verified, at a recovery point)--> pending | dropped_capacity (cap full)
 *   reserved --(not verified and stale, at a recovery point)--> decided reserved `crash_hole`
 *   reserved --(not verified, fresh)--> reserved (a writer may still finish it)
 *   pending  --(age or attempt limit, no POST)--> expired
 *   pending  --(other answers)--> conflict | scope_denied | invalid | ack_mismatch
 *   any decided --(fold)--> summary outcome --(older than RECENT_OUTCOMES)--> evicted
 *
 * Recovery points, all under the enqueue lock and all through `settleReservedLocked`:
 * - every Stop: each stream of the Stop's tenant, person and destination (any project, any source),
 *   whether or not the ledger has room, so a saved turn never waits for its own project or a full ledger;
 * - every fold (ledger cap or `compact`): only the stale reservations at the head of the prefix.
 * Neither sends. Only a drain of the stream's own tenant, person and destination POSTs.
 *
 * Invariants:
 * - I1 One decision per reservation; the first one written wins and is never replaced.
 * - I2 A POST is made only by a drain of the stream's own tenant, person and destination.
 *   Expiring or recovering an entry never sends, so it may run from any stream's turn.
 * - I3 Capacity counts only entries that can still be sent: an entry past its age or attempt
 *   limit is decided `expired` under its lease before it is left out, so it cannot count as
 *   free and still be sent.
 * - I4 A `reserved` entry becomes `pending` only when its own index names its position and
 *   digest, and its frozen payload hashes to that digest, in the stream it is read from.
 *   An incomplete, corrupt or foreign one is never sent and ends as a visible crash hole.
 * - I6 A fold never decides a verified reservation as a crash hole: whichever stream's turn runs
 *   it, the same check of I4 comes first, so a saved turn within its limits stays sendable by
 *   its own stream (or is a visible capacity drop), and the fold itself never sends.
 * - I7 Recovery does not depend on the ledger cap or on the original project coming back: the next
 *   Stop of the same tenant, person and destination makes a verified reservation pending, and the
 *   drain of that Stop may send it before its age limit.
 * - I5 A summary read returns one complete existing version, never lower than one read before.
 */
export const JUDGMENT_JOURNAL_TURN_OUTBOX_SCHEMA = 'brainbase-judgment-journal-turn-outbox-v1';
export const JUDGMENT_JOURNAL_TURN_OUTBOX_DIRNAME = 'turn-publish-outbox';

export type JudgmentJournalTurnOutboxState =
  | 'reserved' | 'pending' | 'acked' | 'conflict' | 'scope_denied' | 'invalid'
  | 'ack_mismatch' | 'expired' | 'dropped_capacity' | 'duplicate' | 'local_conflict'
  /** Folded so long ago that only the summary counts remain; never shown as an ACK. */
  | 'evicted';

const TERMINAL = new Set<JudgmentJournalTurnOutboxState>([
  'acked', 'conflict', 'scope_denied', 'invalid', 'ack_mismatch', 'expired', 'dropped_capacity', 'duplicate',
  'local_conflict', 'evicted',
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
  /** Random per reservation; a decision applies only to the reservation it was written for. */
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
  /** How long an enqueue or compaction waits for the shared enqueue lock before failing loudly. */
  lockWaitMs: number;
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
  lockWaitMs: 2000,
});

export interface JudgmentJournalTurnOutboxOptions {
  root: string;
  limits?: Partial<JudgmentJournalTurnOutboxLimits>;
  now?: () => number;
  /** Test-only pause points between the durable steps; never set in production. */
  testHook?: (point: string, detail: Record<string, unknown>) => Promise<void>;
  /** Test-only: exact outcomes kept per summary (default 256); never set in production. */
  recentOutcomes?: number;
}

/** Exact outcomes kept in a summary for the newest folded positions; older ones remain as counts. */
const RECENT_OUTCOMES = 256;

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
/** Files of the unreleased seal layout (#1215). Refuse to guess what they decided. */
const LEGACY_OUTCOME_FILE = /^\d{12}\.(?:seal|ack|done)\.json$/u;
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
  await syncDirectory(dirname(path));
}

/**
 * Make a new name durable across power loss. Linux and macOS can fsync a directory (macOS
 * fsync does not flush the drive cache); Windows cannot open one, and NTFS journals the
 * metadata itself, so the step is skipped there.
 */
async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === 'win32') return;
  const handle = await open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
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
  const hook = options.testHook ?? (async () => undefined);
  const recentOutcomes = options.recentOutcomes ?? RECENT_OUTCOMES;
  const streamsDir = join(options.root, 'streams');
  const streamDir = (key: string) => join(streamsDir, key);
  const positionsDir = (key: string) => join(streamDir(key), 'positions');
  /** Reservation, attempts and backoff. Rewritten by drains; never the evidence of an outcome. */
  const entryPath = (key: string, position: number) => join(positionsDir(key), `${pad(position)}.json`);
  const payloadPath = (key: string, position: number) => join(positionsDir(key), `${pad(position)}.payload.json`);
  const leasePath = (key: string, position: number) => join(positionsDir(key), `${pad(position)}.lease`);
  /**
   * The decision of a position: created exclusively, never replaced, and removed only after a
   * summary covers the position. Every reader reads it first and the summary after it, so a
   * decision file a late writer recreates at a covered number is never believed.
   */
  const decisionPath = (key: string, position: number) => join(positionsDir(key), `${pad(position)}.decision.json`);
  const keyPath = (key: string, artifactId: string) => join(streamDir(key), 'keys', `${sha256Hex(artifactId)}.json`);
  /** Summaries are versioned by `settled_through`; the highest version wins, so a stale compactor cannot roll one back. */
  const summaryDir = (key: string) => join(streamDir(key), 'summaries');
  const summaryPath = (key: string, through: number) => join(summaryDir(key), `${pad(through)}.json`);
  const overflowPath = (key: string) => join(streamDir(key), 'overflow.json');

  interface RecentOutcome { state: JudgmentJournalTurnOutboxState; last_result: string | null }
  interface StreamSummary {
    settled_through: number;
    acked_prefix: number;
    counts: Partial<Record<JudgmentJournalTurnOutboxState | 'missing', number>>;
    gap_count: number;
    gap_sample: { position: number; state: JudgmentJournalTurnOutboxState | 'missing' }[];
    /** Exact outcomes of the last folded positions, `recent[i]` for position `recent_from + i`. */
    recent_from: number;
    recent: RecentOutcome[];
  }
  const EMPTY_SUMMARY: StreamSummary = {
    settled_through: -1, acked_prefix: -1, counts: {}, gap_count: 0, gap_sample: [], recent_from: 0, recent: [],
  };
  const GAP_SAMPLE = 64;

  async function readOptional<T>(path: string, fallback: T): Promise<T> {
    try { return await readJson<T>(path); } catch (error) {
      if (code(error) === 'ENOENT') return fallback;
      throw error;
    }
  }
  /**
   * The newest summary version. A version is pruned only after two newer ones exist, so when the
   * listed newest one is gone by the time it is read, the listing is taken again and must show a
   * higher version. Falling back to an older version would roll the watermark back.
   */
  async function readSummary(key: string): Promise<StreamSummary> {
    let vanished = -1;
    for (let round = 0; round < 16; round += 1) {
      let names: string[];
      try { names = await readdir(summaryDir(key)); } catch (error) {
        if (code(error) !== 'ENOENT') throw error;
        if (vanished >= 0) throw new Error('judgment_journal_outbox_corrupt');
        return EMPTY_SUMMARY;
      }
      const latest = names.map(name => POSITION_FILE.exec(name)?.[1]).filter((v): v is string => !!v).sort().at(-1);
      if (latest === undefined || Number(latest) <= vanished) {
        if (vanished >= 0) throw new Error('judgment_journal_outbox_corrupt');
        return EMPTY_SUMMARY;
      }
      await hook('summary:listed', { key, version: Number(latest) });
      let summary: StreamSummary;
      try { summary = await readJson<StreamSummary>(join(summaryDir(key), `${latest}.json`)); } catch (error) {
        if (code(error) !== 'ENOENT') throw error;
        vanished = Number(latest);
        await hook('summary:vanished', { key, version: vanished });
        continue;
      }
      if (summary.settled_through !== Number(latest) || !Array.isArray(summary.recent)
        || typeof summary.recent_from !== 'number') throw new Error('judgment_journal_outbox_corrupt');
      return summary;
    }
    throw new Error('judgment_journal_outbox_contended');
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

  async function withLockWait<T>(path: string, operation: () => Promise<T>, waitMs = limits.lockWaitMs): Promise<T> {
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
    if (names.some(name => LEGACY_OUTCOME_FILE.test(name))) throw new Error('judgment_journal_outbox_legacy_layout');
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

  /** The immutable outcome of one reservation, bound to its frozen body. */
  interface Decision {
    state: JudgmentJournalTurnOutboxState; last_result: string | null; ack?: JudgmentJournalTurnAck; at: string;
    payload_digest: string; reservation_id: string;
  }
  type Bound = Pick<JudgmentJournalTurnOutboxEntry, 'position' | 'payload_digest' | 'reservation_id'>;
  type Resolved =
    | { source: 'decision'; decision: Decision }
    | { source: 'summary'; state: JudgmentJournalTurnOutboxState; last_result: string | null }
    | { source: 'none' };

  /**
   * The one rule every reader, sender and compactor follows: read the decision file, then the
   * summary. A decision file is removed only after a summary covers its number, so when the
   * summary read afterwards does not cover the number, the decision read before it is the
   * original one and not a copy a late writer put back.
   */
  async function resolveDecision(key: string, position: number): Promise<Resolved> {
    const decision = await readOptional<Decision | null>(decisionPath(key, position), null);
    await hook('resolve:afterDecision', { key, position });
    const summary = await readSummary(key);
    if (position <= summary.settled_through) {
      const recent = position >= summary.recent_from ? summary.recent[position - summary.recent_from] : undefined;
      return recent
        ? { source: 'summary', state: recent.state, last_result: recent.last_result }
        : { source: 'summary', state: 'evicted', last_result: 'decision_evicted' };
    }
    if (!decision) return { source: 'none' };
    if (!(TERMINAL.has(decision.state) || decision.state === 'reserved') || typeof decision.reservation_id !== 'string'
      || typeof decision.payload_digest !== 'string') {
      throw new Error('judgment_journal_outbox_corrupt');
    }
    return { source: 'decision', decision };
  }

  /** A decision found at a number must belong to the reservation there, or the ledger is corrupt. */
  function checkDecision(entry: Bound & Pick<JudgmentJournalTurnOutboxEntry, 'resolution_id' | 'content_digest'>, decision: Decision): void {
    if (decision.payload_digest !== entry.payload_digest || decision.reservation_id !== entry.reservation_id
      || (decision.state === 'acked' && (decision.ack?.resolution_id !== entry.resolution_id
        || decision.ack?.content_digest !== entry.content_digest))) {
      throw new Error('judgment_journal_outbox_corrupt');
    }
  }

  interface PositionRecord {
    /** The entry with its decided outcome applied, if any. */
    entry: JudgmentJournalTurnOutboxEntry;
    decided: boolean;
  }
  async function readPosition(key: string, position: number): Promise<PositionRecord> {
    const entry = await readJson<JudgmentJournalTurnOutboxEntry>(entryPath(key, position));
    const resolved = await resolveDecision(key, position);
    if (resolved.source === 'none') return { entry, decided: false };
    if (resolved.source === 'summary') {
      return { entry: { ...entry, state: resolved.state, last_result: resolved.last_result, next_attempt_at: null }, decided: true };
    }
    const { decision } = resolved;
    checkDecision(entry, decision);
    return { entry: { ...entry, state: decision.state, last_result: decision.last_result, next_attempt_at: null,
      final_at: decision.at, ...(decision.ack ? { ack: decision.ack } : {}) }, decided: true };
  }
  const readEntry = async (key: string, position: number) => (await readPosition(key, position)).entry;

  /**
   * Record an outcome. The first decision written for a position wins and is never replaced;
   * every caller reports what the rule above says afterwards, so an outcome is reported only
   * when it is the durable one.
   */
  async function finalize(key: string, entry: Bound & Pick<JudgmentJournalTurnOutboxEntry, 'resolution_id' | 'content_digest'>,
    record: { state: JudgmentJournalTurnOutboxState; last_result: string | null; ack?: JudgmentJournalTurnAck }):
    Promise<{ state: JudgmentJournalTurnOutboxState; last_result: string | null }> {
    if (typeof entry.reservation_id !== 'string') throw new Error('judgment_journal_outbox_corrupt');
    const decision: Decision = { ...record, at: iso(now()), payload_digest: entry.payload_digest, reservation_id: entry.reservation_id };
    try { await writeExclusive(decisionPath(key, entry.position), JSON.stringify(decision)); } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
    }
    await hook('finalize:afterDecision', { key, position: entry.position });
    const resolved = await resolveDecision(key, entry.position);
    if (resolved.source === 'summary') return { state: resolved.state, last_result: resolved.last_result };
    // The file was just written or found; it can only be gone once a summary covers it.
    if (resolved.source === 'none') throw new Error('judgment_journal_outbox_corrupt');
    checkDecision(entry, resolved.decision);
    if (TERMINAL.has(resolved.decision.state)) await unlink(payloadPath(key, entry.position)).catch(() => undefined);
    return { state: resolved.decision.state, last_result: resolved.decision.last_result };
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

  async function reclaimTemps(directory: string): Promise<void> {
    for (const name of await readdir(directory).catch(() => [] as string[])) {
      if (!name.endsWith('.tmp') && !name.endsWith('.aside')) continue;
      const path = join(directory, name);
      try {
        if (now() - (await stat(path)).mtimeMs > limits.reservedStaleMs) await unlink(path);
      } catch { /* already gone */ }
    }
  }

  /** Remove every file at a covered number. Any unlink may fail; the next pass retries it. */
  async function sweepCovered(key: string, settledThrough: number): Promise<void> {
    for (const name of await readdir(positionsDir(key)).catch(() => [] as string[])) {
      const match = /^(\d{12})\.(?:json|payload\.json|decision\.json|lease)$/u.exec(name);
      if (match && Number(match[1]) <= settledThrough) await unlink(join(positionsDir(key), name)).catch(() => undefined);
    }
  }

  /**
   * Fold the decided prefix into a new summary version. Callers hold the enqueue lock, but a
   * compactor whose lock lapsed may still run: it reads the decisions, then requires the summary
   * it started from to be still the newest one, and only then writes. Files are removed after
   * the summary covers them, in any order.
   */
  async function compactLocked(key: string): Promise<void> {
    const base = await readSummary(key);
    await sweepCovered(key, base.settled_through);
    for (const directory of [positionsDir(key), join(streamDir(key), 'keys'), streamDir(key), options.root]) {
      await reclaimTemps(directory);
    }
    await hook('compact:afterBase', { key, settled_through: base.settled_through });
    const summary = structuredClone(base);
    const present = new Set(await positions(key));
    const folded: { position: number; artifactId: string }[] = [];
    for (let position = base.settled_through + 1; present.has(position); position += 1) {
      let record: PositionRecord;
      try { record = await readPosition(key, position); } catch { break; }
      let outcome: { state: JudgmentJournalTurnOutboxState; last_result: string | null };
      if (record.decided) {
        outcome = record.entry;
      } else if (record.entry.state === 'dropped_capacity') {
        // Reserved only to explain a capacity gap; never sent. Finish a decision a crash left unwritten.
        outcome = await finalize(key, record.entry, { state: 'dropped_capacity', last_result: record.entry.last_result });
      } else if (record.entry.state === 'pending' && dueVerdict(record.entry) === 'expired'
        && await reclaimExpired(key, position)) {
        // Past its limits under any stream's turn; decided without a POST, then folded.
        try { outcome = (await readPosition(key, position)).entry; } catch { break; }
      } else if (staleReserved(record.entry)) {
        // Any stream's turn may run this fold, e.g. at the ledger cap. It takes the one decision of
        // `settleReservedLocked`, the same one a Stop of the stream's owner takes, and never sends.
        let meta: StreamMeta;
        try { meta = await readMeta(key); } catch { break; } // cannot verify: neither send nor fold
        if (await settleReservedLocked(meta, record.entry) !== 'decided') break; // pending again or still open
        try { outcome = (await readPosition(key, position)).entry; } catch { break; }
      } else {
        break;
      }
      if (outcome.state === 'evicted') return; // another compactor already covered it
      summary.counts[outcome.state] = (summary.counts[outcome.state] ?? 0) + 1;
      // Only an ACK passes the prefix. A duplicate's artifact is covered by its winner's position.
      if (outcome.state === 'acked') {
        if (summary.acked_prefix === position - 1) summary.acked_prefix = position;
      } else {
        summary.gap_count += 1;
        if (summary.gap_sample.length < GAP_SAMPLE) summary.gap_sample.push({ position, state: outcome.state });
      }
      summary.recent.push({ state: outcome.state, last_result: outcome.last_result });
      summary.settled_through = position;
      folded.push({ position, artifactId: record.entry.artifact_id });
    }
    if (!folded.length) return;
    await hook('compact:beforeRecheck', { key });
    // Unchanged means no fold covered these numbers while they were read, so none was a late copy.
    if ((await readSummary(key)).settled_through !== base.settled_through) return;
    const drop = Math.max(0, summary.recent.length - recentOutcomes);
    summary.recent = summary.recent.slice(drop);
    summary.recent_from = summary.settled_through + 1 - summary.recent.length;
    await writeSummary(key, summary);
    await hook('compact:afterSummary', { key });
    for (const { position, artifactId } of folded) {
      // Drop the index only when it points at this position; a later position may own the artifact now.
      await removeIf(keyPath(key, artifactId), index => index.position === position).catch(() => undefined);
    }
    await sweepCovered(key, (await readSummary(key)).settled_through);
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

  /** One rule for a pending entry, shared by senders and by capacity reclaim. */
  function dueVerdict(entry: JudgmentJournalTurnOutboxEntry): 'wait' | 'expired' | 'due' {
    // A repeated Stop of the same turn does not skip the backoff of an earlier attempt.
    if (entry.attempts > 0 && entry.next_attempt_at && Date.parse(entry.next_attempt_at) > now()) return 'wait';
    if (now() - Date.parse(entry.created_at) > limits.maxAgeMs || entry.attempts >= limits.maxAttempts) return 'expired';
    return 'due';
  }

  /**
   * Decide an expired pending entry of any stream as `expired`, without sending. The lease keeps
   * it from racing a sender of the entry; a held lease leaves the entry counted.
   * Returns true when the position is decided afterwards.
   */
  async function reclaimExpired(key: string, position: number): Promise<boolean> {
    const lease = await acquireLease(key, position);
    if (!lease) return false;
    try {
      let record: PositionRecord;
      try { record = await readPosition(key, position); } catch { return false; }
      if (record.decided) return true;
      if (record.entry.state !== 'pending' || dueVerdict(record.entry) !== 'expired') return false;
      const won = await finalize(key, record.entry, { state: 'expired', last_result: record.entry.last_result ?? 'expired' });
      return TERMINAL.has(won.state);
    } finally {
      await releaseLease(key, position, lease);
    }
  }

  /**
   * The frozen body of an undecided `reserved` entry whose reservation finished every durable
   * step but the last entry rewrite: the stream is the entry's own, its index names this position
   * and digest, and the payload hashes to the digest. Anything else returns undefined and is not sent.
   */
  async function verifiedReserved(meta: StreamMeta, entry: JudgmentJournalTurnOutboxEntry): Promise<string | undefined> {
    if (entry.state !== 'reserved' || entry.generation !== meta.generation || entry.source !== meta.source
      || entry.destination !== meta.destination || canonicalJson(entry.scope) !== canonicalJson(meta.scope)
      || typeof entry.artifact_id !== 'string' || typeof entry.payload_digest !== 'string') return undefined;
    let index: { position?: unknown; payload_digest?: unknown } | null;
    try {
      index = await readOptional<{ position?: unknown; payload_digest?: unknown } | null>(
        keyPath(meta.stream_key, entry.artifact_id), null);
    } catch { return undefined; }
    if (!index || index.position !== entry.position || index.payload_digest !== entry.payload_digest) return undefined;
    let frozen: string;
    try { frozen = await readFile(payloadPath(meta.stream_key, entry.position), 'utf8'); } catch { return undefined; }
    return sha256Hex(frozen) === entry.payload_digest ? frozen : undefined;
  }

  /** Mark a verified reservation pending, or decide it a capacity drop. Caller holds the enqueue lock. */
  async function promoteReserved(key: string, entry: JudgmentJournalTurnOutboxEntry, frozen: string):
  Promise<'pending' | 'dropped_capacity'> {
    const usage = await pendingUsage({ key, position: entry.position });
    if (usage.entries + 1 > limits.maxPendingEntries
      || usage.bytes + Buffer.byteLength(frozen, 'utf8') > limits.maxPendingBytes) {
      await finalize(key, entry, { state: 'dropped_capacity', last_result: 'outbox_capacity' });
      return 'dropped_capacity';
    }
    await saveEntry(key, { ...entry, state: 'pending', next_attempt_at: iso(now()) });
    return 'pending';
  }

  /**
   * The one decision point of an undecided `reserved` entry. The fold at the ledger cap and the
   * Stop of the entry's owner both call it, so the two paths cannot decide one reservation differently.
   * - Index and payload verify (I4): it becomes pending, or a capacity drop, and is never sent here.
   * - They do not verify and the reservation is stale: decided `reserved` / `crash_hole`.
   * - They do not verify yet and it is fresh: left open; a writer may still be finishing it.
   * Caller holds the enqueue lock.
   */
  async function settleReservedLocked(meta: StreamMeta, entry: JudgmentJournalTurnOutboxEntry):
  Promise<'pending' | 'decided' | 'open'> {
    const frozen = await verifiedReserved(meta, entry);
    if (frozen !== undefined) return await promoteReserved(meta.stream_key, entry, frozen) === 'pending' ? 'pending' : 'decided';
    if (!staleReserved(entry)) return 'open';
    // A crash hole: decide it like any other outcome, so a resumed enqueue cannot revive it.
    await finalize(meta.stream_key, entry, { state: 'reserved', last_result: 'crash_hole' });
    return 'decided';
  }

  /**
   * Recovery at a Stop, independent of the ledger cap: every stream that a drain of the same tenant,
   * person and destination may send (any project or source) has its undecided reservations settled,
   * oldest stream key first. It never sends; I2 still holds because only that drain POSTs them.
   * Returns the positions this call decided as a capacity drop. Caller holds the enqueue lock.
   */
  async function recoverAuthorizedLocked(owner: { tenantId: string; personId: string; destination: string }):
  Promise<Set<string>> {
    const dropped = new Set<string>();
    for (const key of await streamKeys()) {
      let meta: StreamMeta;
      try { meta = await readMeta(key); } catch { continue; } // cannot verify: left for a visible fold
      if (meta.scope.tenant_id !== owner.tenantId || meta.scope.person_id !== owner.personId
        || meta.destination !== owner.destination) continue;
      const floor = (await readSummary(key)).settled_through;
      for (const position of (await positions(key)).filter(value => value > floor)) {
        let record: PositionRecord;
        try { record = await readPosition(key, position); } catch { continue; }
        if (record.decided || record.entry.state !== 'reserved') continue;
        await hook('recover:beforeSettle', { key, position });
        if (await settleReservedLocked(meta, record.entry) !== 'decided') continue;
        const after = await readEntry(key, position).catch(() => undefined);
        if (after?.state === 'dropped_capacity') dropped.add(`${key}:${position}`);
      }
    }
    return dropped;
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
        // Past its limits it can never be sent again: decide it, then it frees its slot.
        if (entry.state === 'pending' && dueVerdict(entry) === 'expired' && await reclaimExpired(key, position)) continue;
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
      // 1. Recover first, so an older saved turn takes its slot before this one: every reservation a
      //    crash left after indexing, in any stream this owner's drain may send, not only this stream.
      const dropped = await recoverAuthorizedLocked({ tenantId: meta.scope.tenant_id, personId: meta.scope.person_id,
        destination: meta.destination });

      // 2. Same artifact already indexed: identical frozen body is idempotent, a different one is never replaced.
      const indexed = await readIndexed(key, artifactId);
      if (indexed) {
        if (indexed.payload_digest !== payloadDigest) {
          return { kind: 'local_conflict', streamKey: key, position: indexed.position };
        }
        return dropped.has(`${key}:${indexed.position}`)
          ? { kind: 'dropped_capacity', streamKey: key, position: indexed.position }
          : { kind: 'existing', streamKey: key, position: indexed.position, state: indexed.state };
      }

      const timestamp = iso(now());
      const base: Omit<JudgmentJournalTurnOutboxEntry, 'position'> = {
        schema_version: JUDGMENT_JOURNAL_TURN_OUTBOX_SCHEMA, generation: meta.generation, source: meta.source,
        scope: meta.scope, destination: meta.destination, artifact_id: artifactId,
        resolution_id: resolutionId, content_digest: judgmentJournalTurnContentDigest(body),
        payload_digest: payloadDigest, state: 'reserved', attempts: 0, created_at: timestamp, updated_at: timestamp,
        next_attempt_at: null, last_result: null,
      };

      // 3. Ledger cap: compact settled prefixes, then count only what could not be positioned.
      if (await ledgerSize() >= limits.maxLedgerEntries) {
        for (const stream of await streamKeys()) await compactLocked(stream);
        if (await ledgerSize() >= limits.maxLedgerEntries) {
          await recordOverflow(key);
          return { kind: 'dropped_capacity', streamKey: key, position: null };
        }
      }

      // 4. Capacity: the position is still consumed so the gap stays explained.
      const usage = await pendingUsage();
      const bytes = Buffer.byteLength(serialized, 'utf8');
      if (usage.entries + 1 > limits.maxPendingEntries || usage.bytes + bytes > limits.maxPendingBytes) {
        const dropped = await reserve(meta, { ...base, state: 'dropped_capacity', last_result: 'outbox_capacity' });
        await finalize(key, dropped, { state: 'dropped_capacity', last_result: 'outbox_capacity' });
        return { kind: 'dropped_capacity', streamKey: key, position: dropped.position };
      }

      // 5. Reserve, freeze payload, index, then mark pending. Only pending entries are ever sent.
      //    A crash leaves a visible `reserved` hole; one after indexing is recovered by the next Stop
      //    of the same tenant, person and destination, whatever its project.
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
      await hook('enqueue:beforePending', { key, position: entry.position });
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
    let bound: JudgmentJournalTurnOutboxEntry | undefined;
    const settle = async (record: { state: JudgmentJournalTurnOutboxState; last_result: string | null; ack?: JudgmentJournalTurnAck }, sent: boolean) => {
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
      if (entry.state !== 'pending') return undefined;
      const verdict = dueVerdict(entry);
      if (verdict === 'wait') return undefined;
      if (verdict === 'expired') return await settle({ state: 'expired', last_result: entry.last_result ?? 'expired' }, false);
      let body: string;
      try { body = await readFile(payloadPath(key, position), 'utf8'); } catch (error) {
        if (code(error) !== 'ENOENT') throw error;
        return await settle({ state: 'invalid', last_result: 'payload_missing' }, false);
      }
      if (sha256Hex(body) !== entry.payload_digest) {
        return await settle({ state: 'invalid', last_result: 'payload_digest_mismatch' }, false);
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
        return await settle({ state: 'acked', last_result: outcome.ack.status, ack: outcome.ack }, true);
      }
      if (outcome.kind === 'terminal') return await settle({ state: outcome.state, last_result: outcome.result }, true);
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
