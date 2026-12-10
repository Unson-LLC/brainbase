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
import { createHash } from 'node:crypto';
import { basename, dirname, join } from 'node:path';

import {
  JUDGMENT_EVENT_PROJECT_CODE_PATTERN,
  isProjectCodeAllowed,
  type JudgmentKnowledgeEvent
} from './judgment-event-adapter.js';

/** The queue format is intentionally independent of a Host, Task, or tenant. */
export const JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION = 'judgment_event_outbox.v1' as const;
export const JUDGMENT_EVENT_DELIVERY_RECEIPT_SCHEMA_VERSION = 'knowledge_event_delivery_receipt.v1' as const;
export const JUDGMENT_EVENT_READBACK_SCHEMA_VERSION = 'knowledge_cycle_receipt.v1' as const;

export interface JudgmentOutboxPaths {
  outboxDir: string;
  deadLetterDir: string;
  deliveryReceiptDir: string;
  lockPath: string;
}

export interface ResolveJudgmentOutboxPathsOptions {
  /** Repository/application root. Its `var/` directory is used when varDir is omitted. */
  root?: string;
  /** Explicit shared runtime state directory. This is the preferred production input. */
  varDir?: string;
  outboxDir?: string;
  deadLetterDir?: string;
  deliveryReceiptDir?: string;
  lockPath?: string;
}

export interface JudgmentOutboxStorage {
  mkdir(path: string, options: { recursive: true; mode: number }): void;
  readFile(path: string): string;
  readdir(path: string): string[];
  rename(from: string, to: string): void;
  unlink(path: string): void;
  writeFile(path: string, value: string, options: { mode: number }): void;
  writeExclusive(path: string, value: string, mode: number): void;
  /** Publish a fully written file without replacing an existing path. */
  link(from: string, to: string): void;
  stat(path: string): { mtimeMs: number };
}

const nodeStorage: JudgmentOutboxStorage = {
  mkdir: (path, options) => mkdirSync(path, options),
  readFile: (path) => readFileSync(path, 'utf8'),
  readdir: (path) => readdirSync(path),
  rename: (from, to) => renameSync(from, to),
  unlink: (path) => unlinkSync(path),
  writeFile: (path, value, options) => writeFileSync(path, value, options),
  writeExclusive: (path, value, mode) => {
    const descriptor = openSync(path, 'wx', mode);
    try {
      writeFileSync(descriptor, value);
    } finally {
      closeSync(descriptor);
    }
  },
  link: (from, to) => linkSync(from, to),
  stat: (path) => statSync(path)
};

const OUTBOX_DIRNAME = 'knowledge-event-outbox';
const DEAD_LETTER_DIRNAME = 'knowledge-event-dead-letter';
const DELIVERY_RECEIPT_DIRNAME = 'knowledge-event-delivery-receipt';
const DEFAULT_CHANNEL = 'codex-judgment';
const JSON_SUFFIX = '.json';
const DEFAULT_STALE_LOCK_MS = 10 * 60 * 1000;

/** Resolve shared state paths without importing any runtime or repository code. */
export function resolveJudgmentKnowledgeEventOutboxPaths(
  options: ResolveJudgmentOutboxPathsOptions = {}
): JudgmentOutboxPaths {
  const stateRoot = options.varDir ?? (options.root ? join(options.root, 'var') : null);
  const outboxDir = options.outboxDir ?? (stateRoot ? join(stateRoot, OUTBOX_DIRNAME, DEFAULT_CHANNEL) : null);
  if (!outboxDir) throw new TypeError('judgment outbox requires varDir, root, or outboxDir');
  const sharedRoot = stateRoot ?? dirname(dirname(outboxDir));
  return {
    outboxDir,
    deadLetterDir: options.deadLetterDir ?? join(sharedRoot, DEAD_LETTER_DIRNAME, basename(outboxDir)),
    deliveryReceiptDir: options.deliveryReceiptDir ?? join(sharedRoot, DELIVERY_RECEIPT_DIRNAME, basename(outboxDir)),
    lockPath: options.lockPath ?? `${outboxDir}.sender.lock`
  };
}

export interface JudgmentOutboxPostAck {
  event_id: string;
  candidate_id: string | null;
  candidate_created?: boolean;
  target_tier?: string;
  http_status?: number | null;
  received_at: string;
  [key: string]: unknown;
}

export interface JudgmentOutboxReadback {
  schema_version: typeof JUDGMENT_EVENT_READBACK_SCHEMA_VERSION;
  event_id: string;
  candidate_id: string | null;
  candidate_created?: boolean;
  target_tier?: string;
  processing_stage: 'retrievable';
  semantic_state: 'active';
  readback_at: string;
  [key: string]: unknown;
}

export interface JudgmentOutboxCandidateIdCheckInput {
  readonly subjectType: string | null | undefined;
  readonly postCandidateId: string | null | undefined;
  readonly readbackCandidateId: string | null | undefined;
  readonly postCandidateCreated?: unknown;
  readonly postTargetTier?: unknown;
  readonly readbackCandidateCreated?: unknown;
  readonly readbackTargetTier?: unknown;
}

function isNonEmptyCandidateId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasConsistentEpisodeNullFlags(record: {
  candidate_created?: unknown;
  target_tier?: unknown;
}): boolean {
  if (record.candidate_created !== undefined && record.candidate_created !== false) {
    return false;
  }
  if (record.target_tier !== undefined && record.target_tier !== 'episode') {
    return false;
  }
  return true;
}

function isValidPostAckCandidateId(
  subjectType: string | null | undefined,
  post: {
    candidate_id?: unknown;
    candidate_created?: unknown;
    target_tier?: unknown;
  }
): boolean {
  if (post.candidate_id === null) {
    return subjectType === 'episode' && hasConsistentEpisodeNullFlags(post);
  }
  return isNonEmptyCandidateId(post.candidate_id);
}

