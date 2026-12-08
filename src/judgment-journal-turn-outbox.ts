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
  | 'ack_mismatch' | 'expired' | 'dropped_capacity' | 'duplicate';

const TERMINAL = new Set<JudgmentJournalTurnOutboxState>([
  'acked', 'conflict', 'scope_denied', 'invalid', 'ack_mismatch', 'expired', 'dropped_capacity', 'duplicate',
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
  | { kind: 'dropped_capacity'; streamKey: string; position: number }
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
  /** Positions that block the prefix and are not acked, with their state. */
  gaps: { position: number; state: JudgmentJournalTurnOutboxState | 'missing' }[];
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

async function writeExclusive(path: string, value: string): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(value);
    await handle.sync();
  } finally {
    await handle.close();
  }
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
  const keyPath = (key: string, artifactId: string) => join(streamDir(key), 'keys', `${sha256Hex(artifactId)}.json`);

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

  const readEntry = (key: string, position: number) => readJson<JudgmentJournalTurnOutboxEntry>(entryPath(key, position));
  const saveEntry = (key: string, entry: JudgmentJournalTurnOutboxEntry) =>
    replaceAtomic(entryPath(key, entry.position), JSON.stringify({ ...entry, updated_at: iso(now()) }));

  /** Reserve the next contiguous position with an initial record. */
  async function reserve(meta: StreamMeta, base: Omit<JudgmentJournalTurnOutboxEntry, 'position'>): Promise<JudgmentJournalTurnOutboxEntry> {
    for (let attempt = 0; attempt < 64; attempt += 1) {
      const existing = await positions(meta.stream_key);
      const position = existing.length ? existing[existing.length - 1] + 1 : 0;
      const entry = { ...base, position };
      try {
        await writeExclusive(entryPath(meta.stream_key, position), JSON.stringify(entry));
        return entry;
      } catch (error) {
        if (code(error) !== 'EEXIST') throw error;
      }
    }
    throw new Error('judgment_journal_outbox_contended');
  }

  async function pendingUsage(): Promise<{ entries: number; bytes: number }> {
    let entries = 0;
    let bytes = 0;
    for (const key of await streamKeys()) {
      for (const position of await positions(key)) {
        let entry: JudgmentJournalTurnOutboxEntry;
        try { entry = await readEntry(key, position); } catch { continue; }
        if (TERMINAL.has(entry.state)) continue;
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
    const payloadDigest = judgmentJournalTurnPayloadDigest(body);
    const serialized = canonicalJson(body);

    // 1. Same artifact already indexed: identical frozen body is idempotent, a different one is never replaced.
    const indexed = await readIndexed(key, artifactId);
    if (indexed) {
      return indexed.payload_digest === payloadDigest
        ? { kind: 'existing', streamKey: key, position: indexed.position, state: indexed.state }
        : { kind: 'local_conflict', streamKey: key, position: indexed.position };
    }

    const timestamp = iso(now());
    const base: Omit<JudgmentJournalTurnOutboxEntry, 'position'> = {
      schema_version: JUDGMENT_JOURNAL_TURN_OUTBOX_SCHEMA, generation: meta.generation, source: meta.source,
      scope: meta.scope, destination: meta.destination, artifact_id: artifactId,
      resolution_id: body.resolution_id, content_digest: judgmentJournalTurnContentDigest(body),
      payload_digest: payloadDigest, state: 'reserved', attempts: 0, created_at: timestamp, updated_at: timestamp,
      next_attempt_at: null, last_result: null,
    };

    // 2. Capacity: the position is still consumed so the gap stays explained.
    const usage = await pendingUsage();
    const bytes = Buffer.byteLength(serialized, 'utf8');
    if (usage.entries + 1 > limits.maxPendingEntries || usage.bytes + bytes > limits.maxPendingBytes) {
      const dropped = await reserve(meta, { ...base, state: 'dropped_capacity', last_result: 'outbox_capacity' });
      return { kind: 'dropped_capacity', streamKey: key, position: dropped.position };
    }

    // 3. Reserve, freeze payload, mark pending, then index. A crash leaves a visible `reserved` hole.
    const entry = await reserve(meta, base);
    const temp = `${payloadPath(key, entry.position)}.${randomUUID()}.tmp`;
    await writeExclusive(temp, serialized);
    try { await link(temp, payloadPath(key, entry.position)); } finally { await unlink(temp).catch(() => undefined); }
    const pending: JudgmentJournalTurnOutboxEntry = { ...entry, state: 'pending', next_attempt_at: timestamp };
    await saveEntry(key, pending);
    try {
      await writeExclusive(keyPath(key, artifactId), JSON.stringify({ position: entry.position, payload_digest: payloadDigest }));
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
      // A concurrent enqueue of the same artifact won the index.
      const winner = await readIndexed(key, artifactId);
      await saveEntry(key, { ...pending, state: 'duplicate', next_attempt_at: null,
        ...(winner ? { duplicate_of: winner.position } : {}), last_result: 'concurrent_enqueue' });
      await unlink(payloadPath(key, entry.position)).catch(() => undefined);
      if (winner && winner.payload_digest !== payloadDigest) {
        return { kind: 'local_conflict', streamKey: key, position: winner.position };
      }
      return { kind: 'existing', streamKey: key, position: winner?.position ?? entry.position, state: winner?.state ?? 'pending' };
    }
    return { kind: 'queued', streamKey: key, position: entry.position, state: 'pending' };
  }

  async function readIndexed(key: string, artifactId: string): Promise<JudgmentJournalTurnOutboxEntry | undefined> {
    let index: { position?: unknown; payload_digest?: unknown };
    try { index = await readJson(keyPath(key, artifactId)); } catch (error) {
      if (code(error) === 'ENOENT') return undefined;
      throw error;
    }
    if (typeof index.position !== 'number') throw new Error('judgment_journal_outbox_corrupt');
    const entry = await readEntry(key, index.position);
    if (entry.artifact_id !== artifactId || entry.payload_digest !== index.payload_digest) {
      throw new Error('judgment_journal_outbox_corrupt');
    }
    return entry;
  }

  async function acquireLease(key: string, position: number): Promise<boolean> {
    const path = leasePath(key, position);
    const value = JSON.stringify({ expires_at: now() + limits.leaseMs });
    try {
      await writeExclusive(path, value);
      return true;
    } catch (error) {
      if (code(error) !== 'EEXIST') throw error;
    }
    try {
      const current = await readJson<{ expires_at?: unknown }>(path);
      if (typeof current.expires_at === 'number' && current.expires_at > now()) return false;
    } catch { /* unreadable lease is stale */ }
    await unlink(path).catch(() => undefined);
    try {
      await writeExclusive(path, value);
      return true;
    } catch (error) {
      if (code(error) === 'EEXIST') return false;
      throw error;
    }
  }

  function backoff(attempts: number): number {
    return Math.min(limits.maxBackoffMs, limits.baseBackoffMs * 2 ** Math.max(0, attempts - 1));
  }

  async function attempt(key: string, position: number, input: DrainInput):
  Promise<(DrainResult['outcomes'][number] & { sent: boolean }) | undefined> {
    if (!(await acquireLease(key, position))) return undefined;
    try {
      const entry = await readEntry(key, position);
      if (entry.state !== 'pending') return undefined;
      if (entry.scope.tenant_id !== input.tenantId || entry.scope.person_id !== input.personId
        || entry.destination !== input.destination) return undefined;
      const current = now();
      if (current - Date.parse(entry.created_at) > limits.maxAgeMs || entry.attempts >= limits.maxAttempts) {
        await saveEntry(key, { ...entry, state: 'expired', next_attempt_at: null, last_result: entry.last_result ?? 'expired' });
        await unlink(payloadPath(key, position)).catch(() => undefined);
        return { streamKey: key, position, state: 'expired', result: entry.last_result, sent: false };
      }
      let body: string;
      try { body = await readFile(payloadPath(key, position), 'utf8'); } catch (error) {
        if (code(error) !== 'ENOENT') throw error;
        await saveEntry(key, { ...entry, state: 'invalid', next_attempt_at: null, last_result: 'payload_missing' });
        return { streamKey: key, position, state: 'invalid', result: 'payload_missing', sent: false };
      }
      if (sha256Hex(body) !== entry.payload_digest) {
        await saveEntry(key, { ...entry, state: 'invalid', next_attempt_at: null, last_result: 'payload_digest_mismatch' });
        return { streamKey: key, position, state: 'invalid', result: 'payload_digest_mismatch', sent: false };
      }
      const outcome = await input.send(body, entry);
      const attempts = entry.attempts + 1;
      if (outcome.kind === 'ack') {
        await saveEntry(key, { ...entry, attempts, state: 'acked', next_attempt_at: null,
          last_result: outcome.ack.status, ack: outcome.ack });
        await unlink(payloadPath(key, position)).catch(() => undefined);
        return { streamKey: key, position, state: 'acked', result: outcome.ack.status, sent: true };
      }
      if (outcome.kind === 'terminal') {
        await saveEntry(key, { ...entry, attempts, state: outcome.state, next_attempt_at: null, last_result: outcome.result });
        return { streamKey: key, position, state: outcome.state, result: outcome.result, sent: true };
      }
      await saveEntry(key, { ...entry, attempts, next_attempt_at: iso(now() + backoff(attempts)), last_result: outcome.result });
      return { streamKey: key, position, state: 'pending', result: outcome.result, sent: true };
    } finally {
      await unlink(leasePath(key, position)).catch(() => undefined);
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
      for (const position of await positions(key)) {
        if (result.attempted >= limits.maxSendsPerDrain || deadlinePassed()) break;
        let entry: JudgmentJournalTurnOutboxEntry;
        try { entry = await readEntry(key, position); } catch { continue; }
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
      const list = await positions(key);
      const next = list.length ? list[list.length - 1] + 1 : 0;
      const present = new Set(list);
      const counts: JudgmentJournalTurnStreamCoverage['counts'] = {};
      const gaps: JudgmentJournalTurnStreamCoverage['gaps'] = [];
      let prefix = -1;
      let prefixOpen = true;
      for (let position = 0; position < next; position += 1) {
        let state: JudgmentJournalTurnOutboxState | 'missing' = 'missing';
        if (present.has(position)) {
          try { state = (await readEntry(key, position)).state; } catch { state = 'missing'; }
        }
        counts[state] = (counts[state] ?? 0) + 1;
        // A duplicate position carries no artifact of its own and does not break the prefix.
        if (state === 'acked' || state === 'duplicate') {
          if (prefixOpen) prefix = position;
        } else {
          prefixOpen = false;
          gaps.push({ position, state });
        }
      }
      streams.push({ stream_key: key, generation: meta.generation, source: meta.source, scope: meta.scope,
        destination: meta.destination, next_position: next, local_ack_prefix: prefix, counts, gaps, complete: false });
    }
    return streams;
  }

  return { enqueue, drain, coverage, limits, root: options.root };
}

export type JudgmentJournalTurnOutbox = ReturnType<typeof createJudgmentJournalTurnOutbox>;

/** Read-only writer-side coverage of an outbox directory. */
export async function readJudgmentJournalTurnOutboxCoverage(root: string): Promise<JudgmentJournalTurnStreamCoverage[]> {
  return createJudgmentJournalTurnOutbox({ root }).coverage();
}
