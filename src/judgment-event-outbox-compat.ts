/**
 * Legacy compatibility for knowledge event outbox consumers written against
 * the pre-common-core sender.
 *
 * 1. Legacy queue files (`{ event, delivery }` without `schema_version`) are
 *    upgraded in place to the canonical `judgment_event_outbox.v1` form
 *    before delivery. After the upgrade, delivery, idempotency, receipts,
 *    budgets and the delivery limit are exactly the common core's
 *    (`judgment-event-outbox.ts`), unchanged.
 * 2. The legacy call shape (`outboxDir`, `endpoint`, credentials as plain
 *    options) is mapped onto the common core.
 *
 * Credentials and organization context are caller inputs only. This module
 * never reads secrets or organization ids from the environment.
 */
import {
  closeSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import type { JudgmentKnowledgeEvent } from './judgment-event-adapter.js';
import {
  JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
  deliverJudgmentKnowledgeEventOutbox as deliverCanonical,
  enqueueJudgmentKnowledgeEvent as enqueueCanonical,
  isValidJudgmentOutboxCandidateIdPair,
  listJudgmentKnowledgeEventOutboxExceptions as listExceptionsCanonical,
  listKnowledgeEventDeadLetters,
  resolveJudgmentKnowledgeEventOutboxPaths,
  summarizeJudgmentKnowledgeEventOutbox as summarizeCanonical,
  withJudgmentOutboxSenderLock,
  type JudgmentOutboxDeliveryResult,
  type JudgmentOutboxOperationResult,
  type JudgmentOutboxPaths,
  type JudgmentOutboxStorage,
  type JudgmentOutboxSummary,
  type JudgmentQueuedEvent
} from './judgment-event-outbox.js';
import { createJudgmentKnowledgeEventOssDeliveryPort } from './judgment-event-outbox-http.js';

export { listKnowledgeEventDeadLetters };

/** Name of the pre-v1 record format (no `schema_version`), for docs and diagnostics. */
export const JUDGMENT_EVENT_OUTBOX_LEGACY_FORMAT = 'judgment_event_outbox.legacy' as const;

const JSON_SUFFIX = '.json';
const SAFE_EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;

const nodeStorage: JudgmentOutboxStorage = {
  mkdir: (path, options) => { mkdirSync(path, options); },
  readFile: (path) => readFileSync(path, 'utf8'),
  readdir: (path) => readdirSync(path),
  rename: (from, to) => renameSync(from, to),
  unlink: (path) => unlinkSync(path),
  writeFile: (path, value, options) => writeFileSync(path, value, options),
  writeExclusive: (path, value, mode) => {
    const descriptor = openSync(path, 'wx', mode);
    try { writeFileSync(descriptor, value); } finally { closeSync(descriptor); }
  },
  link: (from, to) => linkSync(from, to),
  stat: (path) => statSync(path)
};

function isCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
}

