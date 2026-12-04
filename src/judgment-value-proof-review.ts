import { createHash } from 'node:crypto';
import { appendFile, mkdir, open, readdir, readFile, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
  placeJudgmentValueProof,
  validateJudgmentValueProof,
  type JudgmentValueProof
} from './judgment-value-proof.js';
import { defaultDataDir } from './paths.js';
import {
  resolveJudgmentJournalRoot,
  type JudgmentRuntimeConfig,
  type JudgmentRuntimeEnvironment
} from './judgment-runtime-config.js';

export const JUDGMENT_VALUE_PROOF_FILE_SUFFIX = '.value-proof.json';
/** The judgment Host's per-turn final record, next to the turn's value proof. */
const JUDGMENT_FINAL_FILE_SUFFIX = '.final.json';
export const JUDGMENT_VALUE_PROOF_FEEDBACK_SCHEMA = 'brainbase-judgment-value-proof-feedback-v1';
export const JUDGMENT_VALUE_PROOF_FEEDBACK_FILE = 'judgment-value-proof-feedback.jsonl';
export const JUDGMENT_VALUE_PROOF_ANSWER_SCHEMA = 'brainbase-judgment-value-proof-answer-v1';
export const JUDGMENT_VALUE_PROOF_ANSWER_FILE = 'judgment-value-proof-answers.jsonl';

/** Folders stat'ed or listed at once. Node runs file system calls on a small thread pool; this keeps it fed. */
const JOURNAL_FOLDER_CONCURRENCY = 16;
/**
 * A folder listed this soon after its last change is listed again on the next read: on file systems with
 * coarse timestamps (HFS+ 1 s, exFAT 2 s) a change right after the listing can keep the same mtime.
 */
const JOURNAL_LISTING_SETTLE_NS = 3_000_000_000n;
const FEEDBACK_SUMMARY_LIMIT = 500;
const ANSWER_LOCK_TIMEOUT_MS = 2_000;
/** A lock older than this was left by a write that stopped part way. */
const ANSWER_LOCK_STALE_MS = 30_000;
const DEFAULT_STALE_AFTER_MS = 48 * 60 * 60 * 1000;

export type JudgmentValueProofReviewSection = 'needs_human' | 'blocked' | 'continued' | 'other';
export type JudgmentValueProofFeedbackStatus = 'accepted' | 'corrected' | 'next_time_ask' | 'reverted';
/** What the owner's feedback asks to change. `delegation` is the ask/continue boundary. */
export type JudgmentValueProofFeedbackLayer =
  | 'delegation'
  | 'method'
  | 'objective'
  | 'world_model'
  | 'philosophy'
  | 'other';

const FEEDBACK_STATUSES: readonly JudgmentValueProofFeedbackStatus[] = [
  'accepted',
  'corrected',
  'next_time_ask',
  'reverted'
];
const SUMMARY_REQUIRED: readonly JudgmentValueProofFeedbackStatus[] = ['corrected', 'reverted'];
export const JUDGMENT_VALUE_PROOF_FEEDBACK_LAYERS: readonly JudgmentValueProofFeedbackLayer[] = [
  'delegation',
  'method',
  'objective',
  'world_model',
  'philosophy',
  'other'
];

export interface JudgmentValueProofJournalEntry {
  readonly file: string;
  readonly proof: JudgmentValueProof;
  /**
   * For a judgment waiting for the owner: when another turn of the same conversation was first finalized
   * after it, i.e. the conversation moved on (the owner answered there or changed the subject); null otherwise.
   */
  readonly conversation_moved_on_at?: string | null;
}

export interface JudgmentValueProofJournalRejection {
  readonly file: string;
  readonly reason: string;
}

export type JudgmentValueProofJournalRead =
  | { readonly status: 'unavailable'; readonly root: string; readonly reason: string }
  | {
    readonly status: 'available';
    readonly root: string;
    readonly entries: readonly JudgmentValueProofJournalEntry[];
    readonly rejected: readonly JudgmentValueProofJournalRejection[];
    readonly latest_recorded_at: string | null;
  };

export interface JudgmentValueProofFeedbackRecord {
  readonly schema_version: typeof JUDGMENT_VALUE_PROOF_FEEDBACK_SCHEMA;
  readonly feedback_id: string;
  readonly intent_id: string;
  readonly decision_attempt_id: string;
  readonly status: JudgmentValueProofFeedbackStatus;
  readonly summary: string | null;
  /** Absent on records written before the layer was introduced. */
  readonly target_layer?: JudgmentValueProofFeedbackLayer | null;
  readonly recorded_at: string;
}

export interface JudgmentValueProofFeedbackInput {
  readonly dataDir?: string;
  readonly intent_id: string;
  readonly decision_attempt_id: string;
  readonly status: JudgmentValueProofFeedbackStatus;
  readonly summary?: string | null;
  readonly target_layer?: JudgmentValueProofFeedbackLayer | null;
  readonly now?: Date;
}

/** `select` chooses one of the question's options; `reject` answers that none of them should be taken. */
export type JudgmentValueProofAnswerKind = 'select' | 'reject';
const ANSWER_KINDS: readonly JudgmentValueProofAnswerKind[] = ['select', 'reject'];