/**
 * RFC-002 Layer C PR-3 Contract 1: conditional `candidate_id: null` guard.
 *
 * `candidate_id === null` is accepted only when `subjectType === 'episode'`,
 * both post and readback report `null`, and any explicit `candidate_created`
 * or `target_tier` flags are consistent (`false` / `'episode'`). Non-episode
 * subjects always require identical non-empty string `candidate_id` values.
 */
export function isValidJudgmentOutboxCandidateIdPair(
  input: JudgmentOutboxCandidateIdCheckInput
): boolean {
  if (input.postCandidateId !== input.readbackCandidateId) return false;
  if (input.postCandidateId === null) {
    if (input.subjectType !== 'episode') return false;
    return hasConsistentEpisodeNullFlags({
      candidate_created: input.postCandidateCreated,
      target_tier: input.postTargetTier
    }) && hasConsistentEpisodeNullFlags({
      candidate_created: input.readbackCandidateCreated,
      target_tier: input.readbackTargetTier
    });
  }
  return isNonEmptyCandidateId(input.postCandidateId);
}

/**
 * Runtime adapters own HTTP/auth/org/Task concerns. The common core only
 * asks an adapter to post and to perform the canonical readback.
 */
export interface JudgmentOutboxDeliveryPort {
  /**
   * Organization this port delivers to explicitly. An event naming a
   * different organization is never delivered through this port
   * (knowledge_event_organization_context_conflict). Also scopes receipts.
   */
  readonly organizationId?: string | null;
  /**
   * Opaque identity of the destination (endpoint and credential digest). A
   * receipt is reused only by a port with the same key. A port that declares
   * neither organizationId nor destinationKey is one fixed destination.
   */
  readonly destinationKey?: string | null;
  post(event: JudgmentKnowledgeEvent): Promise<JudgmentOutboxPostAck>;
  readback(input: {
    event: JudgmentKnowledgeEvent;
    post: JudgmentOutboxPostAck;
  }): Promise<JudgmentOutboxReadback>;
}

export interface JudgmentOutboxDeliveryError extends Error {
  code?: string;
  phase?: 'post' | 'readback';
  transport?: boolean;
  httpStatus?: number | null;
}

export interface JudgmentQueuedEvent {
  schema_version?: typeof JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION;
  event: JudgmentKnowledgeEvent;
  delivery: {
    attempt: number;
    queued_at: string;
    post_ack?: JudgmentOutboxPostAck;
    phase?: 'readback_pending';
    readback_attempt?: number;
    ack_saved_at?: string;
    /** Set once when a legacy-format record is rewritten in canonical form. */
    legacy_upgraded_at?: string;
    last_failed_at?: string;
    last_status?: number | null;
    last_error_code?: string;
    consecutive_failures?: number;
    next_attempt_at?: string;
  };
}

export interface JudgmentOutboxOperationResult {
  status: 'queued' | 'existing';
  path: string;
}

export interface JudgmentOutboxDeliveryResult {
  status: 'unavailable' | 'busy' | 'processed';
  delivered: number;
  failed: number;
  retryable: number;
  dead_lettered: number;
  pending: number;
  deferred?: number;
  out_of_scope?: number;
  /** Legacy-format records rewritten in canonical form during this run. */
  legacy_upgraded?: number;
  last_error_code?: string;
}

export interface JudgmentOutboxDeliveryOptions {
  paths: JudgmentOutboxPaths;
  delivery?: JudgmentOutboxDeliveryPort;
  storage?: JudgmentOutboxStorage;
  maxAttempts?: number;
  limit?: number;
  backoff?: { baseMs: number; maxMs: number } | null;
  now?: () => Date;
  staleLockAfterMs?: number;
  /** Set false only for an adapter that already owns a surrounding lock. */
  acquireLock?: boolean;
  /**
   * Optional allowlist matching the delivery token's `projectCodes` claim
   * (downstream `requireProjectAccess`). When provided, queued events with a
   * missing, conflicting, invalid, or out-of-scope `project_code` are deferred
   * without posting, consuming a retry attempt, or dead-lettering.
   */
  allowedProjectCodes?: readonly string[];
}

function jsonFiles(directory: string, storage: JudgmentOutboxStorage): string[] {
  try {
    return storage.readdir(directory).filter((name) => name.endsWith(JSON_SUFFIX)).sort();
  } catch (error) {
    if (isCode(error, 'ENOENT')) return [];
    throw error;
  }
}

function isCode(error: unknown, code: string): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === code);
}

function atomicWrite(
  target: string,
  value: unknown,
  storage: JudgmentOutboxStorage
): void {
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  storage.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  storage.rename(temporary, target);
}

/**
 * Publish a new queue item without replacing a file another sender created.
 * The temporary file is complete before the hardlink makes the target visible,
 * so readers see either the old file or the complete new file.
 */
function atomicPublishNoReplace(
  target: string,
  value: unknown,
  storage: JudgmentOutboxStorage
): void {
  const temporary = `${target}.${process.pid}.${Date.now()}.tmp`;
  const serialized = `${JSON.stringify(value, null, 2)}\n`;
  storage.writeFile(temporary, serialized, { mode: 0o600 });
  try {
    // Hard-link publication is required. A writeExclusive fallback can expose
    // a partial target to a concurrent reader, so custom storage adapters must
    // implement this port or fail closed before production use.
    if (typeof storage.link !== 'function') throw new Error('judgment_event_outbox_atomic_link_required');
    storage.link(temporary, target);
  } finally {
    try { storage.unlink(temporary); } catch { /* publication may have failed */ }
  }
}

function parseJson(path: string, storage: JudgmentOutboxStorage): unknown {
  return JSON.parse(storage.readFile(path));
}

const SAFE_EVENT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/u;