function jsonFiles(directory: string, storage: JudgmentOutboxStorage): string[] {
  try {
    return storage.readdir(directory).filter((name) => name.endsWith(JSON_SUFFIX)).sort();
  } catch (error) {
    if (isCode(error, 'ENOENT')) return [];
    throw error;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isPositiveInteger(value: unknown): boolean {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

type LegacyRead =
  /** Not a legacy record (canonical, unknown schema, or unreadable): the common core decides. */
  | { kind: 'not_legacy' }
  /** A legacy record with a valid delivery state, shown in canonical form. */
  | { kind: 'legacy'; queued: JudgmentQueuedEvent }
  /** A legacy record whose delivery state cannot be trusted: corrupt, never sent. */
  | { kind: 'legacy_corrupt'; code: string };

/**
 * The common core's ACK candidate rule, applied to the single saved ACK:
 * a non-blank string, or `null` only for an `episode` subject whose explicit
 * `candidate_created` / `target_tier` flags are `false` / `'episode'`.
 */
function isValidLegacyPostAckCandidate(event: Record<string, unknown>, postAck: Record<string, unknown>): boolean {
  const candidateId = postAck.candidate_id as string | null;
  if (typeof candidateId === 'string' && candidateId.trim().length === 0) return false;
  const subject = event.subject;
  const subjectType = isRecord(subject) && typeof subject.type === 'string' && subject.type.length > 0
    ? subject.type
    : null;
  return isValidJudgmentOutboxCandidateIdPair({
    subjectType,
    postCandidateId: candidateId,
    readbackCandidateId: candidateId,
    postCandidateCreated: postAck.candidate_created,
    postTargetTier: postAck.target_tier,
    readbackCandidateCreated: postAck.candidate_created,
    readbackTargetTier: postAck.target_tier
  });
}

/**
 * Read one queue file as a legacy record. A legacy record is an object with
 * an `event` (safe `event_id` matching the file name) and no
 * `schema_version`. It is valid only with a delivery state that says whether
 * it was already posted:
 *  - `delivery` is an object with `attempt` >= 1 and a parseable `queued_at`;
 *  - `post_ack`, when present, names this event (`event_id`) and carries a
 *    candidate the common core accepts (non-blank string, or `null` only
 *    for a consistent `episode` subject);
 *  - `phase`, `readback_attempt` and `ack_saved_at` are sent-markers: a
 *    legacy sender saved them together with `post_ack`, so any of them
 *    without `post_ack` means the ACK was lost and the record is corrupt;
 *  - `readback_attempt`, when present, is >= 1.
 */
function readLegacy(value: unknown, file: string): LegacyRead {
  if (!isRecord(value) || 'schema_version' in value) return { kind: 'not_legacy' };
  const event = value.event;
  if (!isRecord(event) || typeof event.event_id !== 'string' || !SAFE_EVENT_ID.test(event.event_id)
    || file !== `${event.event_id}${JSON_SUFFIX}`) {
    return { kind: 'not_legacy' };
  }
  const delivery = value.delivery;
  if (!isRecord(delivery)) return { kind: 'legacy_corrupt', code: 'judgment_event_outbox_legacy_delivery_missing' };
  if (!isPositiveInteger(delivery.attempt)
    || typeof delivery.queued_at !== 'string' || !Number.isFinite(Date.parse(delivery.queued_at))
    || (delivery.readback_attempt !== undefined && !isPositiveInteger(delivery.readback_attempt))
    || (delivery.phase !== undefined && delivery.phase !== 'readback_pending')) {
    return { kind: 'legacy_corrupt', code: 'judgment_event_outbox_legacy_delivery_invalid' };
  }
  const postAck = delivery.post_ack;
  if (postAck !== undefined && (!isRecord(postAck) || postAck.event_id !== event.event_id
    || !(postAck.candidate_id === null || typeof postAck.candidate_id === 'string')
    || !isValidLegacyPostAckCandidate(event, postAck))) {
    return { kind: 'legacy_corrupt', code: 'judgment_event_outbox_legacy_post_ack_invalid' };
  }
  // The legacy sender wrote post_ack, phase, readback_attempt and ack_saved_at
  // together on POST success. Any of those sent-markers without the ACK means
  // the event was already posted and the ACK was lost: never re-POST it.
  if (postAck === undefined && (delivery.phase !== undefined
    || delivery.readback_attempt !== undefined || delivery.ack_saved_at !== undefined)) {
    return { kind: 'legacy_corrupt', code: 'judgment_event_outbox_legacy_post_ack_missing' };
  }
  return {
    kind: 'legacy',
    queued: { ...value, schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION } as unknown as JudgmentQueuedEvent
  };
}

function readFileLegacy(directory: string, file: string, storage: JudgmentOutboxStorage): LegacyRead {
  let value: unknown;
  try { value = JSON.parse(storage.readFile(join(directory, file))); } catch { return { kind: 'not_legacy' }; }
  return readLegacy(value, file);
}

function moveToDeadLetter(target: string, file: string, directory: string, storage: JudgmentOutboxStorage): void {
  storage.mkdir(directory, { recursive: true, mode: 0o700 });
  const base = file.slice(0, -JSON_SUFFIX.length);
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const name = attempt === 0 ? file : `${base}.${process.pid}.${Date.now()}.${attempt}${JSON_SUFFIX}`;
    try {
      // Hard link then unlink never replaces an existing dead-letter record.
      storage.link(target, join(directory, name));
      storage.unlink(target);
      return;
    } catch (error) {
      if (!isCode(error, 'EEXIST')) throw error;
    }
  }
  throw new Error('judgment_event_dead_letter_destination_exhausted');
}

export interface LegacyJudgmentOutboxUpgradeResult {
  /** Legacy records rewritten in canonical form. */
  upgraded: number;
  /** Legacy records without a trustworthy delivery state, moved to dead-letter unsent. */
  quarantined: number;
}

/**
 * LEGACY_PENDING -> canonical PENDING / READBACK_PENDING, in place. Every
 * legacy field is kept (`attempt`, `post_ack`, `phase`, `readback_attempt`,
 * failure and backoff fields), `schema_version` is added and
 * `delivery.legacy_upgraded_at` records the upgrade. An event a legacy
 * sender already posted therefore keeps its `post_ack` and is only read back
 * by the common core, never posted again. Corrupt legacy records are moved to
 * dead-letter without any network call. Canonical and unreadable files are
 * left to the common core untouched.
 *
 * The caller must hold the sender lock (`<outboxDir>.sender.lock`), as for
 * delivery: `deliverJudgmentKnowledgeEventOutbox` below does this.
 */
export function upgradeLegacyJudgmentKnowledgeEventOutbox(options: {
  paths: Pick<JudgmentOutboxPaths, 'outboxDir' | 'deadLetterDir'>;
  storage?: JudgmentOutboxStorage;
  now?: () => Date;
}): LegacyJudgmentOutboxUpgradeResult {
  const storage = options.storage ?? nodeStorage;
  const now = options.now ?? (() => new Date());
  let upgraded = 0;
  let quarantined = 0;
  for (const file of jsonFiles(options.paths.outboxDir, storage)) {
    const target = join(options.paths.outboxDir, file);
    const read = readFileLegacy(options.paths.outboxDir, file, storage);
    if (read.kind === 'legacy_corrupt') {
      moveToDeadLetter(target, file, options.paths.deadLetterDir, storage);
      quarantined += 1;
      continue;
    }
    if (read.kind !== 'legacy') continue;
    const canonical = {
      ...read.queued,
      delivery: { ...read.queued.delivery, legacy_upgraded_at: now().toISOString() }
    };
    const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
    storage.writeFile(temporary, `${JSON.stringify(canonical, null, 2)}\n`, { mode: 0o600 });
    storage.rename(temporary, target);
    upgraded += 1;
  }
  return { upgraded, quarantined };
}

/**
 * Queue one event. Same as the common core, except that an existing legacy
 * record for the same event is accepted as `existing` (read only; it is
 * upgraded by the next delivery). A different body is a conflict.
 */
export function enqueueJudgmentKnowledgeEvent(
  event: JudgmentKnowledgeEvent,
  options: { directory: string; now?: () => Date; storage?: JudgmentOutboxStorage }
): JudgmentOutboxOperationResult {
  const storage = options.storage ?? nodeStorage;
  if (event && typeof event.event_id === 'string' && SAFE_EVENT_ID.test(event.event_id) && options.directory) {
    const read = readFileLegacy(options.directory, `${event.event_id}${JSON_SUFFIX}`, storage);
    if (read.kind === 'legacy') {
      if (JSON.stringify(read.queued.event) !== JSON.stringify(event)) throw new Error('knowledge_event_outbox_conflict');
      return { status: 'existing', path: join(options.directory, `${event.event_id}${JSON_SUFFIX}`) };
    }
  }
  return enqueueCanonical(event, options);
}

/** Same as the common core, except that a valid legacy record is listed as queued, not corrupt. */
export async function listJudgmentKnowledgeEventOutboxExceptions(options: {
  directory: string;
  storage?: JudgmentOutboxStorage;
}): Promise<Array<{ code: string; event_id?: string; path: string; created_at?: string }>> {
  const storage = options.storage ?? nodeStorage;
  const listed = await listExceptionsCanonical(options);
  return listed.map((item) => {
    if (item.code !== 'knowledge_event_outbox_corrupt') return item;
    const read = readFileLegacy(options.directory, item.path, storage);
    return read.kind === 'legacy'
      ? { code: 'knowledge_event_outbox', event_id: read.queued.event.event_id, path: item.path, created_at: read.queued.delivery.queued_at }
      : item;
  });
}

type Environment = Record<string, string | undefined>;

function stateDirectory(env: Environment, varDir: string | undefined, repoDir: string | undefined): string {
  if (varDir) return varDir;
  if (env.BRAINBASE_VAR_DIR) return env.BRAINBASE_VAR_DIR;
  if (env.BRAINBASE_JUDGMENT_JOURNAL_DIR) return dirname(resolve(env.BRAINBASE_JUDGMENT_JOURNAL_DIR));
  if (repoDir) return join(repoDir, 'var');
  throw new TypeError('judgment outbox requires varDir, repoDir, or BRAINBASE_VAR_DIR');
}

/** Same precedence as the legacy resolver: explicit outbox env, then state directory. */
export function resolveJudgmentKnowledgeEventOutboxPath({
  env = process.env as Environment,
  varDir,
  repoDir
}: { env?: Environment; varDir?: string; repoDir?: string } = {}): string {
  if (env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR) return env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR;
  return resolveJudgmentKnowledgeEventOutboxPaths({ varDir: stateDirectory(env, varDir, repoDir) }).outboxDir;
}

/** Same precedence as the legacy resolver: receipt env, beside a custom outbox, then state directory. */
export function resolveJudgmentKnowledgeEventDeliveryReceiptPath({
  env = process.env as Environment,
  varDir,
  outboxDir,
  repoDir
}: { env?: Environment; varDir?: string; outboxDir?: string; repoDir?: string } = {}): string {
  if (env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR) return env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPT_DIR;
  if (env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR) return env.BRAINBASE_KNOWLEDGE_EVENT_DELIVERY_RECEIPTS_DIR;
  const customOutbox = outboxDir || env.BRAINBASE_KNOWLEDGE_EVENT_OUTBOX_DIR;
  if (customOutbox) {
    return resolveJudgmentKnowledgeEventOutboxPaths({ outboxDir: customOutbox }).deliveryReceiptDir;
  }
  return resolveJudgmentKnowledgeEventOutboxPaths({ varDir: stateDirectory(env, varDir, repoDir) }).deliveryReceiptDir;
}

export interface LegacyJudgmentOutboxDeliveryOptions {
  outboxDir: string;
  deadLetterDir?: string;
  deliveryReceiptDir?: string;
  endpoint?: string | null;
  internalApiKey?: string | null;
  serviceToken?: string | null;
  organizationId?: string | null;
  organizationFromCredential?: boolean;
  /** `null` disables delivery (no network, nothing rewritten); undefined uses `globalThis.fetch`. */
  fetchImpl?: typeof fetch | null;
  maxAttempts?: number;
  limit?: number;
  backoff?: { baseMs: number; maxMs: number } | null;
  now?: () => Date;
  env?: Environment;
  repoDir?: string;
  storage?: JudgmentOutboxStorage;
  /**
   * The legacy sender ran inside a caller-held lock. Keep that default; pass
   * true to let the common core take the shared `<outboxDir>.sender.lock`.
   */
  acquireLock?: boolean;
}

/**
 * Deliver with the legacy option shape: upgrade legacy records, then run the
 * common core's delivery unchanged, both under one sender lock. The result
 * has the legacy fields (`status`, `delivered`, `failed`, `retryable`,
 * `dead_lettered`, `deferred`, `pending`, `last_error_code`); quarantined
 * legacy records count as `failed` and `dead_lettered`, and
 * `legacy_upgraded` is added when records were upgraded.
 */
export async function deliverJudgmentKnowledgeEventOutbox(
  options: LegacyJudgmentOutboxDeliveryOptions
): Promise<JudgmentOutboxDeliveryResult & { legacy_upgraded?: number }> {
  if (!options?.outboxDir) throw new TypeError('judgment outbox requires outboxDir');
  const env = options.env ?? (process.env as Environment);
  const paths = resolveJudgmentKnowledgeEventOutboxPaths({
    outboxDir: options.outboxDir,
    deadLetterDir: options.deadLetterDir,
    deliveryReceiptDir: options.deliveryReceiptDir ?? resolveJudgmentKnowledgeEventDeliveryReceiptPath({
      env,
      outboxDir: options.outboxDir,
      repoDir: options.repoDir
    })
  });
  const fetchImpl = options.fetchImpl === null ? null : (options.fetchImpl ?? globalThis.fetch);
  const delivery = options.endpoint && typeof fetchImpl === 'function'
    ? createJudgmentKnowledgeEventOssDeliveryPort({
      endpoint: options.endpoint,
      internalApiKey: options.internalApiKey ?? null,
      serviceToken: options.serviceToken ?? null,
      organizationId: options.organizationId ?? null,
      organizationFromCredential: options.organizationFromCredential ?? false,
      fetchImpl
    })
    : undefined;
  const run = async (): Promise<JudgmentOutboxDeliveryResult> => {
    // Without a delivery port nothing is sent, and nothing is rewritten.
    const legacy = delivery
      ? upgradeLegacyJudgmentKnowledgeEventOutbox({ paths, storage: options.storage, now: options.now })
      : { upgraded: 0, quarantined: 0 };
    const result = await deliverCanonical({
      paths,
      delivery,
      storage: options.storage,
      maxAttempts: options.maxAttempts,
      limit: options.limit,
      backoff: options.backoff ?? null,
      now: options.now,
      acquireLock: false
    });
    return {
      ...result,
      failed: result.failed + legacy.quarantined,
      dead_lettered: result.dead_lettered + legacy.quarantined,
      ...(legacy.upgraded > 0 ? { legacy_upgraded: legacy.upgraded } : {})
    };
  };
  if (!(options.acquireLock ?? false)) return run();
  const locked = await withJudgmentOutboxSenderLock({ lockPath: paths.lockPath, storage: options.storage, now: options.now, run });
  if ('status' in locked && locked.status === 'busy' && !('delivered' in locked)) {
    return {
      status: 'busy', delivered: 0, failed: 0, retryable: 0, dead_lettered: 0,
      pending: jsonFiles(paths.outboxDir, options.storage ?? nodeStorage).length
    };
  }
  return locked as JudgmentOutboxDeliveryResult;
}

/**
 * Network-free summary with the legacy `{ outboxDir, deadLetterDir }` shape.
 * Same counting as the common core; a valid legacy record is counted as a
 * queued record (read only), not as corrupt.
 */
export function summarizeJudgmentKnowledgeEventOutbox(options: {
  outboxDir: string;
  deadLetterDir?: string;
  now?: () => Date;
  overdueAfterMs?: number;
  storage?: JudgmentOutboxStorage;
}): JudgmentOutboxSummary {
  if (!options?.outboxDir) throw new TypeError('judgment outbox requires outboxDir');
  const paths = resolveJudgmentKnowledgeEventOutboxPaths({
    outboxDir: options.outboxDir,
    deadLetterDir: options.deadLetterDir
  });
  const storage = options.storage ?? nodeStorage;
  const files = jsonFiles(paths.outboxDir, storage);
  if (!files.some((file) => readFileLegacy(paths.outboxDir, file, storage).kind === 'legacy')) {
    return summarizeCanonical({ paths, now: options.now, overdueAfterMs: options.overdueAfterMs, storage });
  }
  // Same counting as the common core's summary, with a valid legacy record
  // read as the queued record it upgrades to.
  const now = options.now ?? (() => new Date());
  const overdueAfterMs = options.overdueAfterMs ?? 15 * 60 * 1000;
  let failing = 0;
  let overdue = 0;
  let latest: { failedAt: string; code: string | null } | null = null;
  for (const file of files) {
    const queued = readQueuedCompat(paths.outboxDir, file, storage);
    if (!queued) { failing += 1; continue; }
    const failedAt = queued.delivery.last_failed_at;
    if (!failedAt) {
      const queuedAt = Date.parse(queued.delivery.queued_at);
      if (Number.isFinite(queuedAt) && now().getTime() - queuedAt > overdueAfterMs) overdue += 1;
      continue;
    }
    failing += 1;
    if (!latest || failedAt > latest.failedAt) latest = { failedAt, code: queued.delivery.last_error_code ?? null };
  }
  return {
    pending: files.length,
    failing: failing + overdue,
    dead_lettered: jsonFiles(paths.deadLetterDir, storage).length,
    last_error_code: latest?.code ?? (overdue > 0 ? 'knowledge_event_delivery_overdue' : null)
  };
}

/** A canonical record as the common core accepts it, or a valid legacy record; otherwise null (corrupt). */
function readQueuedCompat(directory: string, file: string, storage: JudgmentOutboxStorage): JudgmentQueuedEvent | null {
  let value: unknown;
  try { value = JSON.parse(storage.readFile(join(directory, file))); } catch { return null; }
  const legacy = readLegacy(value, file);
  if (legacy.kind === 'legacy') return legacy.queued;
  if (legacy.kind === 'legacy_corrupt' || !isRecord(value)) return null;
  const event = value.event;
  return value.schema_version === JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION
    && isRecord(event) && typeof event.event_id === 'string' && SAFE_EVENT_ID.test(event.event_id)
    && file === `${event.event_id}${JSON_SUFFIX}` && isRecord(value.delivery)
    ? value as unknown as JudgmentQueuedEvent
    : null;
}