export interface JudgmentValueProofAnswerRecord {
  readonly schema_version: typeof JUDGMENT_VALUE_PROOF_ANSWER_SCHEMA;
  readonly answer_id: string;
  readonly intent_id: string;
  readonly decision_attempt_id: string;
  /** sha256 of the question text the owner answered. This is not the proof's `question_digest`. */
  readonly question_sha256: string;
  readonly kind: JudgmentValueProofAnswerKind;
  readonly selected_option_id: string | null;
  readonly selected_option_label: string | null;
  /** The owner confirmed the answer on the local screen. The launch token does not prove identity. */
  readonly owner_confirmation: 'local_web_confirmed';
  /** Recording an answer never resumes the stopped work. */
  readonly resume: 'not_started';
  readonly recorded_at: string;
}

export interface JudgmentValueProofAnswerInput {
  readonly dataDir?: string;
  readonly proof: JudgmentValueProof;
  readonly kind: JudgmentValueProofAnswerKind;
  readonly selected_option_id?: string | null;
  /** Must be true: the owner confirmed this answer on the screen before it was sent. */
  readonly confirmed: boolean;
  readonly now?: Date;
  readonly lockTimeoutMs?: number;
}

/** A different answer is already recorded for the judgment. The recorded one is never overwritten. */
export class JudgmentValueProofAnswerConflictError extends Error {
  readonly existing: JudgmentValueProofAnswerRecord;

  constructor(existing: JudgmentValueProofAnswerRecord) {
    super('judgment_value_proof_answer_conflict');
    this.name = 'JudgmentValueProofAnswerConflictError';
    this.existing = existing;
  }
}

export interface JudgmentValueProofReviewItem {
  readonly file: string;
  readonly section: JudgmentValueProofReviewSection;
  readonly proof: JudgmentValueProof;
  readonly feedback_history: readonly JudgmentValueProofFeedbackRecord[];
  /** The owner's recorded answer to a judgment returned to them; null when there is none. */
  readonly answer?: JudgmentValueProofAnswerRecord | null;
  /** See `JudgmentValueProofJournalEntry.conversation_moved_on_at`. Such a judgment is no longer answered here. */
  readonly conversation_moved_on_at?: string | null;
}

export type JudgmentValueProofReviewHome =
  | { readonly status: 'unavailable'; readonly root: string; readonly reason: string }
  | {
    readonly status: 'available';
    readonly root: string;
    readonly coverage: {
      readonly saved: number;
      readonly rejected: number;
      readonly latest_recorded_at: string | null;
      readonly possibly_stalled: boolean;
    };
    readonly sections: Readonly<Record<JudgmentValueProofReviewSection, readonly JudgmentValueProofReviewItem[]>>;
    readonly delegation_map: JudgmentDelegationMap;
    readonly rejected: readonly JudgmentValueProofJournalRejection[];
  };

/** Whether Brainbase currently proceeds on a kind of judgment, is being checked, or asks the owner. */
export type JudgmentDelegationState = 'delegated' | 'verifying' | 'returned';
/** Rows are kinds when recorded; otherwise the reason code, which is not a kind and is shown apart. */
export type JudgmentDelegationRowSource = 'judgment_kind' | 'reason_code' | 'unrecorded';

export type JudgmentDelegationStateBasis =
  | { readonly reason: 'latest_judgment_returned'; readonly at: string }
  | {
    readonly reason: 'latest_feedback';
    readonly status: JudgmentValueProofFeedbackStatus;
    readonly target_layer: JudgmentValueProofFeedbackLayer | null;
    readonly at: string;
  }
  | { readonly reason: 'no_feedback' };

export interface JudgmentDelegationItemRef {
  readonly intent_id: string;
  readonly decision_attempt_id: string;
  readonly row_key: string;
}

export interface JudgmentDelegationRow {
  readonly key: string;
  readonly source: JudgmentDelegationRowSource;
  /** Kind label or reason code; null for judgments that recorded neither. */
  readonly label: string | null;
  readonly state: JudgmentDelegationState;
  readonly state_basis: JudgmentDelegationStateBasis;
  readonly counts: {
    readonly continued: number;
    readonly returned: number;
    readonly rated: number;
    readonly by_feedback: Readonly<Record<JudgmentValueProofFeedbackStatus, number>>;
    readonly corrected_or_reverted: number;
    readonly inherited: number;
  };
  readonly latest_recorded_at: string;
  /** Newest first. */
  readonly items: readonly JudgmentDelegationItemRef[];
}

export interface JudgmentDelegationMap {
  readonly judged: number;
  readonly kind_recorded: number;
  readonly rated: number;
  /** Kind rows first, then reason-code rows, then the unrecorded row. */
  readonly rows: readonly JudgmentDelegationRow[];
  /** Continued without asking, then corrected or reverted by the owner (P14). */
  readonly corrected_after_continue: readonly JudgmentDelegationItemRef[];
  /** Continued without asking after the owner asked to be asked for that row. */
  readonly continued_after_ask: readonly JudgmentDelegationItemRef[];
}

/**
 * Preserves the backward-compatible `<dataDir>/judgment-journal` default rooted at
 * `dataDir` (or `BRAINBASE_PERSONAL_OS_DIR` / `~/.brainbase/personal-os` when omitted).
 * Callers that want Hook-style `BRAINBASE_JUDGMENT_JOURNAL_DIR` override resolution
 * should use `resolveJudgmentJournalRoot(env, options)` directly.
 */