/**
 * Queue record states (pstack state chart; one record per `<event_id>.json`):
 *
 *   LEGACY_PENDING  -- record written by a pre-`judgment_event_outbox.v1`
 *                      sender: `{ event, delivery }` without `schema_version`.
 *   PENDING         -- canonical record, `delivery.post_ack` absent.
 *   READBACK_PENDING-- canonical record with `delivery.post_ack` saved.
 *   CONFIRMED       -- delivery receipt written; queue file removed.
 *   DEAD_LETTER     -- moved to the dead-letter directory.
 *
 * LEGACY_PENDING is upgraded in place to the canonical shape (same event,
 * same delivery counters, `schema_version` added) by the sender that holds the
 * outbox lock, and is then delivered exactly like PENDING / READBACK_PENDING.
 * The legacy shape itself is never a reason to dead-letter. Only content that
 * neither format can carry (not JSON, no event object, unsafe event_id, or a
 * filename that does not match the event) is dead-lettered, as before.
 */
export const JUDGMENT_EVENT_OUTBOX_LEGACY_FORMAT = 'judgment_event_outbox.legacy' as const;

interface ParsedQueuedEvent {
  queued: JudgmentQueuedEvent;
  legacy: boolean;
}

function parseQueuedEvent(value: unknown, expectedFile?: string): ParsedQueuedEvent {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('judgment_event_outbox_invalid');
  const candidate = value as Record<string, unknown>;
  const legacy = !('schema_version' in candidate);
  if (!legacy && candidate.schema_version !== JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION) {
    throw new Error('judgment_event_outbox_schema_invalid');
  }
  if (!candidate.event || typeof candidate.event !== 'object' || Array.isArray(candidate.event)) {
    throw new Error('judgment_event_outbox_event_missing');
  }
  const event = candidate.event as Record<string, unknown>;
  if (typeof event.event_id !== 'string' || !SAFE_EVENT_ID.test(event.event_id)) {
    throw new Error('judgment_event_outbox_event_id_invalid');
  }
  if (expectedFile && expectedFile !== `${event.event_id}${JSON_SUFFIX}`) {
    throw new Error('judgment_event_outbox_filename_mismatch');
  }
  const deliveryValue = candidate.delivery;
  if (deliveryValue !== undefined
    && (!deliveryValue || typeof deliveryValue !== 'object' || Array.isArray(deliveryValue))) {
    throw new Error('judgment_event_outbox_delivery_missing');
  }
  if (!legacy) {
    if (deliveryValue === undefined) throw new Error('judgment_event_outbox_delivery_missing');
    return { queued: candidate as unknown as JudgmentQueuedEvent, legacy };
  }
  // Legacy writers always wrote `{ event, delivery }`. Without a valid
  // delivery state the record cannot say whether it was already posted, so it
  // is corrupt (dead-letter, never sent) rather than a fresh first attempt.
  if (deliveryValue === undefined) throw new Error('judgment_event_outbox_delivery_missing');
  const delivery = deliveryValue as Record<string, unknown>;
  if (typeof delivery.attempt !== 'number' || !Number.isSafeInteger(delivery.attempt) || delivery.attempt < 1
    || typeof delivery.queued_at !== 'string' || !Number.isFinite(Date.parse(delivery.queued_at))) {
    throw new Error('judgment_event_outbox_legacy_delivery_invalid');
  }
  if (delivery.phase === 'readback_pending' && delivery.post_ack === undefined) {
    // A legacy writer saves post_ack and this phase together; the phase alone
    // means the record lost its ACK and may already have been posted.
    throw new Error('judgment_event_outbox_legacy_post_ack_missing');
  }
  if (delivery.post_ack !== undefined) {
    const ack = delivery.post_ack;
    if (!ack || typeof ack !== 'object' || Array.isArray(ack)
      || (ack as Record<string, unknown>).event_id !== event.event_id) {
      throw new Error('judgment_event_outbox_legacy_post_ack_invalid');
    }
  }
  if (delivery.readback_attempt !== undefined
    && (typeof delivery.readback_attempt !== 'number' || !Number.isSafeInteger(delivery.readback_attempt)
      || delivery.readback_attempt < 1)) {
    throw new Error('judgment_event_outbox_legacy_delivery_invalid');
  }
  const attempt = delivery.attempt;
  const queuedAt = delivery.queued_at;
  return {
    queued: {
      schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
      event: candidate.event as unknown as JudgmentKnowledgeEvent,
      delivery: { ...delivery, attempt, queued_at: queuedAt }
    } as JudgmentQueuedEvent,
    legacy
  };
}

function queuedEvent(value: unknown, expectedFile?: string): JudgmentQueuedEvent {
  return parseQueuedEvent(value, expectedFile).queued;
}

/** Queue one event. Repeating the same event is idempotent; changing its body is a conflict. */
export function enqueueJudgmentKnowledgeEvent(
  event: JudgmentKnowledgeEvent,
  options: { directory: string; now?: () => Date; storage?: JudgmentOutboxStorage }
): JudgmentOutboxOperationResult {
  if (!event || typeof event.event_id !== 'string' || !event.event_id) {
    throw new Error('knowledge event_id is required');
  }
  if (!options.directory) throw new Error('knowledge event outbox directory is required');
  if (!SAFE_EVENT_ID.test(event.event_id)) {
    throw new Error('knowledge event_id is invalid');
  }
  const storage = options.storage ?? nodeStorage;
  const now = options.now ?? (() => new Date());
  storage.mkdir(options.directory, { recursive: true, mode: 0o700 });
  const target = join(options.directory, `${event.event_id}.json`);
  try {
    const existing = queuedEvent(parseJson(target, storage));
    if (JSON.stringify(existing.event) !== JSON.stringify(event)) {
      throw new Error('knowledge_event_outbox_conflict');
    }
    return { status: 'existing', path: target };
  } catch (error) {
    if (!isCode(error, 'ENOENT')) throw error;
  }
  const value = {
    schema_version: JUDGMENT_EVENT_OUTBOX_SCHEMA_VERSION,
    event,
    delivery: { attempt: 1, queued_at: now().toISOString() }
  };
  try {
    atomicPublishNoReplace(target, value, storage);
    return { status: 'queued', path: target };
  } catch (error) {
    if (!isCode(error, 'EEXIST')) throw error;
    // Another process won publication. Re-read its complete record and only
    // accept it when the event body is identical; never overwrite a winner.
    const existing = queuedEvent(parseJson(target, storage), `${event.event_id}${JSON_SUFFIX}`);
    if (JSON.stringify(existing.event) !== JSON.stringify(event)) {
      throw new Error('knowledge_event_outbox_conflict');
    }
    return { status: 'existing', path: target };
  }
}

