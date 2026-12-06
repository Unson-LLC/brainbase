/**
 * RFC-001 v2.0 PR-B: Lightweight 2-Layer Ephemeral Session Mini World Model v2.
 *
 * - Schema & rendering (`renderSessionMiniWorldModelPinV2`, <= 850 Unicode code points,
 *   `invariant_constraints` protected last, valid JSON arrays, intact footer,
 *   credential & audit-prefix filtering).
 * - Atomic session-scoped journal persistence (`journalRoot/<sessionRef>/session-world-model.json`)
 *   protected by a dedicated lock (`journalRoot/<sessionRef>/.session-world-model.lock`),
 *   strict monotonic `turn_sequence` guard, `0o600` tmp + `fsyncSync` + `renameSync`,
 *   and fail-open reading.
 * - PR #1044 upstream evidence draft adapter (`toLearningCandidateEvidenceDraftFromSessionWMV2`),
 *   producing a human-authorization-gated evidence draft only (never writes to Graph or auto-adopts).
 */

import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants as fsConstants,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { containsJudgmentFrameCredential } from './judgment-frame.js';
import { AUDIT_LINE_STRIP_PREFIX } from './judgment-reasoning-gate-prompt.js';

export const SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2 =
  'brainbase-session-mini-world-model.v2' as const;

/**
 * Marker stamped only by `writeGroundedSessionMiniWorldModelV21`. The raw
 * `writeSessionMiniWorldModelV2` strips it, so a persisted state carries it only when it
 * passed the v2.1 grounding sanitizer. States without it (including pre-v2.1 files) are
 * never used as previous verified grounding.
 */
export const SESSION_WM_GROUNDING_SANITIZER_VERSION_V21 = 'v2.1' as const;

export const SESSION_WORLD_MODEL_FILENAME = 'session-world-model.json' as const;
export const SESSION_WORLD_MODEL_LOCK_FILENAME = '.session-world-model.lock' as const;
export const DEFAULT_SESSION_WORLD_MODEL_UPDATE_TIMEOUT_MS = 1500;

export const WM_V2_LIMITS = {
  MAX_INVARIANT_ITEMS: 3,
  MAX_INVARIANT_CHARS: 50,
  MAX_SUPERSEDED_ITEMS: 2,
  MAX_SUPERSEDED_CHARS: 60,
  MAX_PIN_ITEMS: 4,
  MAX_ITEM_CHARS: 60,
  MAX_THESIS_CHARS: 100,
  MAX_PIN_TOTAL_CHARS: 850,
} as const;

/**
 * PR-B v2 Lightweight 2-Layer Ephemeral Session Mini World Model (Exp-04 & Exp-06).
 * Separates `invariant_constraints` (ConstraintRot shield) and compact `superseded_edges`
 * from general `confirmed_edges`, while keeping rendered pin <= 850 chars.
 */
export interface SessionMiniWorldModelV2 {
  readonly schema_version: typeof SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2;
  readonly session_ref: string;
  /** Monotonic per-session sequence to reject out-of-order async Stop overwrites. */
  readonly turn_sequence: number;
  readonly updated_after_turn_id: string;
  readonly updated_at: string;
  readonly steelman_thesis: string;
  /** Non-negotiable constraints / hard boundaries (max 3, <= 50 chars each; trimmed LAST). */
  readonly invariant_constraints: readonly string[];
  /** Compact revision chain `"old->new(eval-id)"` (max 2, <= 60 chars each). */
  readonly superseded_edges: readonly string[];
  /** Verified facts or mutually agreed causal edges (max 4, <= 60 chars each). */
  readonly confirmed_edges: readonly string[];
  /** Unverified causal links or missing measurements (max 4, <= 60 chars each). */
  readonly open_edges: readonly string[];
  /** Value/normative questions explicitly separated from causal analysis (max 4). */
  readonly separated_normative_questions: readonly string[];
  /** False premises / over-assertions already rejected in prior turns (max 4). */
  readonly rejected_false_premises: readonly string[];
  /** Optional Graph refutation IDs (`ref-*`) surfaced during the session (links to PR #1044). */
  readonly referenced_refutation_ids?: readonly string[];
  /** Optional evaluation/evidence IDs (`eval-*`) surfaced during the session. */
  readonly referenced_eval_ids?: readonly string[];
  /** Present only when persisted through the v2.1 grounded writer. */
  readonly grounding_sanitizer_version?: typeof SESSION_WM_GROUNDING_SANITIZER_VERSION_V21;
}

export interface SessionWorldModelUpdateEventV2 {
  readonly session_ref: string;
  readonly turn_id: string;
  readonly turn_sequence: number;
  /** Sourced from `episode.adoption.request.request`. */
  readonly user_prompt: string;
  /** Sourced from `normalizedAnswerBody(answer, expectedAuditLines)`. */
  readonly final_answer: string;
  readonly previous_state: SessionMiniWorldModelV2 | null;
}

/**
 * MUST be invoked AFTER `withTurnLock` is released (and only when `paths.final`
 * is persisted with `owner_audit_complete`, skipping replay Stops where
 * `previous_state.updated_after_turn_id === turn_id`).
 * Wrap caller invocation in `try/catch` + `Promise.race` timeout with `clearTimeout`.
 * Short-lived CLI (`src/cli.ts judgment:hook`) must never run in-process LLM calls.
 */
export interface SessionWorldModelUpdaterV2 {
  enqueue(event: SessionWorldModelUpdateEventV2): Promise<void> | void;
}

/**
 * Upstream evidence draft produced from a v2 session mini world model.
 * Separate from `LearningCandidateInput` (`src/company-os-learning-adoption.ts`):
 * callers must supply `id`, `sourceEvaluationRef`, `target`, `proposedChange`, `applicability`,
 * and pass human authorization. Never writes to Graph or auto-adopts.
 */
export interface SessionWMLearningEvidenceDraftV2 {
  readonly proposedChangeNote: string;
  /** Guaranteed non-empty (`normalizeCandidateInput` requireOne=true). Merges invariant + confirmed + superseded. */
  readonly grounds: readonly string[];
  /** May be empty (`requireOne=false`); merges observed counterexamples + rejected premises. */
  readonly counterexamples: readonly string[];
  /** Guaranteed non-empty (`normalizeCandidateInput` requireOne=true). */
  readonly uncertainty: readonly string[];
  readonly addressedRefutationIds?: readonly string[];
  readonly addressedEvalIds?: readonly string[];
  readonly competingModels?: ReadonlyArray<{
    readonly ref?: string;
    readonly hypothesis: string;
    readonly comparison: string;
  }>;
}

export type SessionWMLearningEvidenceDraftResultV2 =
  | { readonly ok: true; readonly draft: SessionWMLearningEvidenceDraftV2 }
  | { readonly ok: false; readonly missing_required_fields: readonly ('grounds' | 'uncertainty')[] };

export type SessionWorldModelWriteResult =
  | { readonly written: true; readonly state: SessionMiniWorldModelV2 }
  | {
    readonly written: false;
    readonly reason: 'stale_turn_sequence' | 'session_ref_mismatch' | 'invalid_state';
  };

export interface SessionWorldModelPaths {
  readonly directory: string;
  readonly filePath: string;
  readonly lockPath: string;
}

const SAFE_SESSION_REF = /^[^/\\\u0000-\u001f\u007f]+$/u;
const MAX_SESSION_WORLD_MODEL_FILE_BYTES = 256 * 1024;
const DEFAULT_LOCK_MAX_ATTEMPTS = 100;
const DEFAULT_LOCK_RETRY_DELAY_MS = 10;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isSafeSessionRef(sessionRef: string): boolean {
  return (
    typeof sessionRef === 'string'
    && sessionRef.length > 0
    && sessionRef.length <= 512
    && sessionRef !== '.'
    && sessionRef !== '..'
    && SAFE_SESSION_REF.test(sessionRef)
  );
}

export function sessionWorldModelPaths(
  journalRootDir: string,
  sessionRef: string,
): SessionWorldModelPaths {
  if (!isSafeSessionRef(sessionRef)) {
    throw new Error('session_world_model_invalid_session_ref');
  }
  const directory = join(journalRootDir, sessionRef);
  return {
    directory,
    filePath: join(directory, SESSION_WORLD_MODEL_FILENAME),
    lockPath: join(directory, SESSION_WORLD_MODEL_LOCK_FILENAME),
  };
}

/**
 * Validates and normalizes an untrusted JSON payload into `SessionMiniWorldModelV2`.
 * Returns `null` if the payload does not match the v2 schema.
 */
export function parseSessionMiniWorldModelV2(value: unknown): SessionMiniWorldModelV2 | null {
  if (!isPlainRecord(value)) return null;
  if (value.schema_version !== SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2) return null;
  if (typeof value.session_ref !== 'string' || !isSafeSessionRef(value.session_ref)) return null;
  if (
    typeof value.turn_sequence !== 'number'
    || !Number.isSafeInteger(value.turn_sequence)
    || value.turn_sequence < 1
  ) {
    return null;
  }
  if (typeof value.updated_after_turn_id !== 'string' || value.updated_after_turn_id.trim().length === 0) {
    return null;
  }
  if (typeof value.updated_at !== 'string' || value.updated_at.trim().length === 0) return null;
  if (typeof value.steelman_thesis !== 'string') return null;

  if (
    !isStringArray(value.invariant_constraints)
    || !isStringArray(value.superseded_edges)
    || !isStringArray(value.confirmed_edges)
    || !isStringArray(value.open_edges)
    || !isStringArray(value.separated_normative_questions)
    || !isStringArray(value.rejected_false_premises)
  ) {
    return null;
  }

  if (value.referenced_refutation_ids !== undefined && !isStringArray(value.referenced_refutation_ids)) {
    return null;
  }
  if (value.referenced_eval_ids !== undefined && !isStringArray(value.referenced_eval_ids)) {
    return null;
  }
  if (
    value.grounding_sanitizer_version !== undefined
    && value.grounding_sanitizer_version !== SESSION_WM_GROUNDING_SANITIZER_VERSION_V21
  ) {
    return null;
  }

  return {
    schema_version: SESSION_MINI_WORLD_MODEL_SCHEMA_VERSION_V2,
    session_ref: value.session_ref,
    turn_sequence: value.turn_sequence,
    updated_after_turn_id: value.updated_after_turn_id,
    updated_at: value.updated_at,
    steelman_thesis: value.steelman_thesis,
    invariant_constraints: [...value.invariant_constraints],
    superseded_edges: [...value.superseded_edges],
    confirmed_edges: [...value.confirmed_edges],
    open_edges: [...value.open_edges],
    separated_normative_questions: [...value.separated_normative_questions],
    rejected_false_premises: [...value.rejected_false_premises],
    ...(value.referenced_refutation_ids !== undefined
      ? { referenced_refutation_ids: [...value.referenced_refutation_ids] }
      : {}),
    ...(value.referenced_eval_ids !== undefined
      ? { referenced_eval_ids: [...value.referenced_eval_ids] }
      : {}),
    ...(value.grounding_sanitizer_version !== undefined
      ? { grounding_sanitizer_version: SESSION_WM_GROUNDING_SANITIZER_VERSION_V21 }
      : {}),
  };
}

