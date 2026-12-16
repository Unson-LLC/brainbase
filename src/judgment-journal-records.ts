/**
 * Journal primitives of the Judgment Host, and a record store port that lets
 * an organization host keep its own records next to the Host journal.
 *
 * The Host journal stays the Host's: its episode, events and final receipt are
 * written only by the Host. An organization host often needs more records for
 * one turn or across turns (approvals, continuation budgets, delivery state).
 * Instead of copying the write rules, it opens a `JudgmentRecordStore`:
 *
 * - Records live under a namespace the organization chooses, outside the Host's
 *   own file names, so they can never overwrite Host artifacts.
 * - `writeOnce` never changes a record: writing the same value again is a no-op
 *   and a different value fails with `judgment_record_conflict`.
 * - `replace` swaps the whole record atomically.
 * - `withLock` serializes callers of one store with the same exclusive-create
 *   lock the Host uses for a turn.
 * - A record that is not a JSON object fails loudly with `judgment_record_corrupt`.
 *
 * The default implementation writes to the local journal root. Another
 * implementation of `JudgmentRecordStore` may be injected where records belong
 * elsewhere.
 */
import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { canonicalJson } from './judgment-resolution-contract.js';

type MaybePromise<T> = T | PromiseLike<T>;

const LOCK_ATTEMPTS = 100;
const LOCK_WAIT_MS = 10;

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && 'code' in error ? String((error as { code: unknown }).code) : undefined;
}

/** Writes a JSON object to a path that must not exist yet. Throws `EEXIST` when it does. */
export function writeImmutableJsonFile(path: string, value: Record<string, unknown>): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor: number | null = null;
  try {
    descriptor = openSync(temp, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    writeFileSync(descriptor, `${JSON.stringify(value)}\n`);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = null;
    linkSync(temp, path);
  } finally {
    if (descriptor !== null) {
      try { closeSync(descriptor); } catch { /* Preserve the primary error. */ }
    }
    try { unlinkSync(temp); } catch { /* The immutable target is authoritative. */ }
  }
}

/** Replaces a JSON object file atomically. */
export function replaceJsonFile(path: string, value: Record<string, unknown>): void {
  const directory = dirname(path);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temp = join(directory, `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`);
  let descriptor: number | null = null;
  try {
    descriptor = openSync(temp, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
    writeFileSync(descriptor, `${JSON.stringify(value)}\n`);
    fsyncSync(descriptor);
    closeSync(descriptor);
    descriptor = null;
    renameSync(temp, path);
  } catch (error) {
    try { unlinkSync(temp); } catch { /* Preserve the primary error. */ }
    throw error;
  } finally {
    if (descriptor !== null) {
      try { closeSync(descriptor); } catch { /* Preserve the primary error. */ }
    }
  }
}

/** Longest wait a caller may configure for a journal lock. */
export const MAX_JOURNAL_LOCK_TIMEOUT_MS = 600_000;

/** Validates a configured lock wait in ms. Throws `judgment_lock_timeout_invalid`. */
export function assertJournalLockTimeoutMs(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < LOCK_WAIT_MS || value > MAX_JOURNAL_LOCK_TIMEOUT_MS) {
    throw new TypeError('judgment_lock_timeout_invalid');
  }
  return value;
}

/**
 * Runs an operation while holding an exclusive-create lock file. Waits about
 * one second for the lock unless `timeoutMs` says otherwise.
 */