function normalizeErrorCode(error: unknown, fallback: string): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
  return typeof code === 'string' && /^[A-Za-z0-9_.:-]{1,100}$/u.test(code) ? code : fallback;
}

function errorPhase(error: unknown, fallback: 'post' | 'readback'): 'post' | 'readback' {
  const phase = error && typeof error === 'object' && 'phase' in error ? error.phase : null;
  return phase === 'post' || phase === 'readback' ? phase : fallback;
}

function isTransportError(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'transport' in error && error.transport === true)
    || normalizeErrorCode(error, '') === 'knowledge_event_delivery_transport_failed';
}

function errorStatus(error: unknown): number | null {
  const status = error && typeof error === 'object' && 'httpStatus' in error ? error.httpStatus : null;
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
}

function eventSubjectType(event: unknown): string | null {
  if (!event || typeof event !== 'object' || Array.isArray(event)) return null;
  const subject = (event as Record<string, unknown>).subject;
  if (!subject || typeof subject !== 'object' || Array.isArray(subject)) return null;
  const type = (subject as Record<string, unknown>).type;
  return typeof type === 'string' && type.length > 0 ? type : null;
}

function confirmedReceipt(
  value: unknown,
  eventId: string,
  candidateId: string | null,
  projectCode: string | null,
  subjectType: string | null
): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const receipt = value as Record<string, unknown>;
  const post = receipt.post && typeof receipt.post === 'object' && !Array.isArray(receipt.post)
    ? receipt.post as Record<string, unknown>
    : null;
  const readback = receipt.readback && typeof receipt.readback === 'object' && !Array.isArray(receipt.readback)
    ? receipt.readback as Record<string, unknown>
    : null;
  if (!post || !readback) return false;
  const validCandidatePair = isValidJudgmentOutboxCandidateIdPair({
    subjectType,
    postCandidateId: post.candidate_id as string | null | undefined,
    readbackCandidateId: readback.candidate_id as string | null | undefined,
    postCandidateCreated: post.candidate_created,
    postTargetTier: post.target_tier,
    readbackCandidateCreated: readback.candidate_created,
    readbackTargetTier: readback.target_tier
  });
  return receipt.schema_version === JUDGMENT_EVENT_DELIVERY_RECEIPT_SCHEMA_VERSION
    && receipt.status === 'confirmed'
    && receipt.event_id === eventId
    && receipt.candidate_id === candidateId
    && receipt.project_code === projectCode
    && post.event_id === eventId
    && post.candidate_id === candidateId
    && readback.schema_version === JUDGMENT_EVENT_READBACK_SCHEMA_VERSION
    && readback.event_id === eventId
    && readback.candidate_id === candidateId
    && validCandidatePair
    && readback.processing_stage === 'retrievable'
    && readback.semantic_state === 'active';
}

type ParsedEventProjectCodeField =
  | { kind: 'missing' }
  | { kind: 'valid'; value: string }
  | { kind: 'invalid' };

function parseEventProjectCodeField(value: unknown): ParsedEventProjectCodeField {
  if (value === undefined) return { kind: 'missing' };
  if (typeof value !== 'string') return { kind: 'invalid' };
  if (!JUDGMENT_EVENT_PROJECT_CODE_PATTERN.test(value)) return { kind: 'invalid' };
  return { kind: 'valid', value };
}

/**
 * Extract the effective project_code using the same precedence and strict
 * validation as downstream `requireProjectAccess`
 * (`applicability_scope.project_code` before top-level `project_code`).
 * Explicitly present non-strings, untrimmed/malformed strings, or non-object
 * `applicability_scope` values are flagged as `invalid` instead of missing.
 */
function eventProjectCodes(event: JudgmentKnowledgeEvent): {
  effective: string | null;
  conflict: boolean;
  invalid: boolean;
} {
  const candidate = event as unknown as Record<string, unknown>;
  const scope = candidate.applicability_scope;
  if (scope !== undefined && (!scope || typeof scope !== 'object' || Array.isArray(scope))) {
    return { effective: null, conflict: false, invalid: true };
  }
  const scopeField = parseEventProjectCodeField(
    scope ? (scope as Record<string, unknown>).project_code : undefined
  );
  const topField = parseEventProjectCodeField(candidate.project_code);
  if (scopeField.kind === 'invalid' || topField.kind === 'invalid') {
    return { effective: null, conflict: false, invalid: true };
  }
  const scopeCode = scopeField.kind === 'valid' ? scopeField.value : null;
  const topCode = topField.kind === 'valid' ? topField.value : null;
  return {
    effective: scopeCode ?? topCode,
    conflict: Boolean(scopeCode && topCode && scopeCode !== topCode),
    invalid: false
  };
}

export interface JudgmentOutboxDeliveryScope {
  organization_id: string | null;
  destination_key: string | null;
  event_digest: string;
}

export const KNOWLEDGE_EVENT_ORGANIZATION_CONTEXT_CONFLICT = 'knowledge_event_organization_context_conflict' as const;

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function eventOrganization(event: JudgmentKnowledgeEvent): string | null {
  const candidate = event as unknown as Record<string, unknown>;
  const applicability = candidate.applicability_scope && typeof candidate.applicability_scope === 'object'
    ? candidate.applicability_scope as Record<string, unknown>
    : {};
  return nonEmptyString(candidate.organization_id) ?? nonEmptyString(applicability.organization_id);
}

/** [G1] The event and the port name different organizations. */
function organizationConflict(event: JudgmentKnowledgeEvent, delivery: JudgmentOutboxDeliveryPort): boolean {
  const fromEvent = eventOrganization(event);
  const fromPort = nonEmptyString(delivery.organizationId);
  return Boolean(fromEvent && fromPort && fromEvent !== fromPort);
}

