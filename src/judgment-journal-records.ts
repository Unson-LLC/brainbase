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
  fstatSync,
  fsyncSync,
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
import { hostname } from 'node:os';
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
 * A lock whose owner cannot be checked (another host, unreadable or legacy
 * content) is removed only after it has been held this long: the longest wait
 * any caller may configure.
 */
export const JOURNAL_LOCK_STALE_MS = MAX_JOURNAL_LOCK_TIMEOUT_MS;

interface JournalLockOwner {
  readonly pid: number;
  readonly hostname: string | null;
  readonly acquiredAtMs: number;
}

function readJournalLockOwner(text: string, mtimeMs: number): JournalLockOwner | null {
  const legacy = /^([1-9][0-9]*)\n?$/u.exec(text);
  // Before owner metadata, the lock held only the pid of a local process.
  if (legacy) return { pid: Number(legacy[1]), hostname: hostname(), acquiredAtMs: mtimeMs };
  try {
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const { pid, hostname: host, acquired_at: acquiredAt } = value as Record<string, unknown>;
    const acquiredAtMs = typeof acquiredAt === 'string' ? Date.parse(acquiredAt) : Number.NaN;
    if (!Number.isSafeInteger(pid) || (pid as number) < 1 || typeof host !== 'string' || !host
      || !Number.isFinite(acquiredAtMs)) return null;
    return { pid: pid as number, hostname: host, acquiredAtMs };
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return errorCode(error) !== 'ESRCH';
  }
}

/**
 * A takeover lock is held only for the few file calls that judge and remove a
 * stale lock. One older than this was left by a process that stopped there.
 */
export const JOURNAL_LOCK_TAKEOVER_STALE_MS = 60_000;

function staleJournalLock(lockPath: string): { ino: number; dev: number } | null {
  const stat = statSync(lockPath);
  const owner = readJournalLockOwner(readFileSync(lockPath, 'utf8'), stat.mtimeMs);
  const ownerGone = owner !== null && owner.hostname === hostname() && !isProcessAlive(owner.pid);
  const heldSince = owner?.acquiredAtMs ?? stat.mtimeMs;
  const unverifiable = owner === null || owner.hostname !== hostname();
  return ownerGone || (unverifiable && Date.now() - heldSince > JOURNAL_LOCK_STALE_MS)
    ? { ino: stat.ino, dev: stat.dev }
    : null;
}

/**
 * Removes a takeover lock left by a process that stopped while holding it.
 * Two waiters that both find it old can still race here, but only after a
 * process stopped inside the few calls of a takeover.
 */
function removeStaleTakeoverLock(takeoverPath: string): void {
  try {
    if (Date.now() - statSync(takeoverPath).mtimeMs > JOURNAL_LOCK_TAKEOVER_STALE_MS) unlinkSync(takeoverPath);
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') throw error;
  }
}

/**
 * Removes the lock at `lockPath` when its owner is gone: a process on this
 * host that no longer runs, or, when the owner cannot be checked, a lock held
 * past `JOURNAL_LOCK_STALE_MS`. A live local owner is never removed.
 *
 * Judging and removing happen while holding `<lockPath>.takeover`, created
 * with O_EXCL, so only one waiter at a time can remove a stale lock. Without
 * it, two waiters could judge the same stale lock and the slower one would
 * remove the lock the faster one had just taken. Only the lock's owner and a
 * waiter holding the takeover lock ever remove the lock file, and an owner
 * that is gone does not, so the file judged stale is still the file removed.
 * Exported for tests.
 */
export function removeStaleJournalLock(lockPath: string): void {
  const takeoverPath = `${lockPath}.takeover`;
  let descriptor: number;
  try {
    descriptor = openSync(takeoverPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    removeStaleTakeoverLock(takeoverPath);
    return;
  }
  const held = fstatSync(descriptor);
  try {
    let stale: { ino: number; dev: number } | null;
    try {
      stale = staleJournalLock(lockPath);
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return;
      throw error;
    }
    if (stale) {
      try { unlinkSync(lockPath); } catch (error) {
        if (errorCode(error) !== 'ENOENT') throw error;
      }
    }
  } finally {
    closeSync(descriptor);
    try {
      const current = statSync(takeoverPath);
      if (current.ino === held.ino && current.dev === held.dev) unlinkSync(takeoverPath);
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
  }
}

/** Creates the lock file with its owner, or returns null when it exists. Never leaves a half-made lock. */
function createJournalLock(lockPath: string): number | null {
  let descriptor: number;
  try {
    descriptor = openSync(lockPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
  } catch (error) {
    if (errorCode(error) === 'EEXIST') return null;
    throw error;
  }
  try {
    writeFileSync(descriptor, `${JSON.stringify({ pid: process.pid, hostname: hostname(), acquired_at: new Date().toISOString() })}\n`);
    return descriptor;
  } catch (error) {
    try { closeSync(descriptor); } catch { /* Preserve the write error. */ }
    try { unlinkSync(lockPath); } catch { /* Preserve the write error. */ }
    throw error;
  }
}

/**
 * Runs an operation while holding an exclusive-create lock file. Waits about
 * one second for the lock unless `timeoutMs` says otherwise. The lock records
 * its owner's pid, host and time; a lock left by a process that no longer runs
 * is removed (see `removeStaleJournalLock`).
 */
export async function withJournalLock<T>(
  lockPath: string,
  operation: () => MaybePromise<T>,
  options: { timeoutMs?: number } = {}
): Promise<T> {
  const attempts = options.timeoutMs === undefined
    ? LOCK_ATTEMPTS
    : Math.ceil(assertJournalLockTimeoutMs(options.timeoutMs) / LOCK_WAIT_MS);
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  let descriptor: number | null = null;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    descriptor = createJournalLock(lockPath);
    if (descriptor !== null) break;
    removeStaleJournalLock(lockPath);
    descriptor = createJournalLock(lockPath);
    if (descriptor !== null) break;
    await new Promise((resolveWait) => setTimeout(resolveWait, LOCK_WAIT_MS));
  }
  if (descriptor === null) throw new Error('judgment_episode_lock_timeout');
  const held = fstatSync(descriptor);
  let operationError: unknown;
  try {
    return await operation();
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    let releaseError: unknown;
    try { closeSync(descriptor); } catch (error) { releaseError = error; }
    try {
      const current = statSync(lockPath);
      // Remove the lock only while it is still this owner's file.
      if (current.ino === held.ino && current.dev === held.dev) unlinkSync(lockPath);
      else releaseError ??= new Error('judgment_episode_lock_lost');
    } catch (error) {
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