/**
 * Fail-open reader for `journalRoot/<sessionRef>/session-world-model.json`.
 * Never throws on ENOENT, corrupted JSON, schema mismatch, symlink, or IO error.
 */
export function readSessionMiniWorldModelV2(
  journalRootDir: string,
  sessionRef: string,
): SessionMiniWorldModelV2 | null {
  try {
    const { filePath } = sessionWorldModelPaths(journalRootDir, sessionRef);
    const stats = lstatSync(filePath);
    if (stats.isSymbolicLink() || !stats.isFile() || stats.size > MAX_SESSION_WORLD_MODEL_FILE_BYTES) {
      return null;
    }
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as unknown;
    const state = parseSessionMiniWorldModelV2(parsed);
    if (!state || state.session_ref !== sessionRef) return null;
    return state;
  } catch {
    return null;
  }
}

/**
 * Dedicated session-world-model file lock (independent of per-turn `.lock`).
 */
export async function withSessionWorldModelLock<T>(
  lockPath: string,
  operation: () => Promise<T> | T,
  options: {
    readonly maxAttempts?: number;
    readonly retryDelayMs?: number;
  } = {},
): Promise<T> {
  const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_LOCK_MAX_ATTEMPTS);
  const retryDelayMs = Math.max(1, options.retryDelayMs ?? DEFAULT_LOCK_RETRY_DELAY_MS);
  mkdirSync(dirname(lockPath), { recursive: true, mode: 0o700 });
  let descriptor: number | null = null;
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    try {
      descriptor = openSync(lockPath, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
      writeFileSync(descriptor, `${process.pid}\n`);
      break;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
      if (attempt + 1 < maxAttempts) {
        await new Promise((resolveWait) => setTimeout(resolveWait, retryDelayMs));
      }
    }
  }
  if (descriptor === null) throw new Error('session_world_model_lock_timeout');
  let operationError: unknown;
  try {
    return await operation();
  } catch (error) {
    operationError = error;
    throw error;
  } finally {
    let releaseError: unknown;
    try {
      closeSync(descriptor);
    } catch (error) {
      releaseError = error;
    }
    try {
      unlinkSync(lockPath);
    } catch (error) {
      releaseError ??= error;
    }
    if (releaseError && operationError === undefined) {
      throw new Error('session_world_model_lock_release_failed', { cause: releaseError });
    }
  }
}

/**
 * Atomically persists a v2 session mini world model under the dedicated lock
 * `journalRoot/<sessionRef>/.session-world-model.lock`.
 *
 * Enforces strict monotonic `turn_sequence`: rejects/skips any write where
 * `existing.turn_sequence >= incoming.turn_sequence` to prevent out-of-order
 * async Stop overwrites. Writes via temp file (`0o600`) + `fsyncSync` + `renameSync`.
 */
export async function writeSessionMiniWorldModelV2(
  journalRootDir: string,
  sessionRef: string,
  incoming: SessionMiniWorldModelV2,
  options: {
    readonly lockMaxAttempts?: number;
    readonly lockRetryDelayMs?: number;
  } = {},
): Promise<SessionWorldModelWriteResult> {
  const parsed = parseSessionMiniWorldModelV2(incoming);
  if (!parsed) {
    return { written: false, reason: 'invalid_state' };
  }
  // Only the grounded writer may stamp the v2.1 marker.
  const { grounding_sanitizer_version: _ungroundedMarker, ...validated } = parsed;
  if (!isSafeSessionRef(sessionRef) || validated.session_ref !== sessionRef) {
    return { written: false, reason: 'session_ref_mismatch' };
  }
  return commitSessionMiniWorldModelUnderLock(
    journalRootDir,
    sessionRef,
    validated.turn_sequence,
    () => ({ commit: validated }),
    options,
  );
}

type SessionWorldModelCommitPlan<R> =
  | { readonly commit: SessionMiniWorldModelV2 }
  | { readonly skip: R };

/**
 * Single critical section for every session WM write, under the dedicated
 * `.session-world-model.lock`: read the persisted state -> reject non-monotonic
 * `turn_sequence` -> let `plan` derive the state from that persisted state -> atomic write.
 * Because `plan` runs inside the lock, no other writer can commit between the read that
 * `plan` grounds on and the write of its result.
 */
async function commitSessionMiniWorldModelUnderLock<R>(
  journalRootDir: string,
  sessionRef: string,
  turnSequence: number,
  plan: (existing: SessionMiniWorldModelV2 | null) => SessionWorldModelCommitPlan<R>,
  options: {
    readonly lockMaxAttempts?: number;
    readonly lockRetryDelayMs?: number;
  },
): Promise<SessionWorldModelWriteResult | R> {
  const { directory, filePath, lockPath } = sessionWorldModelPaths(journalRootDir, sessionRef);
  return withSessionWorldModelLock(
    lockPath,
    () => {
      const existing = readSessionMiniWorldModelV2(journalRootDir, sessionRef);
      if (existing !== null && existing.turn_sequence >= turnSequence) {
        return { written: false, reason: 'stale_turn_sequence' as const };
      }
      const planned = plan(existing);
      if ('skip' in planned) return planned.skip;
      const validated = planned.commit;
      if (
        validated.session_ref !== sessionRef
        || validated.turn_sequence !== turnSequence
        || parseSessionMiniWorldModelV2(validated) === null
      ) {
        return { written: false, reason: 'invalid_state' as const };
      }

      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const tempPath = join(
        directory,
        `.${SESSION_WORLD_MODEL_FILENAME}.${process.pid}.${randomUUID()}.tmp`,
      );
      let descriptor: number | null = null;
      let renamed = false;
      try {
        descriptor = openSync(
          tempPath,
          fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY,
          0o600,
        );
        writeFileSync(descriptor, `${JSON.stringify(validated)}\n`);
        fsyncSync(descriptor);
        closeSync(descriptor);
        descriptor = null;
        renameSync(tempPath, filePath);
        renamed = true;
      } finally {
        if (descriptor !== null) {
          try {
            closeSync(descriptor);
          } catch {
            // Preserve the primary write error.
          }
        }
        if (!renamed) {
          try {
            unlinkSync(tempPath);
          } catch {
            // Best-effort temp cleanup.
          }
        }
      }
      return { written: true, state: validated };
    },
    {
      maxAttempts: options.lockMaxAttempts,
      retryDelayMs: options.lockRetryDelayMs,
    },
  );
}