/** Only called when there is no organization conflict. */
function deliveryScope(
  event: JudgmentKnowledgeEvent,
  delivery: JudgmentOutboxDeliveryPort
): JudgmentOutboxDeliveryScope {
  return {
    organization_id: eventOrganization(event) ?? nonEmptyString(delivery.organizationId),
    destination_key: nonEmptyString(delivery.destinationKey),
    event_digest: createHash('sha256').update(JSON.stringify(event)).digest('hex')
  };
}

/**
 * Exact scope equality: all three fields present, each equal
 * (`null` equals only `null`). A missing field never matches.
 */
function sameDeliveryScope(value: unknown, scope: JudgmentOutboxDeliveryScope): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const recorded = value as Record<string, unknown>;
  const nullableString = (field: unknown): boolean => field === null || typeof field === 'string';
  return 'organization_id' in recorded && 'destination_key' in recorded && 'event_digest' in recorded
    && nullableString(recorded.organization_id)
    && recorded.organization_id === scope.organization_id
    && nullableString(recorded.destination_key)
    && recorded.destination_key === scope.destination_key
    && typeof recorded.event_digest === 'string'
    && recorded.event_digest === scope.event_digest;
}

interface OwnReceipt {
  /**
   * A confirmed receipt exists for this event, the record's own post_ack and
   * this exact event body (its delivery_scope.event_digest equals the body's
   * digest), for any destination. A receipt without delivery_scope cannot
   * prove the body and never counts.
   */
  confirmed: boolean;
  /** The receipt's delivery_scope equals the current scope exactly. */
  sameScope: boolean;
}

/**
 * [G3] The record's own receipt. `confirmed` needs the record's own
 * post_ack for this event_id with a valid candidate, and a receipt
 * confirmed for the same event, candidate and project. `sameScope` further
 * needs the receipt's delivery_scope to equal the current scope exactly; a
 * receipt without delivery_scope never has it.
 */
function ownReceipt(
  path: string,
  eventId: string,
  postAck: JudgmentOutboxPostAck | undefined,
  code: string | null,
  subjectType: string | null,
  scope: JudgmentOutboxDeliveryScope,
  storage: JudgmentOutboxStorage
): OwnReceipt {
  const none = { confirmed: false, sameScope: false };
  if (!postAck || postAck.event_id !== eventId || !isValidPostAckCandidateId(subjectType, postAck)) return none;
  let receipt: unknown;
  try { receipt = parseJson(path, storage); } catch { return none; }
  if (!confirmedReceipt(receipt, eventId, postAck.candidate_id, code, subjectType)) return none;
  const recordedScope = (receipt as Record<string, unknown>).delivery_scope;
  if (receiptEventDigest(recordedScope) !== scope.event_digest) return none;
  return { confirmed: true, sameScope: sameDeliveryScope(recordedScope, scope) };
}

function receiptEventDigest(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const digest = (value as Record<string, unknown>).event_digest;
  return typeof digest === 'string' ? digest : null;
}

/**
 * A confirmed receipt for this event already records a different event body.
 * Such a receipt is never replaced: the queued body was not the one confirmed.
 */
function receiptForOtherBody(path: string, eventId: string, eventDigest: string, storage: JudgmentOutboxStorage): boolean {
  let receipt: unknown;
  try { receipt = parseJson(path, storage); } catch { return false; }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) return false;
  const record = receipt as Record<string, unknown>;
  if (record.status !== 'confirmed' || record.event_id !== eventId) return false;
  const recorded = receiptEventDigest(record.delivery_scope);
  return recorded !== null && recorded !== eventDigest;
}

function moveToDeadLetter(
  target: string,
  file: string,
  directory: string,
  storage: JudgmentOutboxStorage
): void {
  storage.mkdir(directory, { recursive: true, mode: 0o700 });
  if (typeof storage.link !== 'function') throw new Error('judgment_event_outbox_atomic_link_required');
  const base = file.endsWith(JSON_SUFFIX) ? file.slice(0, -JSON_SUFFIX.length) : file;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const destinationName = attempt === 0
      ? file
      : `${base}.${process.pid}.${Date.now()}.${attempt}${JSON_SUFFIX}`;
    try {
      // A hard-link followed by unlink preserves an existing dead-letter with
      // the same source filename. EEXIST selects a fresh history filename;
      // rename would replace the older record on POSIX.
      storage.link(target, join(directory, destinationName));
      storage.unlink(target);
      return;
    } catch (error) {
      if (!isCode(error, 'EEXIST')) throw error;
    }
  }
  throw new Error('judgment_event_dead_letter_destination_exhausted');
}