export function defaultJudgmentJournalRoot(
  dataDir?: string,
  env: JudgmentRuntimeEnvironment = process.env
): string {
  if (dataDir !== undefined) {
    return join(resolve(dataDir), 'judgment-journal');
  }
  return resolveJudgmentJournalRoot({
    BRAINBASE_PERSONAL_OS_DIR: env.BRAINBASE_PERSONAL_OS_DIR
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined;
}

function compareRecordedAtDesc(left: string, right: string): number {
  return left < right ? 1 : left > right ? -1 : 0;
}

async function readProofFile(file: string): Promise<JudgmentValueProofJournalEntry | JudgmentValueProofJournalRejection> {
  try {
    const proof = validateJudgmentValueProof(JSON.parse(await readFile(file, 'utf8')) as JudgmentValueProof);
    return { file, proof };
  } catch (error) {
    return { file, reason: errorMessage(error) };
  }
}

/** The `finalized_at` of a turn's final record, or null when it cannot be read as a time. */
async function readFinalizedAt(file: string): Promise<string | null> {
  try {
    const value = (JSON.parse(await readFile(file, 'utf8')) as { finalized_at?: unknown }).finalized_at;
    return typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? value : null;
  } catch {
    return null;
  }
}

/**
 * The judgment Host keeps each conversation in its own folder, one `<turn>.final.json` per finished turn.
 * Returns when the first later turn of the same conversation was finalized after the waiting turn (compared
 * with the waiting turn's own final, or the proof's recorded time when that is missing). An unreadable final
 * is not evidence that the conversation moved on.
 */
async function conversationMovedOnAt(file: string, proof: JudgmentValueProof): Promise<string | null> {
  const folder = dirname(file);
  const ownFinal = `${basename(file, JUDGMENT_VALUE_PROOF_FILE_SUFFIX)}${JUDGMENT_FINAL_FILE_SUFFIX}`;
  const since = Date.parse(await readFinalizedAt(join(folder, ownFinal)) ?? proof.recorded_at);
  let names: string[];
  try {
    names = await readdir(folder);
  } catch {
    return null;
  }
  let first: string | null = null;
  for (const name of names) {
    if (!name.endsWith(JUDGMENT_FINAL_FILE_SUFFIX) || name === ownFinal) continue;
    const at = await readFinalizedAt(join(folder, name));
    if (at && Date.parse(at) > since && (first === null || Date.parse(at) < Date.parse(first))) first = at;
  }
  return first;
}

/** Maps with at most `limit` calls in flight; results keep the input order. */
async function mapConcurrently<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const work = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++;
      results[index] = await map(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));
  return results;
}

async function listValueProofFiles(folder: string): Promise<string[]> {
  return (await readdir(folder, { withFileTypes: true }))
    .filter((child) => child.isFile() && child.name.endsWith(JUDGMENT_VALUE_PROOF_FILE_SUFFIX))
    .map((child) => join(folder, child.name));
}

interface JournalFolderListing {
  readonly ino: bigint;
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
  /** Wall-clock time taken before the folder was stat'ed and listed. */
  readonly listedAtNs: bigint;
  readonly files: readonly string[];
}

/**
 * Remembers which value proofs each folder of a judgment journal held, so that a later read lists only
 * the folders that changed. A folder is listed again when its inode, mtime or ctime differs from the
 * listing, or when it was listed within a few seconds of its last change. The judgment Host creates
 * value proofs and finals by linking a new file and never rewrites them, so every new or removed file
 * changes the folder's mtime. It keeps no proof contents; every read still reads each proof.
 * Use one cache per journal.
 */
export class JudgmentValueProofJournalCache {
  readonly #folders = new Map<string, JournalFolderListing>();

  /** The value proof files in `folder`, reusing the last listing while the folder is unchanged. */
  async valueProofFiles(folder: string): Promise<readonly string[]> {
    const listedAtNs = BigInt(Date.now()) * 1_000_000n;
    const { ino, mtimeNs, ctimeNs } = await stat(folder, { bigint: true });
    const listing = this.#folders.get(folder);
    if (listing && listing.ino === ino && listing.mtimeNs === mtimeNs && listing.ctimeNs === ctimeNs
      && listing.listedAtNs - mtimeNs >= JOURNAL_LISTING_SETTLE_NS) {
      return listing.files;
    }
    const files = await listValueProofFiles(folder);
    this.#folders.set(folder, { ino, mtimeNs, ctimeNs, listedAtNs, files });
    return files;
  }

  /** Forgets folders that are no longer in the journal. */
  retainOnly(folders: ReadonlySet<string>): void {
    for (const folder of this.#folders.keys()) {
      if (!folders.has(folder)) this.#folders.delete(folder);
    }
  }
}

/**
 * Reads saved judgment value proofs from `<root>/*.value-proof.json` and
 * `<root>/<session>/*.value-proof.json`. The journal is read-only here.
 * With `cache`, folders unchanged since an earlier read are not listed again; without it every folder is listed.
 */