export async function withJournalLock<T>(
  lockPath: string,
  operation: () => MaybePromise<T>,
  options: { timeoutMs?: number } = {}
): Promise<T> {
  const waits = options.timeoutMs === undefined
    ? LOCK_ATTEMPTS
    : Math.ceil(assertJournalLockTimeoutMs(options.timeoutMs) / LOCK_WAIT_MS);
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  let descriptor: number | null = null;
  for (let attempt = 0; attempt <= waits; attempt += 1) {
    try {
      descriptor = openSync(lockPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
      break;
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
      if (attempt < waits) {
        await new Promise((resolveWait) => setTimeout(resolveWait, LOCK_WAIT_MS));
      }
    }
  }
  if (descriptor === null) throw new Error('judgment_episode_lock_timeout');
  let operationError: unknown;
  try {
    writeFileSync(descriptor, `${process.pid}\n`);
    return await operation();
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    let releaseError: unknown;
    try { closeSync(descriptor); } catch (error) { releaseError = error; }
    try { unlinkSync(lockPath); } catch (error) {
      releaseError ??= error;
    }
    if (releaseError && operationError === undefined) {
      throw new Error('judgment_episode_lock_release_failed', { cause: releaseError });
    }
  }
}

export interface JudgmentRecordStore {
  /** The record, or `null` when it does not exist. */
  read(name: string): MaybePromise<Record<string, unknown> | null>;
  /** Creates the record. The same value again is `unchanged`; a different value throws `judgment_record_conflict`. */
  writeOnce(name: string, value: Record<string, unknown>): MaybePromise<'created' | 'unchanged'>;
  /** Replaces the whole record atomically. */
  replace(name: string, value: Record<string, unknown>): MaybePromise<void>;
  /** Record names in this store, sorted. */
  list(): MaybePromise<string[]>;
  /** Serializes callers of this store. */
  withLock<T>(operation: () => MaybePromise<T>): Promise<T>;
}

const NAMESPACE_PATTERN = /^[a-z][a-z0-9-]{1,39}$/u;
const NAME_PATTERN = /^[a-z0-9][a-z0-9_-]{0,79}$/u;
const SESSION_REF_PATTERN = /^[a-f0-9]{64}$/u;
const RECORD_SUFFIX = '.json';

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function assertNamespace(namespace: string): void {
  if (typeof namespace !== 'string' || !NAMESPACE_PATTERN.test(namespace)) {
    throw new TypeError('judgment_record_namespace_invalid');
  }
}

function assertJournalRoot(journalRoot: string): string {
  if (typeof journalRoot !== 'string' || !isAbsolute(journalRoot)) throw new TypeError('judgment_record_root_invalid');
  return resolve(journalRoot);
}

function readRecordFile(path: string): Record<string, unknown> | null {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return null;
    throw error;
  }
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('judgment_record_corrupt'); }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('judgment_record_corrupt');
  return value as Record<string, unknown>;
}

function assertRecordValue(value: unknown): asserts value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('judgment_record_value_invalid');
}

function fileRecordStore(directory: string): JudgmentRecordStore {
  const pathOf = (name: string) => {
    if (typeof name !== 'string' || !NAME_PATTERN.test(name)) throw new TypeError('judgment_record_name_invalid');
    return join(directory, `${name}${RECORD_SUFFIX}`);
  };
  return Object.freeze({
    read: (name: string) => readRecordFile(pathOf(name)),
    writeOnce: (name: string, value: Record<string, unknown>) => {
      const path = pathOf(name);
      assertRecordValue(value);
      try {
        writeImmutableJsonFile(path, value);
        return 'created' as const;
      } catch (error) {
        if (errorCode(error) !== 'EEXIST') throw error;
        const existing = readRecordFile(path);
        if (existing && canonicalJson(existing) === canonicalJson(value)) return 'unchanged' as const;
        throw new Error('judgment_record_conflict');
      }
    },
    replace: (name: string, value: Record<string, unknown>) => {
      const path = pathOf(name);
      assertRecordValue(value);
      replaceJsonFile(path, value);
    },
    list: () => {
      try {
        return readdirSync(directory)
          .filter((entry) => entry.endsWith(RECORD_SUFFIX) && !entry.startsWith('.'))
          .map((entry) => entry.slice(0, -RECORD_SUFFIX.length))
          .filter((name) => NAME_PATTERN.test(name))
          .sort();
      } catch (error) {
        if (errorCode(error) === 'ENOENT') return [];
        throw error;
      }
    },
    withLock: <T>(operation: () => MaybePromise<T>) => withJournalLock(`${directory}.lock`, operation)
  });
}

/**
 * Records for one turn, kept beside that turn's Host journal files.
 * `session_ref` is the Host's session reference (a SHA-256 hex digest).
 */
export function openJudgmentTurnRecords(options: {
  journalRoot: string;
  session_ref: string;
  turn_id: string;
  namespace: string;
}): JudgmentRecordStore {
  const root = assertJournalRoot(options.journalRoot);
  if (typeof options.session_ref !== 'string' || !SESSION_REF_PATTERN.test(options.session_ref)) {
    throw new TypeError('judgment_record_session_ref_invalid');
  }
  if (typeof options.turn_id !== 'string' || options.turn_id.trim().length === 0) {
    throw new TypeError('judgment_record_turn_id_invalid');
  }
  assertNamespace(options.namespace);
  return fileRecordStore(join(root, options.session_ref, `${sha256(options.turn_id.trim())}.records`, options.namespace));
}

/**
 * Records shared across turns, such as a budget for one Task. `scope_ref` is
 * any stable key; only its digest reaches the file system.
 */
export function openJudgmentScopeRecords(options: {
  journalRoot: string;
  scope_ref: string;
  namespace: string;
}): JudgmentRecordStore {
  const root = assertJournalRoot(options.journalRoot);
  if (typeof options.scope_ref !== 'string' || options.scope_ref.length === 0) {
    throw new TypeError('judgment_record_scope_ref_invalid');
  }
  assertNamespace(options.namespace);
  return fileRecordStore(join(root, 'records', options.namespace, sha256(options.scope_ref)));
}