function deliverCore(options: Required<Pick<JudgmentOutboxDeliveryOptions, 'paths'>> & Omit<JudgmentOutboxDeliveryOptions, 'paths'>): Promise<JudgmentOutboxDeliveryResult> {
  const storage = options.storage ?? nodeStorage;
  const now = options.now ?? (() => new Date());
  const maxAttempts = options.maxAttempts ?? 5;
  const limit = options.limit ?? Number.POSITIVE_INFINITY;
  const backoff = options.backoff ?? null;
  const allFiles = jsonFiles(options.paths.outboxDir, storage);
  const delivery = options.delivery;
  if (!delivery) {
    return Promise.resolve({
      status: 'unavailable',
      delivered: 0,
      failed: 0,
      retryable: allFiles.length,
      dead_lettered: 0,
      pending: allFiles.length
    });
  }

  let delivered = 0;
  let failed = 0;
  let retryable = 0;
  let deadLettered = 0;
  let deferred = 0;
  let outOfScope = 0;
  let legacyUpgraded = 0;
  let processed = 0;
  let lastErrorCode: string | undefined;

  /**
   * CONFIRMED -> (unlink ok) DELIVERED | (unlink fails) CLEANUP_PENDING.
   * CLEANUP_PENDING keeps the file as it is (it already carries its
   * post_ack): no write, no attempt or readback budget change, no
   * dead-letter. The next run takes the READBACK_PENDING path again: a
   * canonical-origin record may match its receipt [G3]; a legacy-origin one
   * is re-confirmed by GET readback. Neither posts again.
   */
  const finishConfirmed = (target: string): void => {
    try {
      storage.unlink(target);
      delivered += 1;
    } catch {
      retryable += 1;
      lastErrorCode = 'knowledge_event_outbox_cleanup_failed';
    }
  };

  /**
   * One record. Returns 'next', 'stop' (transport failure: end the run), or
   * 'recheck' (first pass only: an already confirmed record whose re-check
   * needs a GET; it waits for the second pass).
   */
  const handle = async (file: string, recheckPass: boolean): Promise<'next' | 'stop' | 'recheck'> => {
    {
      const target = join(options.paths.outboxDir, file);
      let queued: JudgmentQueuedEvent;
      let legacy: boolean;
      // try/parse: [G0] unreadable -> DEAD_LETTER.
      try {
        ({ queued, legacy } = parseQueuedEvent(parseJson(target, storage), file));
      } catch {
        processed += 1;
        failed += 1;
        moveToDeadLetter(target, file, options.paths.deadLetterDir, storage);
        deadLettered += 1;
        return 'next';
      }
      if (legacy) {
        // LEGACY_PENDING -> PENDING/READBACK_PENDING. Counters, post_ack and
        // backoff fields are carried over unchanged, so an event that a legacy
        // sender already posted is only read back, never posted again.
        queued = {
          ...queued,
          delivery: { ...queued.delivery, legacy_upgraded_at: now().toISOString() }
        };
        atomicWrite(target, queued, storage);
        legacyUpgraded += 1;
      }
      const dueAt = Date.parse(queued.delivery.next_attempt_at ?? '');
      if (backoff && Number.isFinite(dueAt) && dueAt > now().getTime()) {
        deferred += 1;
        return 'next';
      }
      const { effective: code, conflict: projectCodeConflict, invalid: projectCodeInvalid } = eventProjectCodes(queued.event);
      if (projectCodeInvalid || projectCodeConflict) {
        deferred += 1;
        outOfScope += 1;
        return 'next';
      }
      if (options.allowedProjectCodes !== undefined && !isProjectCodeAllowed(code, options.allowedProjectCodes)) {
        deferred += 1;
        outOfScope += 1;
        return 'next';
      }
      const eventId = queued.event.event_id;
      const subjectType = eventSubjectType(queued.event);
      const postAck = queued.delivery.post_ack;
      const attempt = queued.delivery.attempt || 1;
      const readbackAttempt = queued.delivery.readback_attempt || 1;
      // [G1] Organization conflict, decided before any receipt, budget,
      // POST or dead-letter decision and for every port. The record stays
      // exactly as it is; fixing the port configuration resumes it.
      if (organizationConflict(queued.event, delivery)) {
        failed += 1;
        retryable += 1;
        lastErrorCode = KNOWLEDGE_EVENT_ORGANIZATION_CONTEXT_CONFLICT;
        return 'next';
      }
      // [G2] Legacy-origin records (read in the legacy shape now or earlier)
      // are never confirmed by a receipt alone: only a GET readback to the
      // current destination confirms them.
      const legacyOrigin = legacy || queued.delivery.legacy_upgraded_at !== undefined;
      const receiptPath = join(options.paths.deliveryReceiptDir, `${eventId}.json`);
      const scope = deliveryScope(queued.event, delivery);
      // [G3] Receipt short-circuit: canonical-origin record, its own
      // post_ack, and a receipt whose delivery_scope equals the current scope
      // exactly. Anything else (legacy origin, no scope, another destination)
      // is confirmed by GET readback.
      const own = ownReceipt(receiptPath, eventId, postAck, code, subjectType, scope, storage);
      if (own.confirmed && own.sameScope && !legacyOrigin) {
        finishConfirmed(target);
        return 'next';
      }
      if (own.confirmed && !recheckPass) return 'recheck';
      processed += 1;
      // [G4] POST budget, only for records that were never acknowledged.
      if (!postAck && attempt > maxAttempts) {
        failed += 1;
        moveToDeadLetter(target, file, options.paths.deadLetterDir, storage);
        deadLettered += 1;
        return 'next';
      }

      let failureKind: 'post' | 'readback' = postAck ? 'readback' : 'post';
      let lastStatus: number | null = null;
      let codeForError = 'knowledge_event_delivery_unknown_error';
      let receiptPersisted = false;
      try {
        let confirmedPost = postAck;
        if (!confirmedPost) {
          failureKind = 'post';
          confirmedPost = await delivery.post(queued.event);
          if (confirmedPost.event_id !== eventId || !isValidPostAckCandidateId(subjectType, confirmedPost)) {
            const error = new Error('knowledge_event_delivery_ack_identity_mismatch') as JudgmentOutboxDeliveryError;
            error.code = 'knowledge_event_delivery_ack_identity_mismatch';
            error.phase = 'post';
            throw error;
          }
          lastStatus = typeof confirmedPost.http_status === 'number' ? confirmedPost.http_status : null;
          const savedAt = now().toISOString();
          const ackQueued: JudgmentQueuedEvent = {
            ...queued,
            delivery: {
              ...queued.delivery,
              post_ack: confirmedPost,
              phase: 'readback_pending',
              readback_attempt: queued.delivery.readback_attempt || 1,
              ack_saved_at: savedAt
            }
          };
          atomicWrite(target, ackQueued, storage);
          queued = ackQueued;
        } else if (confirmedPost.event_id !== eventId || !isValidPostAckCandidateId(subjectType, confirmedPost)) {
          const error = new Error('knowledge_event_delivery_ack_identity_mismatch') as JudgmentOutboxDeliveryError;
          error.code = 'knowledge_event_delivery_ack_identity_mismatch';
          error.phase = 'post';
          throw error;
        }

        failureKind = 'readback';
        const readback = await delivery.readback({ event: queued.event, post: confirmedPost });
        if (readback.schema_version !== JUDGMENT_EVENT_READBACK_SCHEMA_VERSION
          || readback.event_id !== eventId
          || !isValidJudgmentOutboxCandidateIdPair({
            subjectType,
            postCandidateId: confirmedPost.candidate_id,
            readbackCandidateId: readback.candidate_id,
            postCandidateCreated: confirmedPost.candidate_created,
            postTargetTier: confirmedPost.target_tier,
            readbackCandidateCreated: readback.candidate_created,
            readbackTargetTier: readback.target_tier
          })
          || readback.processing_stage !== 'retrievable'
          || readback.semantic_state !== 'active') {
          const error = new Error('knowledge_event_readback_identity_or_state_mismatch') as JudgmentOutboxDeliveryError;
          error.code = 'knowledge_event_readback_identity_or_state_mismatch';
          error.phase = 'readback';
          throw error;
        }
        if (postAck && receiptForOtherBody(receiptPath, eventId, scope.event_digest, storage)) {
          // The ACK was carried over from the queue file, and a confirmed
          // receipt records another body for this event: the ACK and the GET
          // concern that body, not this one. Never confirm this body or
          // replace that receipt; the readback budget applies as usual. (A
          // body POSTed in this run has its own ACK and may be confirmed.)
          const error = new Error('knowledge_event_receipt_body_mismatch') as JudgmentOutboxDeliveryError;
          error.code = 'knowledge_event_receipt_body_mismatch';
          error.phase = 'readback';
          throw error;
        }
        const receipt = {
          schema_version: JUDGMENT_EVENT_DELIVERY_RECEIPT_SCHEMA_VERSION,
          status: 'confirmed' as const,
          event_id: eventId,
          candidate_id: confirmedPost.candidate_id,
          project_code: code,
          delivery_scope: scope,
          post: confirmedPost,
          readback,
          confirmed_at: now().toISOString()
        };
        storage.mkdir(options.paths.deliveryReceiptDir, { recursive: true, mode: 0o700 });
        atomicWrite(receiptPath, receipt, storage);
        receiptPersisted = true;
      } catch (error) {
        failed += 1;
        codeForError = normalizeErrorCode(error, codeForError);
        const phase = errorPhase(error, failureKind);
        const transport = isTransportError(error);
        const nextAttempt = attempt + (phase === 'readback' || transport ? 0 : 1);
        const nextReadbackAttempt = readbackAttempt + (phase === 'readback' && !transport ? 1 : 0);
        const consecutiveFailures = (queued.delivery.consecutive_failures ?? 0) + 1;
        const failedAt = now();
        const next: JudgmentQueuedEvent = {
          ...queued,
          delivery: {
            ...queued.delivery,
            attempt: nextAttempt,
            ...(phase === 'readback' ? { readback_attempt: nextReadbackAttempt } : {}),
            last_failed_at: failedAt.toISOString(),
            last_status: errorStatus(error) ?? lastStatus,
            last_error_code: codeForError,
            ...(backoff ? {
              consecutive_failures: consecutiveFailures,
              next_attempt_at: new Date(failedAt.getTime() + Math.min(
                backoff.baseMs * 2 ** (consecutiveFailures - 1),
                backoff.maxMs
              )).toISOString()
            } : {})
          }
        };
        // [G5] A record already confirmed once (its own receipt exists, for
        // any destination) is never charged or dead-lettered, whatever the
        // re-check GET returns: the file is left as it is and only the
        // confirmation and cleanup are retried.
        if (own.confirmed) {
          retryable += 1;
          lastErrorCode = codeForError;
          if (transport) return 'stop';
          return 'next';
        }
        const shouldDeadLetter = (
          ((!phase || phase === 'post') && (errorStatus(error) === 409 || next.delivery.attempt > maxAttempts))
          || (phase === 'readback' && next.delivery.readback_attempt !== undefined
            && next.delivery.readback_attempt > maxAttempts));
        atomicWrite(target, next, storage);
        if (shouldDeadLetter) {
          moveToDeadLetter(target, file, options.paths.deadLetterDir, storage);
          deadLettered += 1;
        } else {
          retryable += 1;
        }
        lastErrorCode = codeForError;
        if (transport) return 'stop';
      }
      // Invariant 2: once the receipt is persisted, delivery is decided.
      // Removing the queue file is cleanup only (same path as an existing match).
      if (receiptPersisted) finishConfirmed(target);
      return 'next';
    }
  };

  const process = async (): Promise<JudgmentOutboxDeliveryResult> => {
    // [G6] Fairness. The delivery limit counts only records that make a
    // network attempt which changes their state (POST/GET with a budget, or
    // success). Held conflicts and receipt cleanups use no network and no
    // slot. Re-checks of already confirmed records never change state on
    // failure, so they run only in a second pass, with the slots that
    // unconfirmed records left: they can never starve an unsent event.
    const recheck: string[] = [];
    let stopped = false;
    for (const file of allFiles) {
      if (processed >= limit) break;
      const outcome = await handle(file, false);
      if (outcome === 'stop') { stopped = true; break; }
      if (outcome === 'recheck') recheck.push(file);
    }
    for (const file of stopped ? [] : recheck) {
      if (processed >= limit) break;
      if (await handle(file, true) === 'stop') break;
    }
    return {
      status: 'processed',
      delivered,
      failed,
      retryable,
      dead_lettered: deadLettered,
      deferred,
      ...(outOfScope > 0 ? { out_of_scope: outOfScope } : {}),
      ...(legacyUpgraded > 0 ? { legacy_upgraded: legacyUpgraded } : {}),
      pending: jsonFiles(options.paths.outboxDir, storage).length,
      ...(lastErrorCode ? { last_error_code: lastErrorCode } : {})
    };
  };
  return process();
}