export async function readJudgmentValueProofJournal(
  options: {
    readonly root?: string;
    readonly runtimeConfig?: Pick<JudgmentRuntimeConfig, 'journalRoot'>;
    readonly env?: JudgmentRuntimeEnvironment;
    readonly cache?: JudgmentValueProofJournalCache;
  } = {}
): Promise<JudgmentValueProofJournalRead> {
  const root = resolve(
    options.root
    ?? options.runtimeConfig?.journalRoot
    ?? (options.env !== undefined ? resolveJudgmentJournalRoot(options.env) : defaultJudgmentJournalRoot())
  );
  let topLevel;
  try {
    topLevel = await readdir(root, { withFileTypes: true });
  } catch (error) {
    const code = errorCode(error);
    const reason = code === 'ENOENT'
      ? 'judgment_journal_not_found'
      : code === 'ENOTDIR'
        ? 'judgment_journal_not_directory'
        : `judgment_journal_unreadable:${code ?? errorMessage(error)}`;
    return { status: 'unavailable', root, reason };
  }

  const files: string[] = [];
  const folders: string[] = [];
  for (const entry of topLevel) {
    const path = join(root, entry.name);
    if (entry.isFile() && entry.name.endsWith(JUDGMENT_VALUE_PROOF_FILE_SUFFIX)) {
      files.push(path);
    } else if (entry.isDirectory()) {
      folders.push(path);
    }
  }
  const { cache } = options;
  const nested = await mapConcurrently(folders, JOURNAL_FOLDER_CONCURRENCY,
    (folder) => cache ? cache.valueProofFiles(folder) : listValueProofFiles(folder));
  cache?.retainOnly(new Set(folders));
  for (const folderFiles of nested) files.push(...folderFiles);

  const results = await Promise.all(files.sort().map(readProofFile));
  const entries = (await Promise.all(results
    .filter((result): result is JudgmentValueProofJournalEntry => 'proof' in result)
    .map(async (entry) => ({
      ...entry,
      // Only a judgment inside a conversation folder can tell whether its conversation moved on.
      conversation_moved_on_at: entry.proof.state === 'waiting_human' && dirname(entry.file) !== root
        ? await conversationMovedOnAt(entry.file, entry.proof)
        : null
    }))))
    .sort((left, right) => compareRecordedAtDesc(left.proof.recorded_at, right.proof.recorded_at)
      || left.file.localeCompare(right.file));
  const rejected = results.filter((result): result is JudgmentValueProofJournalRejection => 'reason' in result);

  return {
    status: 'available',
    root,
    entries,
    rejected,
    latest_recorded_at: entries[0]?.proof.recorded_at ?? null
  };
}

export function classifyJudgmentValueProof(proof: JudgmentValueProof): JudgmentValueProofReviewSection {
  if (placeJudgmentValueProof(proof).web_surface === 'none') return 'other';
  if (proof.state === 'waiting_human') return 'needs_human';
  if (proof.state === 'blocked') return 'blocked';
  if (proof.interruption.resolution === 'continued_without_human') return 'continued';
  return 'other';
}

function feedbackFile(dataDir?: string): string {
  return join(resolve(dataDir ?? defaultDataDir()), JUDGMENT_VALUE_PROOF_FEEDBACK_FILE);
}

function requiredId(value: string, field: string): string {
  const normalized = typeof value === 'string' ? value.trim() : '';
  if (!normalized) throw new TypeError(`${field} must be a non-empty string`);
  return normalized;
}

function normalizeSummary(status: JudgmentValueProofFeedbackStatus, summary: string | null | undefined): string | null {
  const normalized = typeof summary === 'string' ? summary.trim() : '';
  if (!normalized && SUMMARY_REQUIRED.includes(status)) {
    throw new TypeError(`${status} feedback requires summary`);
  }
  if (Array.from(normalized).length > FEEDBACK_SUMMARY_LIMIT) {
    throw new TypeError(`feedback summary must be at most ${FEEDBACK_SUMMARY_LIMIT} characters`);
  }
  return normalized || null;
}

/**
 * `next_time_ask` always targets the delegation boundary; `corrected` must say what it corrects;
 * `accepted` and `reverted` carry no layer.
 */
function normalizeTargetLayer(
  status: JudgmentValueProofFeedbackStatus,
  layer: JudgmentValueProofFeedbackLayer | null | undefined
): JudgmentValueProofFeedbackLayer | null {
  if (layer !== undefined && layer !== null && !JUDGMENT_VALUE_PROOF_FEEDBACK_LAYERS.includes(layer)) {
    throw new TypeError(`unsupported feedback target_layer: ${String(layer)}`);
  }
  if (status === 'next_time_ask') {
    if (layer && layer !== 'delegation') throw new TypeError('next_time_ask feedback targets delegation');
    return 'delegation';
  }
  if (status === 'corrected') {
    if (!layer) throw new TypeError('corrected feedback requires target_layer');
    return layer;
  }
  if (layer) throw new TypeError(`${status} feedback does not take target_layer`);
  return null;
}

function feedbackId(
  decisionAttemptId: string,
  status: JudgmentValueProofFeedbackStatus,
  layer: JudgmentValueProofFeedbackLayer | null,
  summary: string | null
): string {
  return `sha256:${createHash('sha256').update(`${decisionAttemptId}\n${status}\n${layer ?? ''}\n${summary ?? ''}`).digest('hex')}`;
}

function parseFeedbackRecord(line: string, lineNumber: number): JudgmentValueProofFeedbackRecord {
  let value: Partial<JudgmentValueProofFeedbackRecord>;
  try {
    value = JSON.parse(line) as Partial<JudgmentValueProofFeedbackRecord>;
  } catch (error) {
    throw new Error(`judgment_value_proof_feedback_corrupt:line_${lineNumber}`, { cause: error });
  }
  if (value.schema_version !== JUDGMENT_VALUE_PROOF_FEEDBACK_SCHEMA
    || !FEEDBACK_STATUSES.includes(value.status as JudgmentValueProofFeedbackStatus)
    || typeof value.feedback_id !== 'string'
    || typeof value.intent_id !== 'string'
    || typeof value.decision_attempt_id !== 'string'
    || typeof value.recorded_at !== 'string'
    || !(value.summary === null || typeof value.summary === 'string')
    || !(value.target_layer === undefined || value.target_layer === null
      || JUDGMENT_VALUE_PROOF_FEEDBACK_LAYERS.includes(value.target_layer))) {
    throw new Error(`judgment_value_proof_feedback_invalid:line_${lineNumber}`);
  }
  return value as JudgmentValueProofFeedbackRecord;
}