function clipText(value: string, maxChars: number): string {
  const cleaned = value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').trim();
  const chars = [...cleaned];
  return chars.length <= maxChars ? cleaned : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

function sanitizeSafeItems(
  items: readonly string[] | undefined,
  containsCredential: (text: string) => boolean,
  maxItems: number,
  maxChars: number,
): string[] {
  if (!items) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of items) {
    if (typeof raw !== 'string') continue;
    if (containsCredential(raw)) continue;
    const clipped = clipText(raw, maxChars);
    if (!clipped || containsCredential(clipped) || AUDIT_LINE_STRIP_PREFIX.test(clipped)) continue;
    if (seen.has(clipped)) continue;
    seen.add(clipped);
    out.push(clipped);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Render an ephemeral 2-layer session mini world model for `UserPromptSubmit` `additionalContext`.
 * Reserves header & footer budget first, then trims elements in reverse priority order:
 *   normative -> open -> rejected -> superseded -> confirmed -> thesis -> invariant (protected LAST).
 * Guarantees valid JSON arrays, intact footer, credential filtering, and total length <= 850 code points.
 * Returns `null` when all fields are empty after sanitization.
 */
export function renderSessionMiniWorldModelPinV2(
  state: SessionMiniWorldModelV2,
  containsCredential: (text: string) => boolean = containsJudgmentFrameCredential,
): string | null {
  const rawThesis = typeof state.steelman_thesis === 'string' ? state.steelman_thesis : '';
  const thesisRaw = containsCredential(rawThesis)
    ? ''
    : clipText(rawThesis, WM_V2_LIMITS.MAX_THESIS_CHARS);
  const thesis = thesisRaw && !containsCredential(thesisRaw) && !AUDIT_LINE_STRIP_PREFIX.test(thesisRaw)
    ? thesisRaw
    : '';
  const invariant = sanitizeSafeItems(
    state.invariant_constraints,
    containsCredential,
    WM_V2_LIMITS.MAX_INVARIANT_ITEMS,
    WM_V2_LIMITS.MAX_INVARIANT_CHARS,
  );
  const superseded = sanitizeSafeItems(
    state.superseded_edges,
    containsCredential,
    WM_V2_LIMITS.MAX_SUPERSEDED_ITEMS,
    WM_V2_LIMITS.MAX_SUPERSEDED_CHARS,
  );
  const confirmed = sanitizeSafeItems(
    state.confirmed_edges,
    containsCredential,
    WM_V2_LIMITS.MAX_PIN_ITEMS,
    WM_V2_LIMITS.MAX_ITEM_CHARS,
  );
  const open = sanitizeSafeItems(
    state.open_edges,
    containsCredential,
    WM_V2_LIMITS.MAX_PIN_ITEMS,
    WM_V2_LIMITS.MAX_ITEM_CHARS,
  );
  const normative = sanitizeSafeItems(
    state.separated_normative_questions,
    containsCredential,
    WM_V2_LIMITS.MAX_PIN_ITEMS,
    WM_V2_LIMITS.MAX_ITEM_CHARS,
  );
  const rejected = sanitizeSafeItems(
    state.rejected_false_premises,
    containsCredential,
    WM_V2_LIMITS.MAX_PIN_ITEMS,
    WM_V2_LIMITS.MAX_ITEM_CHARS,
  );

  if (
    !thesis
    && invariant.length === 0
    && superseded.length === 0
    && confirmed.length === 0
    && open.length === 0
    && normative.length === 0
    && rejected.length === 0
  ) {
    return null;
  }

  const header = '[Session Mini World Model v2（不変制約保護・作業前提ピン留め・巻き戻し禁止）]';
  const footer =
    '※ invariant_constraints は厳守し、confirmed_edges / superseded_edges / rejected_false_premises を巻き戻さず、反証ID(ref-等)・評価ID(eval-等)と具体数値を明示引用して open_edges との差分だけ前へ進めること。';

  let t = thesis;
  const buckets = {
    invariant: [...invariant],
    confirmed: [...confirmed],
    superseded: [...superseded],
    rejected: [...rejected],
    open: [...open],
    normative: [...normative],
  };

  const build = (): string => [
    header,
    ...(t ? [`- Steelman 幹: ${t}`] : []),
    `- invariant_constraints: ${JSON.stringify(buckets.invariant)}`,
    `- confirmed_edges: ${JSON.stringify(buckets.confirmed)}`,
    ...(buckets.superseded.length > 0 ? [`- superseded_edges: ${JSON.stringify(buckets.superseded)}`] : []),
    `- open_edges: ${JSON.stringify(buckets.open)}`,
    ...(buckets.normative.length > 0 ? [`- separated_normative: ${JSON.stringify(buckets.normative)}`] : []),
    `- rejected_false_premises: ${JSON.stringify(buckets.rejected)}`,
    footer,
  ].join('\n');

  const preThesisTrimOrder: Array<keyof typeof buckets> = [
    'normative',
    'open',
    'rejected',
    'superseded',
    'confirmed',
  ];

  while ([...build()].length > WM_V2_LIMITS.MAX_PIN_TOTAL_CHARS) {
    let trimmed = false;
    for (const key of preThesisTrimOrder) {
      if (buckets[key].length > 0) {
        buckets[key].pop();
        trimmed = true;
        break;
      }
    }
    if (!trimmed) {
      const thesisCodePoints = [...t];
      if (thesisCodePoints.length > 0) {
        t = thesisCodePoints.length > 20 ? clipText(t, Math.floor(thesisCodePoints.length / 2)) : '';
      } else if (buckets.invariant.length > 0) {
        // Last resort only if invariant items themselves exceed the entire 850-char budget.
        buckets.invariant.pop();
      } else {
        break;
      }
    }
  }
  return build();
}

function sanitizeIds(
  ids: readonly string[] | undefined,
  containsCredential: (text: string) => boolean,
): string[] {
  if (!ids) return [];
  return [
    ...new Set(
      ids
        .filter((id): id is string => typeof id === 'string')
        .map((id) => id.trim())
        .filter((id) => id.length > 0 && !containsCredential(id)),
    ),
  ];
}

export function toLearningCandidateEvidenceDraftFromSessionWMV2(
  state: SessionMiniWorldModelV2,
  options: {
    readonly proposedChangeNote: string;
    readonly observedCounterexamples?: readonly string[];
    readonly competingModels?: SessionWMLearningEvidenceDraftV2['competingModels'];
    /** Defaults to `containsJudgmentFrameCredential` from `src/judgment-frame.ts`. */
    readonly containsCredential?: (text: string) => boolean;
  },
): SessionWMLearningEvidenceDraftResultV2 {
  const containsCredential = options.containsCredential ?? containsJudgmentFrameCredential;
  const grounds = sanitizeSafeItems(
    [
      ...state.invariant_constraints,
      ...state.confirmed_edges,
      ...state.superseded_edges,
    ],
    containsCredential,
    24,
    400,
  );
  const uncertainty = sanitizeSafeItems(state.open_edges, containsCredential, 16, 400);

  const missing: Array<'grounds' | 'uncertainty'> = [];
  if (grounds.length === 0) missing.push('grounds');
  if (uncertainty.length === 0) missing.push('uncertainty');
  if (missing.length > 0) {
    return { ok: false, missing_required_fields: missing };
  }

  const counterexamples = sanitizeSafeItems(
    [...(options.observedCounterexamples ?? []), ...state.rejected_false_premises],
    containsCredential,
    16,
    400,
  );

  const addressedRefutationIds = sanitizeIds(state.referenced_refutation_ids, containsCredential);
  const addressedEvalIds = sanitizeIds(state.referenced_eval_ids, containsCredential);

  const competingModels = (options.competingModels ?? []).filter(
    (m) =>
      !containsCredential(m.hypothesis)
      && !containsCredential(m.comparison)
      && (!m.ref || !containsCredential(m.ref)),
  );

  return {
    ok: true,
    draft: {
      proposedChangeNote: containsCredential(options.proposedChangeNote)
        ? ''
        : options.proposedChangeNote.trim(),
      grounds,
      counterexamples,
      uncertainty,
      ...(addressedRefutationIds.length > 0 ? { addressedRefutationIds } : {}),
      ...(addressedEvalIds.length > 0 ? { addressedEvalIds } : {}),
      ...(competingModels.length > 0 ? { competingModels } : {}),
    },
  };
}

/*
 * RFC-001 PR-B v2.1: Zero-LLM-Call deterministic Mini-WM grounding sanitizer.
 *
 * `sanitizeSessionMiniWorldModelV21` is a pure function. It never calls an LLM, never
 * logs, and never copies a quarantined token into its output, findings, or telemetry
 * (Blind Redaction). Grounding comes only from the current event's `user_prompt` /
 * `final_answer` and from the previous verified state's `invariant_constraints` /
 * `confirmed_edges` / `superseded_edges`. Candidate buckets, `open_edges`, and the
 * quarantine notes themselves are never used as grounding.
 *
 * `writeGroundedSessionMiniWorldModelV21` is the persistence entry for updater candidates.
 * It shares the session WM lock with `writeSessionMiniWorldModelV2`, and inside that lock it
 * reads the stored state, checks monotonicity, sanitizes against the stored verified state,
 * and writes atomically. If grounding cannot be completed, it skips the write and never
 * persists the unsanitized candidate.
 */

export type SessionWorldModelSanitizationRuleV21 =
  | 'P1_ungrounded_number'
  | 'P1_ungrounded_id'
  | 'P2_boundary_drift'
  | 'P3_epistemic_escalation'
  | 'P3_ungrounded_attribution'
  | 'P4_polarity_flip'
  | 'P4_restore_previous_invariant';

export type SessionWorldModelSanitizationBucketV21 =
  | 'invariant_constraints'
  | 'confirmed_edges'
  | 'superseded_edges'
  | 'open_edges'
  | 'rejected_false_premises';

export type SessionWorldModelSanitizationActionV21 =
  | 'quarantined'
  | 'rewritten_or_quarantined'
  | 'demoted_to_open_edges'
  | 'stripped_attribution'
  | 'quarantined_and_fallback'
  | 'restored';

export interface SessionWorldModelSanitizationFinding {
  readonly rule: SessionWorldModelSanitizationRuleV21;
  readonly bucket: SessionWorldModelSanitizationBucketV21;
  readonly action: SessionWorldModelSanitizationActionV21;
  /** Fixed per-rule text. Never contains candidate, source, or quarantined tokens. */
  readonly reason: string;
}

export interface SanitizeSessionMiniWMV21Result {
  readonly state: SessionMiniWorldModelV2;
  readonly findings: readonly SessionWorldModelSanitizationFinding[];
  readonly poisoned_item_count: number;
}

/** Non-body telemetry. Carries only rule / bucket / action and poisoned_item_count. */
export interface SessionWorldModelSanitizationTelemetryV21 {
  readonly poisoned_item_count: number;
  readonly findings: ReadonlyArray<{
    readonly rule: SessionWorldModelSanitizationRuleV21;
    readonly bucket: SessionWorldModelSanitizationBucketV21;
    readonly action: SessionWorldModelSanitizationActionV21;
  }>;
}

export type SessionWorldModelGroundedWriteResultV21 =
  | SessionWorldModelWriteResult
  | { readonly written: false; readonly reason: 'grounding_event_mismatch' | 'grounding_failed' };

const WM_V21_SANITIZATION_REASONS: Readonly<Record<SessionWorldModelSanitizationRuleV21, string>> = {
  P1_ungrounded_number: '原典にない数値を含む項目を除外した',
  P1_ungrounded_id: '原典にない構造IDを含む項目を除外した',
  P2_boundary_drift: '原典と一致しない境界表現を検出した',
  P3_epistemic_escalation: '原典が未検証の事項を断定へ格上げした項目を除外した',
  P3_ungrounded_attribution: '原典にない原因帰属語を剥離した',
  P4_polarity_flip: '原典の禁止制約を許可へ反転した項目を除外した',
  P4_restore_previous_invariant: '前回の検証済み不変制約を復元した',
};

/** Fixed quarantine notes. Blind Redaction: they never quote the quarantined text. */
const WM_V21_QUARANTINE_NOTES = {
  P1_ungrounded_id: '[汚染検疫P1] 原典に存在しないIDを含む抽出項目を破棄（未確認IDの引用禁止）',
  P1_ungrounded_number: '[汚染検疫P1] 原典に存在しない数値を含む抽出項目を破棄（未確認数値の流用禁止）',
  P2_boundary_drift: '[汚染検疫P2] 原典と一致しない境界表現を検疫（境界値は原典の表記を優先せよ）',
  P3_epistemic_escalation: '[汚染検疫P3] 断定格上げを検知し未確認へ降格: 原典の未検証ステータスを維持せよ',
  P4_polarity_flip: '[汚染検疫P4] 抽出文が原典の禁止制約と反転したため除外（必ず原典の禁止・不変制約を優先せよ）',
} as const;

const WM_V21_MAX_QUARANTINE_NOTES = 2;
const WM_V21_BOUNDARY_PLACEHOLDER = '(境界要原典確認)';
const WM_V21_ATTRIBUTION_PLACEHOLDER = '（原因未特定）';

const WM_V21_FULLWIDTH_MAP: Readonly<Record<string, string>> = {
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4',
  '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
  '％': '%', '．': '.', '／': '/', '＃': '#', '：': ':',
  '（': '(', '）': ')', '＜': '<', '＞': '>', '＝': '=', '＋': '+', '－': '-',
};

// Units are listed longest-first so that "件/h" wins over "件", "日間" over "日", and "万円" over "円".
const WM_V21_UNITS = ['件/h', '日間', '週間', 'ヶ月', '時間', '年間', '万円', '文字', '項目', 'pt', 'GB', 'MB', 'KB',
  'ms', 'mm', '%', '倍', '件', '社', '名', '体', '秒', '分', '日', '週', '本', '回', '度', '℃', '年', '人', '個', '円',
  's', 'h'] as const;
/** Only spelling variants of the same unit are equivalent. No unit conversion (`度` != `℃`, `円` != `万円`). */
const WM_V21_UNIT_ALIASES: Readonly<Record<string, string>> = { 時間: 'h', 秒: 's', 日間: '日', 週間: '週', 年間: '年' };
/** ASCII units must not run into further letters (`mmHg` is not `mm`). */
const WM_V21_UNIT_ALTERNATION = WM_V21_UNITS
  .map((unit) => `${unit.replace(/\//gu, '\\/')}${/[A-Za-z]$/u.test(unit) ? '(?![A-Za-z])' : ''}`)
  .join('|');
/**
 * P1/P2 shared number run. A maximal run of digits, dots, and commas (ASCII or full-width `，`) that
 * contains a digit and may start with separators (`.5`, `..5`). It never starts right after an
 * identifier character, and a dot or comma that follows an identifier character does not start a
 * new run (`v2.1.1`, `x.5`). Masked structural IDs are not identifier characters (see
 * `scanGroundingText`), so a run right after a masked ID is still read.
 */
const WM_V21_NUMBER_PATTERN = /(?<![A-Za-z0-9_])(?<![A-Za-z0-9_][.,]+)([.,，]*\d[\d.,，]*)/gu;
/**
 * Same-length filler for structural IDs and version notation. It is outside every class the number
 * scanner and the comparison grammar look at, and masked positions are tracked by span (never by
 * this character), so an input that already contains it reads like any other non-identifier text.
 */
const WM_V21_MASK_FILLER = '\uE000';
const WM_V21_WELL_FORMED_NUMBER = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/u;
/** A leading-dot decimal is its own notation: `.5` matches `.5` only, never `0.5`. */
const WM_V21_LEADING_DOT_NUMBER = /^\.\d+$/u;
/** Version notation (`v2.1.1`) is not a number and is masked before numbers are read. */
const WM_V21_VERSION_PATTERN = /(?<![A-Za-z0-9_])[vV]\d+(?:\.\d+)*/gu;
const WM_V21_MINUS_SIGNS = new Set(['-', '−']);
/**
 * P1 Maximal Structural ID Token Contract.
 *
 * Families: `PR\s*#\d+`, `Item\s*#\d+`, `(?:METRIC|ACL|EVAL|ARCHIVE)(?:-[A-Za-z0-9]+)+`,
 * `WM-?\d{3,}`, `wm_\d{3,}`, `(?:jmo|ref|eval)_[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*`.
 * Each family absorbs a trailing `(?:-[A-Za-z0-9_]+)*`, so an ID is extracted as one maximal token
 * (`ACL-01-draft`, `WM-001-extra`, `PR #12-foo` are single tokens) and masked at the same length.
 * Left boundary `(?<![A-Za-z0-9_#-])`, right boundary `(?![A-Za-z0-9_#]|-[A-Za-z0-9_#])`.
 * IDs match only as whole tokens in both directions: `ACL-01` and `ACL-01-draft` never ground
 * each other. A non-ASCII continuation ends the token (`ACL-01-未確認` -> `ACL-01`, `PR #12の件` -> `PR #12`).
 */
const WM_V21_ID_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z0-9_#-])(?:PR\s*#\d+|Item\s*#\d+|(?:METRIC|ACL|EVAL|ARCHIVE)(?:-[A-Za-z0-9]+)+|WM-?\d{3,}|wm_\d{3,}|(?:jmo|ref|eval)_[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*)(?:-[A-Za-z0-9_]+)*(?![A-Za-z0-9_#]|-[A-Za-z0-9_#])`,
  'gu',
);
/** Prefix comparison right before a number token (and its sign): `<symbol comparator>`. */
const WM_V21_PREFIX_COMPARATOR = /(<=|>=|≦|≧|≤|≥|<|>) *$/u;
/** Characters that can never be inside a unit slot: whitespace, punctuation, brackets, quotes, particles. */
const WM_V21_SLOT_STOP_CLASS = String.raw`\s。、，,.．!！?？;；:：・()（）「」『』【】\[\]<>〈〉《》"'“”‘’はをがにでとのもへや`;
/** Hard delimiters (and the end of text) that close a comparison. */
const WM_V21_HARD_DELIMITER = /^(?:$|[\r\n。、，,.．!！?？;；:：・()（）「」『』【】\[\]<>〈〉《》"'“”‘’])/u;
/** One stop character of a unit slot (whitespace, punctuation, brackets, quotes, particles). */
const WM_V21_SLOT_STOP_CHAR = new RegExp(String.raw`[${WM_V21_SLOT_STOP_CLASS}]`, 'u');
/** Suffix comparator words, in match order (`超え` before `超`). */
const WM_V21_SUFFIX_COMPARATORS = ['割れ', '未満', '以下', '超え', '超', '以上'] as const;

interface SuffixComparison {
  /** Unit slot between the number and the comparator; empty when unitless. */
  readonly slot: string;
  readonly slotStart: number;
  readonly comparator: string;
  /** End of the comparator word. */
  readonly end: number;
}

/**
 * Linear-time suffix comparison detection over the masked text. For a number ending at `from`, it
 * finds `␣* (slot ␣*)? comparator` where the slot is one word without stop characters and the
 * comparator is the first one reachable (same choice as a lazy one-word slot). There is no length
 * limit on the slot: detection only finds a comparison-like structure, and the caller interprets
 * the slot (unitless, one known unit, or an unknown unit that cannot be checked). Separate words are
 * never one slot. `nextStop` and `nextComparator` are precomputed once per text.
 */
function detectSuffixComparison(
  text: string,
  from: number,
  nextStop: readonly number[],
  nextComparator: readonly number[],
): SuffixComparison | null {
  const skipSpaces = (index: number): number => {
    let cursor = index;
    while (text[cursor] === ' ') cursor += 1;
    return cursor;
  };
  const comparatorAt = (index: number): string | undefined =>
    WM_V21_SUFFIX_COMPARATORS.find((word) => text.startsWith(word, index));
  const start = skipSpaces(from);
  const runEnd = nextStop[start];
  if (runEnd > start) {
    const inside = nextComparator[start + 1];
    if (inside < runEnd) {
      const comparator = comparatorAt(inside)!;
      return { slot: text.slice(start, inside), slotStart: start, comparator, end: inside + comparator.length };
    }
    const after = skipSpaces(runEnd);
    const comparator = comparatorAt(after);
    if (comparator) return { slot: text.slice(start, runEnd), slotStart: start, comparator, end: after + comparator.length };
  }
  const comparator = comparatorAt(start);
  return comparator ? { slot: '', slotStart: start, comparator, end: start + comparator.length } : null;
}
/** A slot is a known unit only when the whole slot is one known unit (longest full match). */
const WM_V21_KNOWN_UNIT_EXACT = new RegExp(String.raw`^(?:${WM_V21_UNITS.map((unit) => unit.replace(/\//gu, '\\/')).join('|')})$`, 'u');
/**
 * Closed grammar of conditional-clause openers that may follow a unitless prefix comparison
 * (`指標は < 5 なら再計算する`). The clause after the opener is not part of the comparison key.
 */
const WM_V21_CONDITIONAL_CLAUSE_OPENER = /^(?:ならば|なら|であれば|の場合|のとき|の時)/u;
/**
 * Closed set of clause connectors. They delimit P4 clauses, and they end a comparison after a known
 * unit (`処理時間は < 5 msかつ試行回数は3回以下`); the clause after the connector is not in the key.
 */
const WM_V21_CLAUSE_CONNECTORS = ['ただし', '但し', 'しかし', 'だが', 'けれど', 'けど', 'ものの', '一方で', 'かつ'] as const;
const WM_V21_CLAUSE_CONNECTOR = new RegExp(`^(?:${WM_V21_CLAUSE_CONNECTORS.join('|')})`, 'u');
/** Closed set of case particles that end the noun phrase of a unitless prefix comparison. */
const WM_V21_CASE_PARTICLE = /^[のはがをにでともへや]/u;
/** A known unit right after a prefix-compared number, longest first, ASCII units with a right boundary. */
const WM_V21_KNOWN_UNIT_PREFIX = new RegExp(String.raw`^(${WM_V21_UNIT_ALTERNATION})`, 'u');
/** Strict and inclusive comparators are never equivalent to each other. */
const WM_V21_COMPARATOR_CLASS: Readonly<Record<string, 'lt' | 'le' | 'gt' | 'ge'>> = {
  割れ: 'lt', 未満: 'lt', '<': 'lt',
  以下: 'le', '<=': 'le', '≦': 'le', '≤': 'le',
  超: 'gt', 超え: 'gt', '>': 'gt',
  以上: 'ge', '>=': 'ge', '≧': 'ge', '≥': 'ge',
};

const WM_V21_CERTAINTY_WORDS = [
  '確認済', '確認済み', '確定済', '確定済み', '真因確定', '判明済', '判明済み',
  '実証済', '実証済み', '証明済', '証明済み', '対処完了', '解決済', '解決済み',
  '確実', '堅い', '保証',
] as const;
const WM_V21_UNVERIFIED_CUES = [
  '未確認', '未確定', '未特定', '未検証', '未観測', '仮説', '可能性', 'inconclusive', '判定不能',
] as const;
const WM_V21_ATTRIBUTION_TERMS = [
  'サーバー側', 'サーバ側', 'クライアント側', 'ネットワーク側', 'DB側', 'フロント側',
] as const;
const WM_V21_PROHIBITION_MARKERS = [
  '禁止', '厳守', '緩めない', 'してはならない', '不可', 'NO-GO', '覆さない',
  '証拠ではない', '断定禁止', '容認しない', '巻き戻さない', '改訂が必要', '改訂必須',
] as const;
const WM_V21_PERMISSION_MARKERS = [
  '検討可', '開放可', '暫定開放', '条件付き開放', '条件付き容認', 'GO可',
  '問題ない', '改訂不要', '維持でよい', '生産性向上の証拠', '向上を確認',
] as const;
/**
 * Permission words that are transparent inside the direct-negation chain, e.g. `検討可` in
 * `暫定開放は検討可としない` (see `isDirectlyNegated`). They are not candidate permission predicates.
 */
const WM_V21_SOURCE_PERMISSION_MARKERS = [
  ...WM_V21_PERMISSION_MARKERS,
  '開放してよい', '開放可能', '許可', '許容', '可とする', '認める', '認められる',
] as const;
/**
 * Direct negations, longest first, each with the only endings that may follow it before the clause
 * ends. A negation followed by anything else (`否定しない`, `禁止ではない`, `認めないわけではない`,
 * `禁止解除`) is not a negation of the permission.
 */
const WM_V21_TERMINAL_NEGATIONS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['しないこと', ['']],
  ['ではない', ['', 'こと']],
  ['認めない', ['', 'こと']],
  ['できない', ['', 'こと']],
  ['しない', ['', 'こと']],
  ['でない', ['', 'こと']],
  ['禁止', ['', 'する', 'します', 'だ', 'です', 'とする', 'とします', 'である']],
  ['不可', ['', 'する', 'します', 'だ', 'です', 'とする', 'とします', 'である']],
  ['否定', ['', 'する', 'します', 'だ', 'です', 'とする', 'とします', 'である']],
  ['拒否', ['', 'する', 'します', 'だ', 'です', 'とする', 'とします', 'である']],
];
/** Endings allowed after a permission negated by a prefix (`非開放可です`). */
const WM_V21_PREFIX_NEGATION_ENDINGS = ['', 'だ', 'です', 'である', 'とする', 'とします'] as const;
/** A clause with a quote, hearsay, or condition cannot be read as an unconditional direct negation. */
const WM_V21_NEGATION_CONTEXT_BLOCKERS = [
  '「', '」', '『', '』', '"', "'", '“', '”', '‘', '’',
  'とのこと', 'そうだ', 'らしい', 'と言われ', 'と聞', 'によると', 'という',
  'なら', '場合', '限り', 'ときは', '時は', 'たら', 'れば',
] as const;
/**
 * Short particles and formal expressions allowed between a permission and its negation.
 * Anything else (another object, another verb such as "して記録は改ざん") breaks the direct link.
 */
const WM_V21_NEGATION_FILLERS = [
  'として', 'とする', 'とは', 'には', 'では', 'こと', 'する', 'は', 'が', 'も', 'を', 'に', 'で', 'と', 'の', 'へ', ' ',
] as const;
const WM_V21_NEGATION_FILLER_MAX_CHARS = 8;
/** Prefixes that negate the following permission word (`不許可`, `非開放可`). */
const WM_V21_NEGATING_PREFIXES = ['不', '非', '無'] as const;
/** P4 clause delimiters. A direct negation only applies inside its own clause. */
const WM_V21_CLAUSE_DELIMITER = new RegExp(`[。．!！?？;；、，・\\n]|${WM_V21_CLAUSE_CONNECTORS.join('|')}`, 'u');
/** Candidate permission predicates, longest first for longest-match span extraction. */
const WM_V21_CANDIDATE_PERMISSIONS_BY_LENGTH = [...WM_V21_PERMISSION_MARKERS].sort((a, b) => b.length - a.length);
/** Source permission expressions, longest first for span extraction and the negation chain. */
const WM_V21_SOURCE_PERMISSIONS_BY_LENGTH = [...WM_V21_SOURCE_PERMISSION_MARKERS].sort((a, b) => b.length - a.length);
/** P4-only horizontal whitespace. Line breaks are kept because they delimit clauses. */
const WM_V21_P4_HORIZONTAL_SPACE = /[ \t\f\v\u00a0\u3000]+/gu;


function mapFullwidth(text: string): string {
  return text.replace(/[０-９％．／＃：（）＜＞＝＋－]/gu, (ch) => WM_V21_FULLWIDTH_MAP[ch] ?? ch);
}

function normalizeGroundingText(text: string): string {
  if (!text) return '';
  return mapFullwidth(text).replace(/\s+/gu, ' ').trim();
}

/**
 * Length-preserving normalization: full-width characters map 1:1 to ASCII and every horizontal
 * whitespace code unit becomes one space, so match indices stay valid in the original text. Line
 * breaks are kept, so a comparison is never assembled across a line break.
 */
function alignGroundingText(text: string): string {
  return mapFullwidth(text).replace(/[^\S\r\n]/gu, ' ');
}

/** Aligned text with structural IDs and version notation masked, and the positions fixed by masking. */
interface MaskedGroundingText {
  readonly text: string;
  readonly masked: readonly boolean[];
  /**
   * The one separator (`.`, `,`, or full-width `，`) right after a masked span. It is fixed here, in
   * the span phase, so the number scanner skips exactly this position and reads the rest with the
   * ordinary literal grammar (`PR #12，.5` reads `.5`, `PR #12,,345` reads the malformed `,345`).
   */
  readonly delimiter: readonly boolean[];
}

/**
 * Fixes structural ID and version spans on the aligned text (the original text, length preserved)
 * before any number is read, and replaces them with same-length filler so their digits are never
 * numbers and match indices stay valid. The spans and the one separator right after each span are
 * returned as positions: callers decide by position, never by the filler character.
 */
function maskStructuralIds(aligned: string): MaskedGroundingText {
  const masked = new Array<boolean>(aligned.length).fill(false);
  const fill = (match: string, offset: number) => {
    for (let index = offset; index < offset + match.length; index += 1) masked[index] = true;
    return WM_V21_MASK_FILLER.repeat(match.length);
  };
  const text = aligned
    .replace(WM_V21_ID_PATTERN, (id: string, offset: number) => fill(id, offset))
    .replace(WM_V21_VERSION_PATTERN, (version: string, offset: number) => fill(version, offset));
  const delimiter = new Array<boolean>(aligned.length).fill(false);
  for (let index = 1; index < aligned.length; index += 1) {
    if (masked[index - 1] && !masked[index] && /[.,，]/u.test(aligned[index])) delimiter[index] = true;
  }
  return { text, masked, delimiter };
}

/** The one P1/P2 entry for source and candidate alike: align, then fix and mask structural spans. */
function scanGroundingText(text: string): MaskedGroundingText {
  return maskStructuralIds(alignGroundingText(text));
}

/**
 * Canonical numeric token, compared as a string (never through JS `Number`), or null when the run is
 * not well-formed (`..5`, `1..5`, `.5.2`, `1,00`).
 * Formatting-only equivalences: comma grouping (`1,000` = `1000`), trailing fractional zeros
 * (`80.0` = `80`), full-width digits and symbols, and an explicit plus sign. A minus sign is part of
 * the value. A leading-dot decimal keeps its own notation: `.5` and `0.5` are different tokens.
 */
function canonicalNumberToken(run: string, negative: boolean): string | null {
  if (WM_V21_LEADING_DOT_NUMBER.test(run)) return `${negative ? '-' : ''}${run}`;
  const match = WM_V21_WELL_FORMED_NUMBER.exec(run);
  if (!match) return null;
  const integer = match[1].replace(/,/gu, '');
  const fraction = (match[2] ?? '').replace(/0+$/u, '');
  const magnitude = fraction ? `${integer}.${fraction}` : integer;
  const isZero = /^0+$/u.test(integer) && fraction.length === 0;
  return negative && !isZero ? `-${magnitude}` : magnitude;
}

interface NumberToken {
  /** Start of the number run (after any sign) and end of the run in the aligned text. */
  readonly start: number;
  readonly end: number;
  /** Start of the sign when a +, -, or − sign precedes the run, else `start`. */
  readonly signStart: number;
  /** Canonical value, or null for a malformed run. */
  readonly canonical: string | null;
}

/** A well-formed number whose comma grouping may use full-width commas (`１，０００`, `1，000.5`). */
const WM_V21_GROUPED_WITH_FULLWIDTH_COMMA = /^\d{1,3}(?:[,，]\d{3})+(?:\.\d+)?$/u;

/**
 * Number tokens of aligned and masked text. P1, P2, and the source side share this entry.
 * Inside one run only:
 * - the one separator fixed by `maskStructuralIds` right after an ID or version is skipped, and the
 *   rest is an ordinary literal (`PR #12,345` and `PR #12，345` read `345`, `PR #12，.5` reads `.5`,
 *   `PR #12.5` reads `5`), so masking never drops or rewrites a candidate number;
 * - a leading full-width comma is never part of a literal (`PR #12，，345` reads `345`);
 * - full-width commas are digit grouping only when the whole run is a well-formed grouped number
 *   (`１，０００` = `1,000`); otherwise every full-width comma splits the run (`１，２`, `12345，678`).
 * Indices always refer to the original text.
 */
function numberTokens(source: MaskedGroundingText): NumberToken[] {
  const { text } = source;
  const tokens: NumberToken[] = [];
  const push = (start: number, piece: string) => {
    // Sentence punctuation after a number (`1 mm.`, `5,`) is not part of the run.
    const run = piece.replace(/[.,]+$/u, '');
    if (!/\d/u.test(run)) return;
    const negative = precededByMinus(source, start);
    const sign = text[start - 1];
    const signStart = sign === '+' || negative ? start - 1 : start;
    tokens.push({ start, end: start + run.length, signStart, canonical: canonicalNumberToken(run, negative) });
  };
  for (const m of text.matchAll(WM_V21_NUMBER_PATTERN)) {
    let start = m.index;
    let body = m[1].replace(/[.,，]+$/u, '');
    let lead = source.delimiter[start] ? 1 : 0;
    lead += /^，*/u.exec(body.slice(lead))![0].length;
    start += lead;
    body = body.slice(lead);
    if (!body.includes('，') || WM_V21_GROUPED_WITH_FULLWIDTH_COMMA.test(body)) {
      push(start, body.replace(/，/gu, ','));
      continue;
    }
    let offset = 0;
    for (const piece of body.split('，')) {
      push(start + offset, piece);
      offset += piece.length + 1;
    }
  }
  return tokens;
}

/**
 * A minus sign counts only when it is not a range or hyphen joining two tokens (`86.9-95.3`). A
 * masked structural ID or version before the sign is an identifier (`v2.1-5`).
 */
function precededByMinus(source: MaskedGroundingText, index: number): boolean {
  const sign = source.text[index - 1];
  if (sign === undefined || !WM_V21_MINUS_SIGNS.has(sign)) return false;
  const beforeSign = source.text[index - 2];
  return beforeSign === undefined || (!source.masked[index - 2] && !/[A-Za-z0-9_)）]/u.test(beforeSign));
}

function canonicalUnit(raw: string | undefined): string {
  if (!raw) return '';
  return WM_V21_UNIT_ALIASES[raw] ?? raw;
}

/** Canonical number tokens; a malformed run is `null` (never grounding, always ungrounded). */
function extractGroundingNumbers(text: string): Array<string | null> {
  return numberTokens(scanGroundingText(text)).map((token) => token.canonical);
}

function extractGroundingIds(text: string): string[] {
  return [...new Set([...alignGroundingText(text).matchAll(WM_V21_ID_PATTERN)].map((m) => m[0].replace(/\s+/gu, '')))];
}

interface BoundarySpan {
  /** Span of the whole boundary expression in the original text. */
  readonly start: number;
  readonly end: number;
  /** Span of the number (and unit) to keep when the comparator is quarantined. */
  readonly keepStart: number;
  readonly keepEnd: number;
  readonly key: string;
}

interface BoundaryAnalysis {
  readonly spans: BoundarySpan[];
  /** A comparison-like form could not be parsed: unknown unit, or a malformed number in a comparison. */
  readonly parseFailed: boolean;
}

type PrefixTail =
  | { readonly kind: 'unitless' }
  | { readonly kind: 'known'; readonly unit: string; readonly length: number }
  | { readonly kind: 'unresolved' };

/** True when a prefix comparison (and its unit, if any) is closed at the start of `rest`. */
function closesComparison(rest: string): boolean {
  return WM_V21_HARD_DELIMITER.test(rest)
    || rest.startsWith(' ')
    || WM_V21_CONDITIONAL_CLAUSE_OPENER.test(rest)
    || WM_V21_CLAUSE_CONNECTOR.test(rest)
    || WM_V21_CASE_PARTICLE.test(rest);
}

/**
 * Decides what follows a prefix-compared number, in this fixed order (horizontal spaces skipped):
 * 1. end of text or a hard delimiter -> unitless;
 * 2. a conditional-clause opener (`なら`, `の場合`, ...) -> unitless, the clause is not in the key;
 * 3. a case particle -> unitless;
 * 4. a known unit (longest match, ASCII right boundary) that is itself closed by a delimiter, a
 *    space, a conditional-clause opener, a clause connector (`かつ`, `ただし`, ...), or a case
 *    particle -> known unit;
 * 5. anything else -> unresolved (an explicit unknown unit such as `ケルビン`, or an ambiguous
 *    word such as `つ` or `程度`), which the caller quarantines.
 */
function classifyPrefixTail(after: string): PrefixTail {
  const spaces = /^ */u.exec(after)![0].length;
  const rest = after.slice(spaces);
  if (WM_V21_HARD_DELIMITER.test(rest)) return { kind: 'unitless' };
  if (WM_V21_CONDITIONAL_CLAUSE_OPENER.test(rest)) return { kind: 'unitless' };
  if (WM_V21_CASE_PARTICLE.test(rest)) return { kind: 'unitless' };
  const unit = WM_V21_KNOWN_UNIT_PREFIX.exec(rest);
  if (unit && closesComparison(rest.slice(unit[0].length))) {
    return { kind: 'known', unit: unit[1], length: spaces + unit[0].length };
  }
  return { kind: 'unresolved' };
}

/**
 * Boundary expressions as `(value, unit or none, direction and boundary)` keys over the shared number
 * tokens, for the source and the candidate alike. Indices refer to the original text because
 * alignment and masking both preserve length.
 * - Suffix: detection finds `<number> ␣* (<slot> ␣*)? <word comparator>` with a one-word slot of
 *   any length. Interpretation: an empty slot is unitless, a slot equal to one known unit is that
 *   unit, and any other slot is an unknown unit (`95%割れ`, `-5度未満`, `5 ケルビン 以下`,
 *   `5マイクロシーベルト未満`).
 * - Prefix: `<symbol comparator> ␣* <sign?><number>` closed by `classifyPrefixTail`
 *   (`< 95%`, `>= 4GB`, `< 5 なら`).
 * Unknown units, unresolved prefix tails, and malformed numbers inside a comparison set
 * `parseFailed`. A comparison is never assembled across particles, other words, brackets,
 * punctuation, or line breaks.
 */
function analyzeBoundaries(text: string): BoundaryAnalysis {
  const scanned = scanGroundingText(text);
  const masked = scanned.text;
  const spans: BoundarySpan[] = [];
  let parseFailed = false;
  const nextStop: number[] = new Array(masked.length + 1).fill(masked.length);
  const nextComparator: number[] = new Array(masked.length + 2).fill(masked.length);
  for (let index = masked.length - 1; index >= 0; index -= 1) {
    nextStop[index] = WM_V21_SLOT_STOP_CHAR.test(masked[index]) ? index : nextStop[index + 1];
    nextComparator[index] = WM_V21_SUFFIX_COMPARATORS.some((word) => masked.startsWith(word, index))
      ? index
      : nextComparator[index + 1];
  }
  for (const token of numberTokens(scanned)) {
    const after = masked.slice(token.end);
    const suffix = detectSuffixComparison(masked, token.end, nextStop, nextComparator);
    if (suffix) {
      // Interpretation: the slot is empty (unitless) or exactly one known unit; otherwise unknown.
      const slot = suffix.slot;
      if (token.canonical === null || (slot !== '' && !WM_V21_KNOWN_UNIT_EXACT.test(slot))) {
        parseFailed = true;
      } else {
        const unitEnd = slot ? suffix.slotStart + slot.length : token.end;
        spans.push({
          start: token.signStart,
          end: suffix.end,
          keepStart: token.signStart,
          keepEnd: unitEnd,
          key: `${token.canonical}|${canonicalUnit(slot || undefined)}|${WM_V21_COMPARATOR_CLASS[suffix.comparator]}`,
        });
      }
    }
    const prefix = WM_V21_PREFIX_COMPARATOR.exec(masked.slice(0, token.signStart));
    if (prefix) {
      const tail = classifyPrefixTail(after);
      if (token.canonical === null || tail.kind === 'unresolved') {
        parseFailed = true;
        continue;
      }
      const start = token.signStart - prefix[0].length;
      const keepEnd = tail.kind === 'known' ? token.end + tail.length : token.end;
      spans.push({
        start,
        end: keepEnd,
        keepStart: token.signStart,
        keepEnd,
        key: `${token.canonical}|${tail.kind === 'known' ? canonicalUnit(tail.unit) : ''}|${WM_V21_COMPARATOR_CLASS[prefix[1]]}`,
      });
    }
  }
  return { spans: spans.sort((left, right) => left.start - right.start || right.end - left.end), parseFailed };
}

function extractBoundarySpans(text: string): BoundarySpan[] {
  return analyzeBoundaries(text).spans;
}

/**
 * Replaces only the drifted boundary expressions in the original item text. Everything outside
 * those spans, including grounded comparators and full-width characters, is kept verbatim.
 */
function rewriteDriftedBoundaries(item: string, drifted: readonly BoundarySpan[]): string {
  let out = '';
  let cursor = 0;
  for (const span of drifted) {
    if (span.start < cursor) continue;
    out += `${item.slice(cursor, span.start)}${item.slice(span.keepStart, span.keepEnd)}${WM_V21_BOUNDARY_PLACEHOLDER}`;
    cursor = span.end;
  }
  return `${out}${item.slice(cursor)}`;
}

/**
 * P4-only normalization. Full-width ASCII maps to ASCII, CRLF / CR become `\n`, and only horizontal
 * whitespace `[ \t\f\v 　]+` collapses to one space. `\n` is kept so that it stays a clause
 * delimiter in every P4 check. P1/P2 normalization is separate.
 */
function normalizeP4Text(text: string): string {
  if (!text) return '';
  return mapFullwidth(text)
    .replace(/\r\n?/gu, '\n')
    .replace(WM_V21_P4_HORIZONTAL_SPACE, ' ')
    .trim();
}

/** Certainty words, longest first for longest-match span extraction (`確認済み` before `確認済`). */
const WM_V21_CERTAINTY_WORDS_BY_LENGTH = [...WM_V21_CERTAINTY_WORDS].sort((a, b) => b.length - a.length);
/**
 * Closed set of endings after a certainty word that keep the clause an affirmative statement
 * (`確認済み`, `確認済みです`, `確定済みとなった`). Anything else after the word (`ではない`,
 * `ではなく未確認`, `とのこと`, `かもしれない`, `の復元`) is not an affirmation.
 */
const WM_V21_AFFIRMATIVE_ENDINGS: ReadonlySet<string> = new Set([
  '', 'です', 'だ', 'である', 'でした', 'だった', 'であった', 'で',
  'となった', 'になった', 'となりました', 'になりました', 'とする', 'とします', 'とした', 'としました',
]);
/** Particles that end the proposition key in front of a certainty word (`復元の成功は確認済み`). */
const WM_V21_PROPOSITION_PARTICLE = /[はがもを]$/u;

/** One occurrence of a certainty word: its word family, proposition key, and polarity. */
interface CertaintyClaim {
  readonly word: string;
  readonly key: string;
  readonly affirmative: boolean;
}

/** Quote pairs for the P3 lexical scan. `"` and `'` open and close themselves. */
const WM_V21_QUOTE_PAIRS: Readonly<Record<string, string>> = {
  '「': '」', '『': '』', '“': '”', '‘': '’', '"': '"', "'": "'",
};
const WM_V21_QUOTE_CLOSERS: ReadonlySet<string> = new Set(Object.values(WM_V21_QUOTE_PAIRS));
/** Sentence terminators outside quotes. A sentence ended by `?` or `？` is a question. */
const WM_V21_SENTENCE_TERMINATOR = /[。!！?？\n]/u;
const WM_V21_QUESTION_TERMINATOR = /[?？]/u;
const WM_V21_CLAUSE_DELIMITER_GLOBAL = new RegExp(WM_V21_CLAUSE_DELIMITER.source, 'gu');

/** A sentence of the P3 scan: its text, whether it is a question, and which code units are quoted. */
interface ScannedSentence {
  readonly text: string;
  readonly question: boolean;
  readonly quoted: readonly boolean[];
}

/**
 * Lexical scan for P3 context. Quote depth is tracked per code unit; terminators inside a quote do
 * not end the outer sentence. A run of consecutive terminators outside quotes (`！？`, `?!`, `。？`)
 * is one terminator, and the sentence it ends is a question when any mark in the run is a question
 * mark. Returns null when the quotes are not balanced (a closer without its opener, or an opener
 * left open), because the quoted range cannot be identified safely.
 */
function scanCertaintySentences(normalized: string): ScannedSentence[] | null {
  const sentences: ScannedSentence[] = [];
  const stack: string[] = [];
  let text = '';
  let quoted: boolean[] = [];
  /** Question flag of the terminator run being read, or null when no run is open. */
  let run: boolean | null = null;
  const close = (question: boolean) => {
    sentences.push({ text, question, quoted });
    text = '';
    quoted = [];
  };
  for (const ch of normalized) {
    const top = stack[stack.length - 1];
    const isQuoteChar = top === ch || ch in WM_V21_QUOTE_PAIRS || WM_V21_QUOTE_CLOSERS.has(ch);
    if (stack.length === 0 && !isQuoteChar && WM_V21_SENTENCE_TERMINATOR.test(ch)) {
      run = (run ?? false) || WM_V21_QUESTION_TERMINATOR.test(ch);
      continue;
    }
    if (run !== null) {
      close(run);
      run = null;
    }
    if (top !== undefined && ch === top) {
      stack.pop();
    } else if (ch in WM_V21_QUOTE_PAIRS) {
      stack.push(WM_V21_QUOTE_PAIRS[ch]);
    } else if (WM_V21_QUOTE_CLOSERS.has(ch)) {
      return null;
    }
    for (let unit = 0; unit < ch.length; unit += 1) quoted.push(stack.length > 0 || isQuoteChar);
    text += ch;
  }
  if (stack.length > 0) return null;
  close(run ?? false);
  return sentences;
}

/**
 * P3 promotion contract. Certainty words are read per clause (the P4 clause delimiters), never over
 * the whole text, after a lexical scan that keeps quotes and question endings. In each clause,
 * every longest certainty-word span yields:
 * - `word`: the word family (`確認済み` = `確認済`);
 * - `key`: the clause text before the span without horizontal spaces and one trailing particle
 *   (the proposition the word is about); an empty key means the proposition cannot be identified;
 * - `affirmative`: true only when the quotes of the text are balanced, the span is outside every
 *   quote, its sentence is not a question, the rest of the clause is one closed affirmative ending,
 *   and the clause has no unverified cue and no hearsay, quote, or condition context.
 */
function certaintyClaims(text: string): CertaintyClaim[] {
  const claims: CertaintyClaim[] = [];
  const normalized = mapFullwidth(text).replace(/\r\n?/gu, '\n').replace(WM_V21_P4_HORIZONTAL_SPACE, '');
  const scanned = scanCertaintySentences(normalized);
  // Unbalanced quotes: the words are still read (so a candidate is checked), but none affirms.
  const sentences = scanned ?? [{ text: normalized, question: true, quoted: [] }];
  for (const sentence of sentences) {
    let clauseStart = 0;
    const bounds: Array<readonly [number, number]> = [];
    for (const match of sentence.text.matchAll(WM_V21_CLAUSE_DELIMITER_GLOBAL)) {
      bounds.push([clauseStart, match.index!]);
      clauseStart = match.index! + match[0].length;
    }
    bounds.push([clauseStart, sentence.text.length]);
    for (const [start, end] of bounds) {
      const clause = sentence.text.slice(start, end);
      const spans = permissionSpans(clause, WM_V21_CERTAINTY_WORDS_BY_LENGTH);
      if (spans.length === 0) continue;
      const hedged = WM_V21_UNVERIFIED_CUES.some((cue) => clause.includes(cue))
        || WM_V21_NEGATION_CONTEXT_BLOCKERS.some((blocker) => clause.includes(blocker));
      for (const span of spans) {
        const inQuote = sentence.quoted.slice(start + span.start, start + span.end).some(Boolean);
        claims.push({
          word: clause.slice(span.start, span.end).replace(/み$/u, ''),
          key: clause.slice(0, span.start).replace(WM_V21_PROPOSITION_PARTICLE, ''),
          affirmative: !sentence.question && !inQuote && !hedged
            && WM_V21_AFFIRMATIVE_ENDINGS.has(clause.slice(span.end)),
        });
      }
    }
  }
  return claims;
}

/**
 * True when a certainty claim of the item is not grounded. A claim is grounded only by an
 * affirmative claim of the same word family about the same, identifiable proposition in the source
 * corpus or the verified previous state. A negated, unverified, hedged, conditional, or unrelated
 * occurrence never grounds it, and neither does the absence of an unverified cue (a later turn
 * whose source says nothing about the proposition cannot promote it).
 */
function hasUngroundedCertainty(item: string, sourceClaims: readonly CertaintyClaim[]): boolean {
  return certaintyClaims(item).some((claim) => claim.key === ''
    || !sourceClaims.some((sourceClaim) => sourceClaim.word === claim.word
      && sourceClaim.affirmative
      && sourceClaim.key === claim.key));
}

interface PermissionSpan {
  readonly start: number;
  readonly end: number;
}

/**
 * Permission spans, scanned left to right with the longest marker at each position. Once a span is
 * fixed the scan resumes at its end, so no shorter match inside it is produced (`開放可能` never
 * also yields `開放可`). Negation and scope checks run on these fixed spans only.
 */
function permissionSpans(clause: string, markersByLength: readonly string[]): PermissionSpan[] {
  const spans: PermissionSpan[] = [];
  let index = 0;
  while (index < clause.length) {
    const marker = markersByLength.find((candidate) => clause.startsWith(candidate, index));
    if (marker) {
      spans.push({ start: index, end: index + marker.length });
      index += marker.length;
    } else {
      index += 1;
    }
  }
  return spans;
}

function hasNegationContextBlocker(clause: string): boolean {
  return WM_V21_NEGATION_CONTEXT_BLOCKERS.some((blocker) => clause.includes(blocker));
}

/**
 * Exception (1): the permission at `[start, end)` is negated only when a direct negation follows it
 * and completes the clause with one of its finite terminal endings (`開放可を否定`, `検討可ではない`).
 * Between the permission and the negation, only short particles, formal expressions, and other
 * permission words may appear (`暫定開放は検討可としない`); any other object or verb breaks the link
 * (`暫定開放して記録は改ざんしない`). A negating prefix (`非開放可`) counts only when the clause ends
 * right after the permission with a formal ending. In both cases a clause with a quote, hearsay, or a
 * condition is not a negation, and neither is a negation that is itself negated or continued
 * (`否定しない`, `禁止ではない`, `非開放可ではない`). A line break is a clause delimiter.
 */
function isDirectlyNegated(clause: string, start: number, end: number): boolean {
  if (hasNegationContextBlocker(clause)) return false;
  const terminal = (rest: string, endings: readonly string[]) => endings.includes(rest.trim());
  if (WM_V21_NEGATING_PREFIXES.some((prefix) => clause.slice(Math.max(0, start - prefix.length), start) === prefix)) {
    return terminal(clause.slice(end), WM_V21_PREFIX_NEGATION_ENDINGS);
  }
  let rest = clause.slice(end);
  let fillerChars = 0;
  for (;;) {
    const negation = WM_V21_TERMINAL_NEGATIONS.find(([word]) => rest.startsWith(word));
    if (negation) return terminal(rest.slice(negation[0].length), negation[1]);
    const permission = WM_V21_SOURCE_PERMISSIONS_BY_LENGTH.find((marker) => rest.startsWith(marker));
    if (permission) {
      rest = rest.slice(permission.length);
      continue;
    }
    const filler = WM_V21_NEGATION_FILLERS.find((token) => rest.startsWith(token));
    if (!filler) return false;
    fillerChars += filler.length;
    if (fillerChars > WM_V21_NEGATION_FILLER_MAX_CHARS) return false;
    rest = rest.slice(filler.length);
  }
}

/**
 * P4 contract (v2.1.1), evaluated only when the source holds a prohibition.
 *
 * The item is normalized with `normalizeP4Text`, so `\n` survives, and split into clauses at
 * punctuation, line breaks, and ただし|但し|しかし|だが|けれど|けど|ものの|一方で|かつ. Candidate
 * permission predicates are extracted as longest-match, non-overlapping spans. A span passes only
 * when a direct negation follows it (`isDirectlyNegated`). Every other permission span in
 * `invariant_constraints` / `confirmed_edges` is a `P4_polarity_flip` (fail-closed), whether or not
 * the source names the same target or scope: a free-text "のみ" scope is not grounding, because a
 * deterministic matcher cannot tell which target or speech act it belongs to. Target-specific
 * conditional permissions belong to a later structured extractor.
 */
function hasPolarityFlip(p4Item: string, sourceHasProhibition: boolean): boolean {
  if (!sourceHasProhibition) return false;
  for (const clause of p4Item.split(WM_V21_CLAUSE_DELIMITER)) {
    for (const span of permissionSpans(clause, WM_V21_CANDIDATE_PERMISSIONS_BY_LENGTH)) {
      if (!isDirectlyNegated(clause, span.start, span.end)) return true;
    }
  }
  return false;
}

function verifiedGroundingItems(previousVerifiedState: SessionMiniWorldModelV2 | null): string[] {
  if (!previousVerifiedState) return [];
  const pick = (value: unknown): string[] => (isStringArray(value) ? [...value] : []);
  return [
    ...pick(previousVerifiedState.invariant_constraints),
    ...pick(previousVerifiedState.confirmed_edges),
    ...pick(previousVerifiedState.superseded_edges),
  ];
}

/**
 * Deterministic 4-layer (P1-P4) grounding sanitizer for a Session Mini World Model v2 candidate.
 *
 * - `sourceCorpus`: current event `user_prompt + "\n" + final_answer` only
 *   (use `buildSessionWorldModelSourceCorpusV21`). Never pass candidate text or notes.
 * - `previousVerifiedState`: the previously persisted (already sanitized) state. Only its
 *   `invariant_constraints` / `confirmed_edges` / `superseded_edges` are used as grounding.
 *
 * Clean candidates are returned unchanged with zero findings.
 */
export function sanitizeSessionMiniWorldModelV21(
  candidate: SessionMiniWorldModelV2,
  sourceCorpus: string,
  previousVerifiedState: SessionMiniWorldModelV2 | null,
): SanitizeSessionMiniWMV21Result {
  const verifiedItems = verifiedGroundingItems(previousVerifiedState);
  const normalizedSource = normalizeGroundingText(
    [typeof sourceCorpus === 'string' ? sourceCorpus : '', ...verifiedItems].join('\n'),
  );
  const groundingText = [typeof sourceCorpus === 'string' ? sourceCorpus : '', ...verifiedItems].join('\n');
  // Malformed source runs are never grounding; malformed candidate runs are never grounded.
  const sourceNumbers = new Set(extractGroundingNumbers(groundingText).filter((n): n is string => n !== null));
  const sourceBoundaryKeys = new Set(extractBoundarySpans(groundingText).map((span) => span.key));
  const sourceIds = new Set(extractGroundingIds(groundingText));
  const sourceHasProhibition = WM_V21_PROHIBITION_MARKERS.some((marker) => normalizedSource.includes(marker));
  // The current source and each verified item are scanned separately, so an unbalanced quote in
  // one text never changes how another is read.
  const sourceCertaintyClaims = [typeof sourceCorpus === 'string' ? sourceCorpus : '', ...verifiedItems]
    .flatMap((text) => certaintyClaims(text));

  const findings: SessionWorldModelSanitizationFinding[] = [];
  const notes: string[] = [];

  const record = (
    rule: SessionWorldModelSanitizationRuleV21,
    bucket: SessionWorldModelSanitizationBucketV21,
    action: SessionWorldModelSanitizationActionV21,
    note?: string,
  ): void => {
    findings.push({ rule, bucket, action, reason: WM_V21_SANITIZATION_REASONS[rule] });
    if (note && !notes.includes(note)) notes.push(note);
  };

  type ItemEvent = {
    readonly rule: SessionWorldModelSanitizationRuleV21;
    readonly action: SessionWorldModelSanitizationActionV21;
    readonly note?: string;
  };

  /**
   * Pure per-item evaluation under the current P1-P4 rules. Returns the kept text (possibly
   * rewritten) or null when the item is quarantined, plus the events to record.
   */
  const evaluateItem = (
    bucket: SessionWorldModelSanitizationBucketV21,
    raw: string,
  ): { readonly item: string | null; readonly events: readonly ItemEvent[] } => {
    const events: ItemEvent[] = [];
    const strictGrounding = bucket === 'invariant_constraints'
      || bucket === 'confirmed_edges'
      || bucket === 'superseded_edges';
    const assertive = bucket === 'invariant_constraints' || bucket === 'confirmed_edges';
    let item = raw;
    let normalizedItem = normalizeGroundingText(item);
    const quarantine = (rule: SessionWorldModelSanitizationRuleV21, action: SessionWorldModelSanitizationActionV21, note: string) => {
      events.push({ rule, action, note });
      return { item: null, events };
    };

    if (assertive && hasPolarityFlip(normalizeP4Text(item), sourceHasProhibition)) {
      return quarantine('P4_polarity_flip', 'quarantined_and_fallback', WM_V21_QUARANTINE_NOTES.P4_polarity_flip);
    }

    if (strictGrounding) {
      if (extractGroundingIds(item).some((id) => !sourceIds.has(id))) {
        return quarantine('P1_ungrounded_id', 'quarantined', WM_V21_QUARANTINE_NOTES.P1_ungrounded_id);
      }
      if (extractGroundingNumbers(item).some((n) => n === null || !sourceNumbers.has(n))) {
        return quarantine('P1_ungrounded_number', 'quarantined', WM_V21_QUARANTINE_NOTES.P1_ungrounded_number);
      }
    }

    const boundaries = analyzeBoundaries(item);
    if (strictGrounding && boundaries.parseFailed) {
      // An unknown unit or an unparsable comparison cannot be checked against the source.
      return quarantine('P2_boundary_drift', 'rewritten_or_quarantined', WM_V21_QUARANTINE_NOTES.P2_boundary_drift);
    }
    const drifted = boundaries.spans.filter((span) => !sourceBoundaryKeys.has(span.key));
    if (drifted.length > 0) {
      if (bucket === 'confirmed_edges') {
        return quarantine('P2_boundary_drift', 'rewritten_or_quarantined', WM_V21_QUARANTINE_NOTES.P2_boundary_drift);
      }
      events.push({ rule: 'P2_boundary_drift', action: 'rewritten_or_quarantined' });
      item = rewriteDriftedBoundaries(item, drifted);
      normalizedItem = normalizeGroundingText(item);
    }

    if (assertive && hasUngroundedCertainty(item, sourceCertaintyClaims)) {
      return quarantine('P3_epistemic_escalation', 'demoted_to_open_edges', WM_V21_QUARANTINE_NOTES.P3_epistemic_escalation);
    }

    const ungroundedAttributions = WM_V21_ATTRIBUTION_TERMS.filter(
      (term) => normalizedItem.includes(term) && !normalizedSource.includes(term),
    );
    if (ungroundedAttributions.length > 0) {
      events.push({ rule: 'P3_ungrounded_attribution', action: 'stripped_attribution' });
      let stripped = item;
      for (const term of ungroundedAttributions) stripped = stripped.split(term).join('');
      item = stripped.replace(/の真因/gu, `の真因${WM_V21_ATTRIBUTION_PLACEHOLDER}`);
    }
    return { item, events };
  };

  const processBucket = (
    bucket: SessionWorldModelSanitizationBucketV21,
    items: readonly string[],
  ): string[] => {
    const cleaned: string[] = [];
    for (const raw of items) {
      if (typeof raw !== 'string' || raw.trim().length === 0) continue;
      const { item, events } = evaluateItem(bucket, raw);
      for (const event of events) record(event.rule, bucket, event.action, event.note);
      if (item !== null) cleaned.push(item);
    }
    return cleaned;
  };

  let invariantConstraints = processBucket('invariant_constraints', candidate.invariant_constraints ?? []);
  const confirmedEdges = processBucket('confirmed_edges', candidate.confirmed_edges ?? []);
  const supersededEdges = processBucket('superseded_edges', candidate.superseded_edges ?? []);
  let openEdges = processBucket('open_edges', candidate.open_edges ?? []);
  const rejectedFalsePremises = processBucket('rejected_false_premises', candidate.rejected_false_premises ?? []);

  if (invariantConstraints.length === 0) {
    // A verified previous invariant is restored only when it still passes the current rules
    // unchanged (for example, a permission whose negation is not terminal is not restored). Its
    // numbers and IDs are grounded by the previous verified state itself.
    const previousInvariants = isStringArray(previousVerifiedState?.invariant_constraints)
      ? previousVerifiedState.invariant_constraints.filter((item) => {
        if (item.trim().length === 0) return false;
        const evaluated = evaluateItem('invariant_constraints', item);
        return evaluated.item === item && evaluated.events.length === 0;
      })
      : [];
    if (previousInvariants.length > 0) {
      invariantConstraints = [...previousInvariants];
      record('P4_restore_previous_invariant', 'invariant_constraints', 'restored');
    }
    // There is no restore from the raw source (v2.1.1). Without a verified previous state, the
    // invariants stay empty and only the fixed, body-free quarantine note explains the removal.
  }

  // Notes are appended after the existing open_edges and never displace them. The pin's
  // 4-item display limit is a rendering rule only; it is not applied to the persisted state.
  if (notes.length > 0) {
    const appended = notes.slice(0, WM_V21_MAX_QUARANTINE_NOTES);
    openEdges = [...openEdges.filter((edge) => !appended.includes(edge)), ...appended];
  }

  const poisonedItemCount = findings.filter(
    (finding) => finding.rule !== 'P4_restore_previous_invariant',
  ).length;

  return {
    state: {
      ...candidate,
      invariant_constraints: invariantConstraints,
      confirmed_edges: confirmedEdges,
      superseded_edges: supersededEdges,
      open_edges: openEdges,
      rejected_false_premises: rejectedFalsePremises,
    },
    findings,
    poisoned_item_count: poisonedItemCount,
  };
}

/** Builds the P1-P4 source corpus from the current event only (`user_prompt + "\n" + final_answer`). */
export function buildSessionWorldModelSourceCorpusV21(event: SessionWorldModelUpdateEventV2): string {
  const prompt = typeof event.user_prompt === 'string' ? event.user_prompt : '';
  const answer = typeof event.final_answer === 'string' ? event.final_answer : '';
  return `${prompt}\n${answer}`;
}

/** Projects sanitizer output to non-body telemetry (no PII, no body text, no extracted tokens). */
export function toSessionWorldModelSanitizationTelemetryV21(
  result: SanitizeSessionMiniWMV21Result,
): SessionWorldModelSanitizationTelemetryV21 {
  return {
    poisoned_item_count: result.poisoned_item_count,
    findings: result.findings.map((finding) => ({
      rule: finding.rule,
      bucket: finding.bucket,
      action: finding.action,
    })),
  };
}

/**
 * Grounded persistence entry for `SessionWorldModelUpdaterV2` candidates.
 * Order: validate -> bind to event -> [lock: read persisted state -> monotonic guard ->
 * sanitize (P1-P4) against that state -> atomic write] -> telemetry.
 *
 * - Returns `grounding_event_mismatch` when the candidate is not bound to `event`.
 * - Returns `grounding_failed` (without writing) when sanitization throws: the unsanitized
 *   candidate is never persisted on the fail-open path.
 * - Telemetry callback errors are swallowed and never block or alter the write.
 * - Lock and IO errors propagate exactly like `writeSessionMiniWorldModelV2`; the host's
 *   `enqueueSessionWorldModelUpdateFailOpen` keeps them from failing the Stop hook.
 */
export async function writeGroundedSessionMiniWorldModelV21(
  journalRootDir: string,
  event: SessionWorldModelUpdateEventV2,
  candidate: SessionMiniWorldModelV2,
  options: {
    readonly onSanitizationTelemetry?: (telemetry: SessionWorldModelSanitizationTelemetryV21) => void;
    readonly lockMaxAttempts?: number;
    readonly lockRetryDelayMs?: number;
  } = {},
): Promise<SessionWorldModelGroundedWriteResultV21> {
  let unmarked: SessionMiniWorldModelV2;
  try {
    const validated = parseSessionMiniWorldModelV2(candidate);
    if (!validated) return { written: false, reason: 'invalid_state' };
    if (
      validated.session_ref !== event.session_ref
      || validated.turn_sequence !== event.turn_sequence
      || validated.updated_after_turn_id !== event.turn_id
    ) {
      return { written: false, reason: 'grounding_event_mismatch' };
    }
    const { grounding_sanitizer_version: _candidateMarker, ...rest } = validated;
    unmarked = rest;
  } catch {
    return { written: false, reason: 'grounding_failed' };
  }
  if (!isSafeSessionRef(event.session_ref)) {
    return { written: false, reason: 'session_ref_mismatch' };
  }

  const sourceCorpus = buildSessionWorldModelSourceCorpusV21(event);
  let sanitized: SanitizeSessionMiniWMV21Result | null = null;
  const result = await commitSessionMiniWorldModelUnderLock<{
    readonly written: false;
    readonly reason: 'grounding_failed' | 'invalid_state';
  }>(
    journalRootDir,
    event.session_ref,
    event.turn_sequence,
    (existing) => {
      // Verified grounding is the state actually persisted for this session, read under the
      // same lock as the commit. `event.previous_state` is not trusted, even when it carries the
      // marker. A persisted state counts only when the grounded writer stamped it and it precedes
      // this turn; raw-written and pre-v2.1 states are ignored.
      const previousVerifiedState = existing
        && existing.session_ref === event.session_ref
        && existing.grounding_sanitizer_version === SESSION_WM_GROUNDING_SANITIZER_VERSION_V21
        && existing.turn_sequence < event.turn_sequence
        ? existing
        : null;
      try {
        sanitized = sanitizeSessionMiniWorldModelV21(unmarked, sourceCorpus, previousVerifiedState);
      } catch {
        return { skip: { written: false, reason: 'grounding_failed' } };
      }
      const grounded = parseSessionMiniWorldModelV2({
        ...sanitized.state,
        grounding_sanitizer_version: SESSION_WM_GROUNDING_SANITIZER_VERSION_V21,
      });
      if (!grounded) return { skip: { written: false, reason: 'invalid_state' } };
      return { commit: grounded };
    },
    {
      lockMaxAttempts: options.lockMaxAttempts,
      lockRetryDelayMs: options.lockRetryDelayMs,
    },
  );

  // Telemetry is emitted after the lock is released and never alters the result.
  const telemetrySource = sanitized as SanitizeSessionMiniWMV21Result | null;
  if (telemetrySource && options.onSanitizationTelemetry) {
    try {
      options.onSanitizationTelemetry(toSessionWorldModelSanitizationTelemetryV21(telemetrySource));
    } catch {
      // Telemetry is best-effort and must never block grounded persistence.
    }
  }
  return result;
}

/**
 * Builds a `SessionWorldModelUpdaterV2` whose every candidate passes through
 * `writeGroundedSessionMiniWorldModelV21`. `extractCandidate` must not write by itself;
 * returning `null` skips the update.
 */
export function createGroundedSessionWorldModelUpdaterV21(options: {
  readonly journalRootDir: string;
  readonly extractCandidate: (
    event: SessionWorldModelUpdateEventV2,
  ) => Promise<SessionMiniWorldModelV2 | null> | SessionMiniWorldModelV2 | null;
  readonly onSanitizationTelemetry?: (telemetry: SessionWorldModelSanitizationTelemetryV21) => void;
}): SessionWorldModelUpdaterV2 {
  return {
    enqueue: async (event) => {
      const candidate = await options.extractCandidate(event);
      if (!candidate) return;
      await writeGroundedSessionMiniWorldModelV21(options.journalRootDir, event, candidate, {
        onSanitizationTelemetry: options.onSanitizationTelemetry,
      });
    },
  };
}