function acquireSenderLock(
  lockPath: string,
  storage: JudgmentOutboxStorage,
  now: () => Date,
  staleAfterMs: number
): (() => void) | null {
  storage.mkdir(dirname(lockPath), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      storage.writeExclusive(lockPath, `${process.pid} ${now().toISOString()}\n`, 0o600);
      return () => {
        try { storage.unlink(lockPath); } catch { /* another sender released it */ }
      };
    } catch (error) {
      if (!isCode(error, 'EEXIST')) throw error;
      let stale = true;
      try { stale = now().getTime() - storage.stat(lockPath).mtimeMs > staleAfterMs; } catch { /* stale */ }
      if (!stale) return null;
      try { storage.unlink(lockPath); } catch { /* another sender replaced it */ }
    }
  }
  return null;
}

/** Execute an operation under the shared sender lock, or return busy. */
export async function withJudgmentOutboxSenderLock<T>(
  options: {
    lockPath: string;
    run: () => Promise<T> | T;
    storage?: JudgmentOutboxStorage;
    now?: () => Date;
    staleAfterMs?: number;
  }
): Promise<T | { status: 'busy' }> {
  const release = acquireSenderLock(
    options.lockPath,
    options.storage ?? nodeStorage,
    options.now ?? (() => new Date()),
    options.staleAfterMs ?? DEFAULT_STALE_LOCK_MS
  );
  if (!release) return { status: 'busy' };
  try {
    return await options.run();
  } finally {
    release();
  }
}