/** Reads all recorded feedback in append order. A missing file means no feedback has been recorded. */
export async function readJudgmentValueProofFeedback(
  options: { readonly dataDir?: string } = {}
): Promise<readonly JudgmentValueProofFeedbackRecord[]> {
  let text: string;
  try {
    text = await readFile(feedbackFile(options.dataDir), 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
  return text.split('\n')
    .map((line, index) => ({ line, lineNumber: index + 1 }))
    .filter(({ line }) => line.trim())
    .map(({ line, lineNumber }) => parseFeedbackRecord(line, lineNumber));
}

/**
 * Appends one owner feedback record without touching the judgment journal.
 * Re-sending the same attempt, status and summary returns the existing record.
 */
export async function recordJudgmentValueProofFeedback(
  input: JudgmentValueProofFeedbackInput
): Promise<{ readonly record: JudgmentValueProofFeedbackRecord; readonly created: boolean }> {
  const intentId = requiredId(input.intent_id, 'intent_id');
  const decisionAttemptId = requiredId(input.decision_attempt_id, 'decision_attempt_id');
  if (!FEEDBACK_STATUSES.includes(input.status)) {
    throw new TypeError(`unsupported feedback status: ${String(input.status)}`);
  }
  const summary = normalizeSummary(input.status, input.summary);
  const targetLayer = normalizeTargetLayer(input.status, input.target_layer);
  const id = feedbackId(decisionAttemptId, input.status, targetLayer, summary);

  const existing = (await readJudgmentValueProofFeedback({ dataDir: input.dataDir }))
    .find((record) => record.feedback_id === id);
  if (existing) return { record: existing, created: false };

  const record: JudgmentValueProofFeedbackRecord = {
    schema_version: JUDGMENT_VALUE_PROOF_FEEDBACK_SCHEMA,
    feedback_id: id,
    intent_id: intentId,
    decision_attempt_id: decisionAttemptId,
    status: input.status,
    summary,
    target_layer: targetLayer,
    recorded_at: (input.now ?? new Date()).toISOString()
  };
  const file = feedbackFile(input.dataDir);
  await mkdir(dirname(file), { recursive: true });
  await appendFile(file, `${JSON.stringify(record)}\n`, 'utf8');

  const readBack = (await readJudgmentValueProofFeedback({ dataDir: input.dataDir }))
    .find((entry) => entry.feedback_id === id);
  if (!readBack) throw new Error('judgment_value_proof_feedback_readback_missing');
  return { record: readBack, created: true };
}

function answerFile(dataDir?: string): string {
  return join(resolve(dataDir ?? defaultDataDir()), JUDGMENT_VALUE_PROOF_ANSWER_FILE);
}

function sha256(text: string): string {
  return `sha256:${createHash('sha256').update(text).digest('hex')}`;
}

function parseAnswerRecord(line: string, lineNumber: number): JudgmentValueProofAnswerRecord {
  let value: Partial<JudgmentValueProofAnswerRecord>;
  try {
    value = JSON.parse(line) as Partial<JudgmentValueProofAnswerRecord>;
  } catch (error) {
    throw new Error(`judgment_value_proof_answer_corrupt:line_${lineNumber}`, { cause: error });
  }
  const optionMatchesKind = value.kind === 'select'
    ? typeof value.selected_option_id === 'string' && typeof value.selected_option_label === 'string'
    : value.selected_option_id === null && value.selected_option_label === null;
  if (value.schema_version !== JUDGMENT_VALUE_PROOF_ANSWER_SCHEMA
    || !ANSWER_KINDS.includes(value.kind as JudgmentValueProofAnswerKind)
    || !optionMatchesKind
    || typeof value.answer_id !== 'string'
    || typeof value.intent_id !== 'string'
    || typeof value.decision_attempt_id !== 'string'
    || typeof value.question_sha256 !== 'string'
    || value.owner_confirmation !== 'local_web_confirmed'
    || value.resume !== 'not_started'
    || typeof value.recorded_at !== 'string') {
    throw new Error(`judgment_value_proof_answer_invalid:line_${lineNumber}`);
  }
  return value as JudgmentValueProofAnswerRecord;
}

/** Reads all recorded answers in append order. A missing file means no answer has been recorded. */
export async function readJudgmentValueProofAnswers(
  options: { readonly dataDir?: string } = {}
): Promise<readonly JudgmentValueProofAnswerRecord[]> {
  let text: string;
  try {
    text = await readFile(answerFile(options.dataDir), 'utf8');
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return [];
    throw error;
  }
  return text.split('\n')
    .map((line, index) => ({ line, lineNumber: index + 1 }))
    .filter(({ line }) => line.trim())
    .map(({ line, lineNumber }) => parseAnswerRecord(line, lineNumber));
}

/**
 * Runs `operation` while holding `<file>.lock`, created exclusively, so that two writers cannot
 * both record an answer for the same judgment. A lock left by a stopped write expires.
 */
async function withAnswerLock<T>(file: string, timeoutMs: number, operation: () => Promise<T>): Promise<T> {
  const lock = `${file}.lock`;
  await mkdir(dirname(file), { recursive: true });
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await (await open(lock, 'wx')).close();
      break;
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') throw error;
    }
    let ageMs: number | null = null;
    try {
      ageMs = Date.now() - (await stat(lock)).mtimeMs;
    } catch (error) {
      if (errorCode(error) !== 'ENOENT') throw error;
    }
    if (ageMs === null) continue;
    if (ageMs > ANSWER_LOCK_STALE_MS) {
      await unlink(lock).catch(() => undefined);
      continue;
    }
    if (Date.now() >= deadline) throw new Error('judgment_value_proof_answer_lock_busy');
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  try {
    return await operation();
  } finally {
    await unlink(lock).catch(() => undefined);
  }
}

/**
 * Records the owner's answer to a judgment returned to them, without touching the judgment journal
 * and without resuming the work. One answer per judgment: re-sending the same answer returns the
 * recorded one, and a different answer is refused with `JudgmentValueProofAnswerConflictError`.
 */
export async function recordJudgmentValueProofAnswer(
  input: JudgmentValueProofAnswerInput
): Promise<{ readonly record: JudgmentValueProofAnswerRecord; readonly created: boolean }> {
  if (!ANSWER_KINDS.includes(input.kind)) throw new TypeError(`unsupported answer kind: ${String(input.kind)}`);
  const proof = validateJudgmentValueProof(input.proof);
  const question = proof.human_decision;
  if (classifyJudgmentValueProof(proof) !== 'needs_human' || !question) {
    throw new TypeError('judgment is not waiting for the owner');
  }
  const optionId = typeof input.selected_option_id === 'string' && input.selected_option_id.trim()
    ? input.selected_option_id.trim()
    : null;
  let optionLabel: string | null = null;
  if (input.kind === 'select') {
    if (!optionId) throw new TypeError('select answer requires selected_option_id');
    const option = question.options.find((entry) => entry.id === optionId);
    if (!option) throw new TypeError('selected_option_id is not an option of this question');
    optionLabel = option.label;
  } else if (optionId) {
    throw new TypeError('reject answer does not take selected_option_id');
  }
  if (input.confirmed !== true) throw new TypeError('answer requires explicit confirmation');

  const questionSha256 = sha256(question.question);
  const id = sha256(`${proof.decision_attempt_id}\n${questionSha256}\n${input.kind}\n${optionId ?? ''}`);
  const file = answerFile(input.dataDir);
  return withAnswerLock(file, input.lockTimeoutMs ?? ANSWER_LOCK_TIMEOUT_MS, async () => {
    const existing = (await readJudgmentValueProofAnswers({ dataDir: input.dataDir }))
      .find((record) => record.intent_id === proof.intent_id && record.decision_attempt_id === proof.decision_attempt_id);
    if (existing) {
      if (existing.answer_id === id) return { record: existing, created: false };
      throw new JudgmentValueProofAnswerConflictError(existing);
    }
    const record: JudgmentValueProofAnswerRecord = {
      schema_version: JUDGMENT_VALUE_PROOF_ANSWER_SCHEMA,
      answer_id: id,
      intent_id: proof.intent_id,
      decision_attempt_id: proof.decision_attempt_id,
      question_sha256: questionSha256,
      kind: input.kind,
      selected_option_id: optionId,
      selected_option_label: optionLabel,
      owner_confirmation: 'local_web_confirmed',
      resume: 'not_started',
      recorded_at: (input.now ?? new Date()).toISOString()
    };
    await appendFile(file, `${JSON.stringify(record)}\n`, 'utf8');
    const readBack = (await readJudgmentValueProofAnswers({ dataDir: input.dataDir }))
      .find((entry) => entry.answer_id === id);
    if (!readBack) throw new Error('judgment_value_proof_answer_readback_missing');
    return { record: readBack, created: true };
  });
}

/** Returns the proof with its latest owner feedback applied, plus the feedback history for that attempt. */
export function applyJudgmentValueProofFeedback(
  proof: JudgmentValueProof,
  records: readonly JudgmentValueProofFeedbackRecord[]
): { readonly proof: JudgmentValueProof; readonly history: readonly JudgmentValueProofFeedbackRecord[] } {
  const history = records.filter((record) => record.intent_id === proof.intent_id
    && record.decision_attempt_id === proof.decision_attempt_id);
  const latest = history.at(-1);
  if (!latest) return { proof, history };
  const applied: JudgmentValueProof = {
    ...proof,
    feedback: {
      status: latest.status,
      summary: latest.summary,
      evidence_ref: {
        kind: 'human_feedback',
        ref: `judgment-value-proof-feedback:${latest.feedback_id}`,
        status: 'verified',
        label: '本人の評価'
      }
    }
  };
  return { proof: validateJudgmentValueProof(applied), history };
}

export function buildJudgmentValueProofReviewHome(
  journal: JudgmentValueProofJournalRead,
  feedback: readonly JudgmentValueProofFeedbackRecord[],
  options: {
    readonly now?: Date;
    readonly staleAfterMs?: number;
    /** Recorded answers; the first answer for a judgment is the one shown. */
    readonly answers?: readonly JudgmentValueProofAnswerRecord[];
  } = {}
): JudgmentValueProofReviewHome {
  if (journal.status === 'unavailable') return journal;

  const answers = new Map<string, JudgmentValueProofAnswerRecord>();
  for (const answer of options.answers ?? []) {
    const key = `${answer.intent_id}\u0000${answer.decision_attempt_id}`;
    if (!answers.has(key)) answers.set(key, answer);
  }
  const sections: Record<JudgmentValueProofReviewSection, JudgmentValueProofReviewItem[]> = {
    needs_human: [],
    blocked: [],
    continued: [],
    other: []
  };
  for (const entry of journal.entries) {
    const { proof, history } = applyJudgmentValueProofFeedback(entry.proof, feedback);
    const section = classifyJudgmentValueProof(proof);
    const answer = answers.get(`${proof.intent_id}\u0000${proof.decision_attempt_id}`) ?? null;
    sections[section].push({
      file: entry.file,
      section,
      proof,
      feedback_history: history,
      answer,
      conversation_moved_on_at: entry.conversation_moved_on_at ?? null
    });
  }

  const delegationMap = buildJudgmentDelegationMap(
    [...sections.needs_human, ...sections.blocked, ...sections.continued],
    feedback
  );

  const now = (options.now ?? new Date()).getTime();
  const staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
  const latest = journal.latest_recorded_at === null ? null : Date.parse(journal.latest_recorded_at);
  const possiblyStalled = latest === null || Number.isNaN(latest) || now - latest > staleAfterMs;

  return {
    status: 'available',
    root: journal.root,
    coverage: {
      saved: journal.entries.length,
      rejected: journal.rejected.length,
      latest_recorded_at: journal.latest_recorded_at,
      possibly_stalled: possiblyStalled
    },
    sections,
    delegation_map: delegationMap,
    rejected: journal.rejected
  };
}

function delegationRowIdentity(proof: JudgmentValueProof): {
  readonly key: string;
  readonly source: JudgmentDelegationRowSource;
  readonly label: string | null;
} {
  const kind = proof.decision.judgment_kind;
  if (kind) return { key: `kind:${kind.key}`, source: 'judgment_kind', label: kind.label };
  const reason = proof.interruption.reason_code?.trim();
  if (reason) return { key: `reason:${reason}`, source: 'reason_code', label: reason };
  return { key: 'unrecorded', source: 'unrecorded', label: null };
}

function laterFeedback(
  left: { readonly record: JudgmentValueProofFeedbackRecord; readonly order: number } | null,
  right: { readonly record: JudgmentValueProofFeedbackRecord; readonly order: number }
): boolean {
  return !left || right.record.recorded_at > left.record.recorded_at
    || (right.record.recorded_at === left.record.recorded_at && right.order > left.order);
}

function returnsDelegation(record: JudgmentValueProofFeedbackRecord): boolean {
  return record.status === 'next_time_ask' || record.status === 'reverted'
    || (record.status === 'corrected' && record.target_layer === 'delegation');
}

function newestFirst(entries: readonly { readonly ref: JudgmentDelegationItemRef; readonly at: string }[]): JudgmentDelegationItemRef[] {
  return [...entries].sort((left, right) => compareRecordedAtDesc(left.at, right.at)).map((entry) => entry.ref);
}

function itemRef(item: JudgmentValueProofReviewItem, rowKey: string): JudgmentDelegationItemRef {
  return { intent_id: item.proof.intent_id, decision_attempt_id: item.proof.decision_attempt_id, row_key: rowKey };
}

/**
 * Groups reviewable judgments by kind and decides, per kind, whether Brainbase is trusted to
 * proceed, is still being checked, or returns the judgment to the owner. Deterministic: the state
 * follows only the newest judgment and the newest owner feedback in the row.
 */
export function buildJudgmentDelegationMap(
  items: readonly JudgmentValueProofReviewItem[],
  feedback: readonly JudgmentValueProofFeedbackRecord[]
): JudgmentDelegationMap {
  const order = new Map(feedback.map((record, index) => [record, index]));
  const sorted = [...items].sort((left, right) => compareRecordedAtDesc(left.proof.recorded_at, right.proof.recorded_at)
    || left.file.localeCompare(right.file));
  const groups = new Map<string, { identity: ReturnType<typeof delegationRowIdentity>; items: JudgmentValueProofReviewItem[] }>();
  for (const item of sorted) {
    const identity = delegationRowIdentity(item.proof);
    const group = groups.get(identity.key) ?? { identity, items: [] };
    group.items.push(item);
    groups.set(identity.key, group);
  }

  const correctedAfterContinue: { ref: JudgmentDelegationItemRef; at: string }[] = [];
  const continuedAfterAsk: { ref: JudgmentDelegationItemRef; at: string }[] = [];
  const rows: JudgmentDelegationRow[] = [];
  for (const { identity, items: rowItems } of groups.values()) {
    const byFeedback: Record<JudgmentValueProofFeedbackStatus, number> = { accepted: 0, corrected: 0, next_time_ask: 0, reverted: 0 };
    let latestFeedback: { record: JudgmentValueProofFeedbackRecord; order: number } | null = null;
    // The first ask is the cutoff: every later judgment that still proceeded without asking ignored it.
    let firstAsk: JudgmentValueProofFeedbackRecord | null = null;
    let continued = 0;
    let returned = 0;
    let rated = 0;
    let inherited = 0;
    for (const item of rowItems) {
      const resolution = item.proof.interruption.resolution;
      if (resolution === 'continued_without_human') continued += 1;
      if (resolution === 'human_required') returned += 1;
      if ((item.proof.decision.inheritance?.sources.length ?? 0) > 0) inherited += 1;
      const latest = item.feedback_history.at(-1);
      if (latest) {
        rated += 1;
        byFeedback[latest.status] += 1;
        if (resolution === 'continued_without_human' && (latest.status === 'corrected' || latest.status === 'reverted')) {
          correctedAfterContinue.push({ ref: itemRef(item, identity.key), at: item.proof.recorded_at });
        }
      }
      for (const record of item.feedback_history) {
        const candidate = { record, order: order.get(record) ?? -1 };
        if (laterFeedback(latestFeedback, candidate)) latestFeedback = candidate;
        if (record.status === 'next_time_ask' && (!firstAsk || record.recorded_at < firstAsk.recorded_at)) firstAsk = record;
      }
    }
    if (firstAsk) {
      for (const item of rowItems) {
        if (item.proof.interruption.resolution === 'continued_without_human'
          && item.proof.recorded_at > firstAsk.recorded_at
          && item.feedback_history.at(-1)?.status !== 'accepted') {
          continuedAfterAsk.push({ ref: itemRef(item, identity.key), at: item.proof.recorded_at });
        }
      }
    }

    const newest = rowItems[0].proof;
    let state: JudgmentDelegationState;
    let basis: JudgmentDelegationStateBasis;
    const feedbackBasis = (record: JudgmentValueProofFeedbackRecord): JudgmentDelegationStateBasis => ({
      reason: 'latest_feedback',
      status: record.status,
      target_layer: record.target_layer ?? (record.status === 'next_time_ask' ? 'delegation' : null),
      at: record.recorded_at
    });
    if (newest.interruption.resolution === 'human_required') {
      state = 'returned';
      basis = { reason: 'latest_judgment_returned', at: newest.recorded_at };
    } else if (latestFeedback && returnsDelegation(latestFeedback.record)) {
      state = 'returned';
      basis = feedbackBasis(latestFeedback.record);
    } else if (newest.interruption.resolution === 'continued_without_human' && latestFeedback?.record.status === 'accepted') {
      state = 'delegated';
      basis = feedbackBasis(latestFeedback.record);
    } else {
      state = 'verifying';
      basis = latestFeedback ? feedbackBasis(latestFeedback.record) : { reason: 'no_feedback' };
    }

    rows.push({
      key: identity.key,
      source: identity.source,
      // The newest judgment names a kind row, so a relabelled kind shows its current label.
      label: identity.source === 'judgment_kind' ? newest.decision.judgment_kind?.label ?? identity.label : identity.label,
      state,
      state_basis: basis,
      counts: {
        continued,
        returned,
        rated,
        by_feedback: byFeedback,
        corrected_or_reverted: byFeedback.corrected + byFeedback.reverted,
        inherited
      },
      latest_recorded_at: newest.recorded_at,
      items: rowItems.map((item) => itemRef(item, identity.key))
    });
  }

  const sourceRank: Record<JudgmentDelegationRowSource, number> = { judgment_kind: 0, reason_code: 1, unrecorded: 2 };
  rows.sort((left, right) => sourceRank[left.source] - sourceRank[right.source]
    || compareRecordedAtDesc(left.latest_recorded_at, right.latest_recorded_at)
    || left.key.localeCompare(right.key));

  return {
    judged: sorted.length,
    kind_recorded: sorted.filter((item) => item.proof.decision.judgment_kind).length,
    rated: rows.reduce((total, row) => total + row.counts.rated, 0),
    rows,
    corrected_after_continue: newestFirst(correctedAfterContinue),
    continued_after_ask: newestFirst(continuedAfterAsk)
  };
}

export interface JudgmentValueProofFeedbackSummary {
  /** Decisions with at least one feedback record; each counts once, by its latest feedback. */
  readonly rated: number;
  readonly by_status: Readonly<Record<JudgmentValueProofFeedbackStatus, number>>;
  /** Latest `corrected` and `next_time_ask` feedback by the layer they ask to change. */
  readonly by_layer: Readonly<Record<JudgmentValueProofFeedbackLayer | 'unrecorded', number>>;
}

/** Counts the latest feedback per decision, for deciding where revisions should live. */
export function summarizeJudgmentValueProofFeedback(
  records: readonly JudgmentValueProofFeedbackRecord[]
): JudgmentValueProofFeedbackSummary {
  const latest = new Map<string, JudgmentValueProofFeedbackRecord>();
  for (const record of records) latest.set(`${record.intent_id}\u0000${record.decision_attempt_id}`, record);

  const byStatus: Record<JudgmentValueProofFeedbackStatus, number> = { accepted: 0, corrected: 0, next_time_ask: 0, reverted: 0 };
  const byLayer: Record<JudgmentValueProofFeedbackLayer | 'unrecorded', number> = {
    delegation: 0, method: 0, objective: 0, world_model: 0, philosophy: 0, other: 0, unrecorded: 0
  };
  for (const record of latest.values()) {
    byStatus[record.status] += 1;
    if (record.status === 'corrected' || record.status === 'next_time_ask') {
      byLayer[record.target_layer ?? (record.status === 'next_time_ask' ? 'delegation' : 'unrecorded')] += 1;
    }
  }
  return { rated: latest.size, by_status: byStatus, by_layer: byLayer };
}