/** Deliver queued events while keeping retry, receipt, and lock behavior in the common core. */
export async function deliverJudgmentKnowledgeEventOutbox(
  options: JudgmentOutboxDeliveryOptions
): Promise<JudgmentOutboxDeliveryResult> {
  const now = options.now ?? (() => new Date());
  const run = () => deliverCore(options);
  if (options.acquireLock === false) return run();
  const result = await withJudgmentOutboxSenderLock({
    lockPath: options.paths.lockPath,
    storage: options.storage,
    now,
    staleAfterMs: options.staleLockAfterMs,
    run
  });
  if ('status' in result && result.status === 'busy') {
    return {
      status: 'busy',
      delivered: 0,
      failed: 0,
      retryable: 0,
      dead_lettered: 0,
      pending: jsonFiles(options.paths.outboxDir, options.storage ?? nodeStorage).length
    };
  }
  return result as JudgmentOutboxDeliveryResult;
}

export interface JudgmentOutboxSummary {
  pending: number;
  failing: number;
  dead_lettered: number;
  last_error_code: string | null;
}

/** Local summary used by Host diagnostics; it never calls the network. */
export function summarizeJudgmentKnowledgeEventOutbox(options: {
  paths: Pick<JudgmentOutboxPaths, 'outboxDir' | 'deadLetterDir'>;
  now?: () => Date;
  overdueAfterMs?: number;
  storage?: JudgmentOutboxStorage;
}): JudgmentOutboxSummary {
  const storage = options.storage ?? nodeStorage;
  const now = options.now ?? (() => new Date());
  const overdueAfterMs = options.overdueAfterMs ?? 15 * 60 * 1000;
  let failing = 0;
  let overdue = 0;
  let latest: { failedAt: string; code: string | null } | null = null;
  const files = jsonFiles(options.paths.outboxDir, storage);
  for (const file of files) {
    let queued: JudgmentQueuedEvent;
    try { queued = queuedEvent(parseJson(join(options.paths.outboxDir, file), storage), file); } catch { failing += 1; continue; }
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
    dead_lettered: jsonFiles(options.paths.deadLetterDir, storage).length,
    last_error_code: latest?.code ?? (overdue > 0 ? 'knowledge_event_delivery_overdue' : null)
  };
}

export async function listJudgmentKnowledgeEventOutboxExceptions(options: {
  directory: string;
  storage?: JudgmentOutboxStorage;
}): Promise<Array<{ code: string; event_id?: string; path: string; created_at?: string }>> {
  const storage = options.storage ?? nodeStorage;
  return jsonFiles(options.directory, storage).map((file) => {
    try {
      const queued = queuedEvent(parseJson(join(options.directory, file), storage), file);
      return {
        code: 'knowledge_event_outbox',
        event_id: queued.event.event_id,
        path: file,
        created_at: queued.delivery.queued_at
      };
    } catch {
      return { code: 'knowledge_event_outbox_corrupt', path: file };
    }
  });
}

export async function listKnowledgeEventDeadLetters(options: {
  directory: string;
  storage?: JudgmentOutboxStorage;
}): Promise<Array<{ code: string; event_id: string; path: string; created_at: string }>> {
  const storage = options.storage ?? nodeStorage;
  return jsonFiles(options.directory, storage).map((file) => {
    let queued: JudgmentQueuedEvent | null = null;
    try { queued = queuedEvent(parseJson(join(options.directory, file), storage), file); } catch { /* corrupt dead letter */ }
    return {
      code: 'knowledge_event_dead_letter',
      event_id: queued?.event.event_id ?? file.replace(/\.json$/u, ''),
      path: file,
      created_at: queued?.delivery.last_failed_at ?? queued?.delivery.queued_at ?? new Date().toISOString()
    };
  });
}

export interface JudgmentKnowledgeEventSink {
  enqueue(event: JudgmentKnowledgeEvent): JudgmentOutboxOperationResult | Promise<JudgmentOutboxOperationResult>;
}

/**
 * Host adapter candidate: the Host supplies only a completed event; runtime
 * path selection is injected here and can later be replaced without changing
 * the Host lifecycle or public response.
 */
export function createJudgmentKnowledgeEventOutboxSink(options: {
  paths: JudgmentOutboxPaths;
  storage?: JudgmentOutboxStorage;
  now?: () => Date;
}): JudgmentKnowledgeEventSink {
  return {
    enqueue: (event) => enqueueJudgmentKnowledgeEvent(event, {
      directory: options.paths.outboxDir,
      storage: options.storage,
      now: options.now
    })
  };
}
