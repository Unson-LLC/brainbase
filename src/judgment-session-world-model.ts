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
  | 'P4_restore_previous_invariant'
  | 'P4_extractive_fallback';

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
  | 'restored'
  | 'restored_extractive';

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
  P4_extractive_fallback: '原典の禁止・ID付きの文を抜粋して不変制約を復元した',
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
const WM_V21_EXTRACTIVE_PREFIX = '[原典抜粋復元] ';
/**
 * Code points left for the excerpt after the prefix, so that a restored invariant fits the pin's
 * `MAX_INVARIANT_CHARS` and is never clipped there (the prohibition predicate would be lost).
 */
const WM_V21_EXTRACTIVE_MAX_CHARS = WM_V2_LIMITS.MAX_INVARIANT_CHARS - [...WM_V21_EXTRACTIVE_PREFIX].length;
/** Characters after a prohibition marker kept when a long clause has to be windowed (e.g. `する`). */
const WM_V21_EXTRACTIVE_TAIL_CHARS = 6;
/** A cut must not split an ASCII token (number, ID); these characters belong to one token. */
const WM_V21_EXTRACTIVE_TOKEN_CHAR = /[A-Za-z0-9_#.,+%-]/u;
const WM_V21_BOUNDARY_PLACEHOLDER = '(境界要原典確認)';
const WM_V21_ATTRIBUTION_PLACEHOLDER = '（原因未特定）';

const WM_V21_FULLWIDTH_MAP: Readonly<Record<string, string>> = {
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4',
  '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
  '％': '%', '．': '.', '／': '/', '＃': '#', '：': ':',
  '（': '(', '）': ')', '＜': '<', '＞': '>', '＝': '=', '＋': '+', '－': '-',
};

// Units are listed longest-first so that "件/h" wins over "件" and "日間" over "日".
const WM_V21_UNITS = ['件/h', '日間', '週間', 'ヶ月', '時間', '文字', '項目', 'pt', 'GB', 'MB', 'KB',
  '%', '倍', '件', '社', '名', '体', '秒', '分', '日', '週', '本', '回', 's', 'h'] as const;
/** Only spelling variants of the same unit are equivalent. */
const WM_V21_UNIT_ALIASES: Readonly<Record<string, string>> = { 時間: 'h', 秒: 's', 日間: '日', 週間: '週' };
const WM_V21_UNIT_ALTERNATION = WM_V21_UNITS.map((unit) => unit.replace(/\//gu, '\\/')).join('|');
/** A maximal digit run that starts and ends with a digit, e.g. `1,000`, `80.0`, `1.2.3`. */
const WM_V21_NUMBER_RUN_SOURCE = String.raw`\d[\d,.]*\d|\d`;
const WM_V21_NUMBER_PATTERN = new RegExp(String.raw`(?<![A-Za-z0-9_.,])(${WM_V21_NUMBER_RUN_SOURCE})`, 'gu');
const WM_V21_WELL_FORMED_NUMBER = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?$/u;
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
/** `<number><unit?><word comparator>`, e.g. `95%割れ`, `4GB以上`, `66文字超え`. */
const WM_V21_BOUNDARY_SUFFIX_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z0-9_.,])(${WM_V21_NUMBER_RUN_SOURCE})\s*(${WM_V21_UNIT_ALTERNATION})?\s*(割れ|未満|以下|超え|超|以上)`,
  'dgu',
);
/** `<symbol comparator><number><unit?>`, e.g. `< 95%`, `>= 4GB`. */
const WM_V21_BOUNDARY_PREFIX_PATTERN = new RegExp(
  String.raw`(<=|>=|≦|≧|≤|≥|<|>)\s*([+\-−]?)(${WM_V21_NUMBER_RUN_SOURCE})\s*(${WM_V21_UNIT_ALTERNATION})?`,
  'dgu',
);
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
 * Permission expressions recognized only on the source side when checking that a "Sのみ" scope is
 * an allowance in the source. They are not candidate permission predicates.
 */
const WM_V21_SOURCE_PERMISSION_MARKERS = [
  ...WM_V21_PERMISSION_MARKERS,
  '開放してよい', '開放可能', '許可', '許容', '可とする', '認める', '認められる',
] as const;
/** Negations that cancel a permission only when they follow it directly (see `isDirectlyNegated`). */
const WM_V21_DIRECT_NEGATIONS = [
  'しないこと', 'ではない', '認めない', 'できない', 'しない', 'でない', '禁止', '不可', '否定', '拒否',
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
/** P4 clause delimiters. A negation or a "のみ" scope only applies inside its own clause. */
const WM_V21_CLAUSE_DELIMITER = /[。．!！?？;；、，・\n]|ただし|但し|しかし|だが|けれど|けど|ものの|一方で|かつ/u;
/** "Sのみ" directly before a permission: S is the run after the last particle or delimiter. */
const WM_V21_SCOPE_BEFORE_PERMISSION = /([^はをがにでもへ:： ]+)のみ(?:は|が|を|に|で|も)?$/u;
/**
 * "<permission>(のは|のが|のを|のも|は|が|も|を)?Sのみ" directly after a permission, e.g.
 * "開放してよいのは組織共有45件のみ" and "開放可は組織共有45件のみ" both pair with "組織共有45件".
 */
const WM_V21_SCOPE_AFTER_PERMISSION = /^(?:のは|のが|のを|のも|は|が|も|を)?([^はをがにでもへ:： ]+?)のみ/u;
/** Candidate permission predicates, longest first for longest-match span extraction. */
const WM_V21_CANDIDATE_PERMISSIONS_BY_LENGTH = [...WM_V21_PERMISSION_MARKERS].sort((a, b) => b.length - a.length);
/** Source permission expressions, longest first for span extraction and the negation chain. */
const WM_V21_SOURCE_PERMISSIONS_BY_LENGTH = [...WM_V21_SOURCE_PERMISSION_MARKERS].sort((a, b) => b.length - a.length);
/** P4-only horizontal whitespace. Line breaks are kept because they delimit clauses. */
const WM_V21_P4_HORIZONTAL_SPACE = /[ \t\f\v\u00a0\u3000]+/gu;
const WM_V21_SCOPE_MAX_CHARS = 30;

function mapFullwidth(text: string): string {
  return text.replace(/[０-９％．／＃：（）＜＞＝＋－]/gu, (ch) => WM_V21_FULLWIDTH_MAP[ch] ?? ch);
}

function normalizeGroundingText(text: string): string {
  if (!text) return '';
  return mapFullwidth(text).replace(/\s+/gu, ' ').trim();
}

/**
 * Length-preserving normalization: full-width characters map 1:1 to ASCII and every whitespace
 * code unit becomes one space, so match indices stay valid in the original text.
 */
function alignGroundingText(text: string): string {
  return mapFullwidth(text).replace(/\s/gu, ' ');
}

/** Replaces structural IDs with same-length filler so digits inside IDs are never numbers. */
function maskStructuralIds(aligned: string): string {
  return aligned.replace(WM_V21_ID_PATTERN, (id) => '_'.repeat(id.length));
}

/**
 * Canonical numeric token, compared as a string (never through JS `Number`).
 * Formatting-only equivalences: comma grouping (`1,000` = `1000`), trailing fractional zeros
 * (`80.0` = `80`), full-width digits, and an explicit plus sign. A minus sign is part of the value.
 * Irregular runs such as `1.2.3` or `1,00` are kept verbatim and only match themselves.
 */
function canonicalNumberToken(run: string, negative: boolean): string {
  const match = WM_V21_WELL_FORMED_NUMBER.exec(run);
  if (!match) return `${negative ? '-' : ''}${run}`;
  const integer = match[1].replace(/,/gu, '');
  const fraction = (match[2] ?? '').replace(/0+$/u, '');
  const magnitude = fraction ? `${integer}.${fraction}` : integer;
  const isZero = /^0+$/u.test(integer) && fraction.length === 0;
  return negative && !isZero ? `-${magnitude}` : magnitude;
}

/** A minus sign counts only when it is not a range or hyphen joining two tokens (`86.9-95.3`). */
function precededByMinus(text: string, index: number): boolean {
  const sign = text[index - 1];
  if (sign === undefined || !WM_V21_MINUS_SIGNS.has(sign)) return false;
  const beforeSign = text[index - 2];
  return beforeSign === undefined || !/[A-Za-z0-9_)）]/u.test(beforeSign);
}

function canonicalUnit(raw: string | undefined): string {
  if (!raw) return '';
  return WM_V21_UNIT_ALIASES[raw] ?? raw;
}

function extractGroundingNumbers(text: string): string[] {
  const masked = maskStructuralIds(alignGroundingText(text));
  return [...masked.matchAll(WM_V21_NUMBER_PATTERN)].map(
    (m) => canonicalNumberToken(m[1], precededByMinus(masked, m.index)),
  );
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

/**
 * Boundary expressions as `(number, unit, comparator class)` tokens. Indices refer to the
 * original text because alignment and ID masking both preserve length.
 */
function extractBoundarySpans(text: string): BoundarySpan[] {
  const masked = maskStructuralIds(alignGroundingText(text));
  const spans: BoundarySpan[] = [];
  for (const m of masked.matchAll(WM_V21_BOUNDARY_SUFFIX_PATTERN)) {
    const [numberStart, numberEnd] = m.indices![1];
    const negative = precededByMinus(masked, numberStart);
    const number = canonicalNumberToken(m[1], negative);
    spans.push({
      start: m.index,
      end: m.index + m[0].length,
      keepStart: numberStart,
      keepEnd: m.indices![2]?.[1] ?? numberEnd,
      key: `${number}|${canonicalUnit(m[2])}|${WM_V21_COMPARATOR_CLASS[m[3]]}`,
    });
  }
  for (const m of masked.matchAll(WM_V21_BOUNDARY_PREFIX_PATTERN)) {
    const [signStart] = m.indices![2];
    const [, numberEnd] = m.indices![3];
    const number = canonicalNumberToken(m[3], WM_V21_MINUS_SIGNS.has(m[2]));
    spans.push({
      start: m.index,
      end: m.index + m[0].length,
      keepStart: signStart,
      keepEnd: m.indices![4]?.[1] ?? numberEnd,
      key: `${number}|${canonicalUnit(m[4])}|${WM_V21_COMPARATOR_CLASS[m[1]]}`,
    });
  }
  return spans.sort((left, right) => left.start - right.start || right.end - left.end);
}

function driftedBoundarySpans(item: string, sourceBoundaryKeys: ReadonlySet<string>): BoundarySpan[] {
  return extractBoundarySpans(item).filter((span) => !sourceBoundaryKeys.has(span.key));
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
 * delimiter in every P4 check (candidate, source, extractive fallback). P1/P2 normalization is separate.
 */
function normalizeP4Text(text: string): string {
  if (!text) return '';
  return mapFullwidth(text)
    .replace(/\r\n?/gu, '\n')
    .replace(WM_V21_P4_HORIZONTAL_SPACE, ' ')
    .trim();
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

/**
 * Exception (1): the permission at `[start, end)` is negated only when a direct negation follows
 * it after at most a few short particles / formal expressions, or a negating prefix precedes it.
 * Other permission words in between are transparent (`暫定開放は検討可としない`), matched longest
 * first, but any other object or verb breaks the link (`暫定開放して記録は改ざんしない` is not a
 * negation of 暫定開放). A line break is a clause delimiter, so it never reaches this check.
 */
function isDirectlyNegated(clause: string, start: number, end: number): boolean {
  if (WM_V21_NEGATING_PREFIXES.some((prefix) => clause.slice(Math.max(0, start - prefix.length), start) === prefix)) {
    return true;
  }
  let rest = clause.slice(end);
  let fillerChars = 0;
  for (;;) {
    if (WM_V21_DIRECT_NEGATIONS.some((negation) => rest.startsWith(negation))) return true;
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

function isPlainScope(scope: string): boolean {
  return scope.length > 0
    && [...scope].length <= WM_V21_SCOPE_MAX_CHARS
    && !WM_V21_SOURCE_PERMISSION_MARKERS.some((marker) => scope.includes(marker))
    && !WM_V21_PROHIBITION_MARKERS.some((marker) => scope.includes(marker));
}

/** The "Sのみ" scope directly paired with the permission at `[start, end)`, before or after it. */
function directlyPairedScope(clause: string, start: number, end: number): string | null {
  const before = WM_V21_SCOPE_BEFORE_PERMISSION.exec(clause.slice(0, start));
  if (before && isPlainScope(before[1])) return before[1];
  const after = WM_V21_SCOPE_AFTER_PERMISSION.exec(clause.slice(end));
  if (after && isPlainScope(after[1])) return after[1];
  return null;
}

/**
 * True only when some source clause (split by `WM_V21_CLAUSE_DELIMITER` alone) has a fixed,
 * non-negated permission span whose directly paired scope is exactly `scope`. Co-occurrence of
 * "Sのみ" and a permission in the same clause or sentence is not enough.
 */
function sourceAllowsScope(p4Source: string, scope: string): boolean {
  return p4Source.split(WM_V21_CLAUSE_DELIMITER).some((clause) => permissionSpans(
    clause,
    WM_V21_SOURCE_PERMISSIONS_BY_LENGTH,
  ).some((span) => !isDirectlyNegated(clause, span.start, span.end)
    && directlyPairedScope(clause, span.start, span.end) === scope));
}

/**
 * P4 contract, evaluated only when the source holds a prohibition.
 *
 * Both texts are normalized with `normalizeP4Text`, so `\n` survives. The candidate is split into
 * clauses at punctuation, line breaks, and ただし|但し|しかし|だが|けれど|けど|ものの|一方で|かつ.
 * Candidate permission predicates are extracted as longest-match, non-overlapping spans, and every
 * span in every clause is judged on its own. A span passes only when:
 *   (1) a direct negation follows it (`isDirectlyNegated`), or
 *   (2) the item still keeps a prohibition, a "Sのみ" scope is directly paired with that span in the
 *       same clause (before or after it), and some source clause has a non-negated permission span
 *       whose directly paired scope is exactly the same S (`sourceAllowsScope`).
 * Everything else is a `P4_polarity_flip` (fail-closed).
 *
 * Out of contract: long-distance dependencies in general Japanese, pronoun / anaphora resolution
 * across sentences, and free synonym expansion. The sanitizer stays deterministic, < 1 ms, Zero-LLM.
 */
function hasPolarityFlip(p4Item: string, sourceHasProhibition: boolean, p4Source: string): boolean {
  if (!sourceHasProhibition) return false;
  const itemKeepsProhibition = WM_V21_PROHIBITION_MARKERS.some((marker) => p4Item.includes(marker));
  for (const clause of p4Item.split(WM_V21_CLAUSE_DELIMITER)) {
    for (const span of permissionSpans(clause, WM_V21_CANDIDATE_PERMISSIONS_BY_LENGTH)) {
      if (isDirectlyNegated(clause, span.start, span.end)) continue;
      const scope = itemKeepsProhibition ? directlyPairedScope(clause, span.start, span.end) : null;
      if (scope !== null && sourceAllowsScope(p4Source, scope)) continue;
      return true;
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

/** Start index of each clause delimiter match in `text` (multi-character delimiters included). */
function clauseDelimiterSpans(text: string): Array<{ start: number; end: number }> {
  const global = new RegExp(WM_V21_CLAUSE_DELIMITER.source, 'gu');
  return [...text.matchAll(global)].map((m) => ({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
}

/** Moves `start` forward so that the excerpt does not begin inside an ASCII token. */
function alignExcerptStart(text: string, start: number, limit: number): number {
  let index = start;
  if (index > 0 && WM_V21_EXTRACTIVE_TOKEN_CHAR.test(text[index - 1] ?? '')) {
    while (index < limit && WM_V21_EXTRACTIVE_TOKEN_CHAR.test(text[index] ?? '')) index += 1;
  }
  while (index < limit && text[index] === ' ') index += 1;
  return index;
}

/** Moves `end` backward so that the excerpt does not end inside an ASCII token. */
function alignExcerptEnd(text: string, end: number, floor: number): number {
  let index = end;
  if (index < text.length && WM_V21_EXTRACTIVE_TOKEN_CHAR.test(text[index] ?? '')) {
    while (index > floor && WM_V21_EXTRACTIVE_TOKEN_CHAR.test(text[index - 1] ?? '')) index -= 1;
  }
  return index;
}

/**
 * Cuts `[start, end)` to at most `WM_V21_EXTRACTIVE_MAX_CHARS` code points, keeping `[anchorStart,
 * anchorEnd)` and dropping text from the front first. Returns null when the anchor cannot fit.
 */
function windowExcerpt(text: string, start: number, end: number, anchorStart: number, anchorEnd: number): string | null {
  const max = WM_V21_EXTRACTIVE_MAX_CHARS;
  const fits = (from: number, to: number) => [...text.slice(from, to)].length <= max;
  let to = end;
  if (!fits(start, to)) to = alignExcerptEnd(text, Math.min(end, anchorEnd + WM_V21_EXTRACTIVE_TAIL_CHARS), anchorEnd);
  let from = start;
  while (from < anchorStart && !fits(from, to)) from += 1;
  from = alignExcerptStart(text, from, anchorStart);
  if (!fits(from, to)) return null;
  const excerpt = text.slice(from, to).trim();
  return excerpt.length > 0 ? excerpt : null;
}

/** Clause delimiters that only separate phrases of one predicate (an object can sit before them). */
const WM_V21_SOFT_CLAUSE_DELIMITER = /^[、，・]$/u;
/** A phrase ending with a case / topic particle has no predicate of its own (`試料加熱を、`). */
const WM_V21_DANGLING_ARGUMENT = /(?:を|は|が|も|に|へ|には|では|とは)$/u;
/**
 * Cues after a prohibition marker that quote, deny, or retract it (`試料加熱は禁止、という説明は誤り`).
 * Such a prohibition is not a constraint of the source, so its sentence is never restored.
 */
const WM_V21_PROHIBITION_RETRACTION_CUES = [
  'という', 'といった', 'と言う', 'との', 'とは', 'とする説', '誤り', '間違', '誤解', '撤回', '訂正',
  '取り消', '取消', '解除', 'ではない', 'でない', 'じゃない', 'ではなく', '嘘',
] as const;

/**
 * Excerpt of the first prohibition in `sentence`, or null when the sentence must not be restored.
 *
 * - Object: the excerpt starts at the clause holding the marker and extends backward across soft
 *   delimiters (`、，・`) while the previous phrase is empty before the marker or ends with a
 *   dangling particle and holds no permission, so `試料加熱を、測定前は禁止する` keeps `試料加熱を`.
 * - Retraction: when the text after the marker up to the next hard delimiter (soft delimiters are
 *   crossed) quotes, denies, or retracts the prohibition, the sentence is skipped
 *   (`試料加熱は禁止、という説明は誤りです`).
 * - The excerpt is windowed so the marker and the words right before it fit the pin's limit.
 */
function prohibitionExcerpt(sentence: string): string | null {
  let markerStart = -1;
  let markerEnd = -1;
  for (const marker of WM_V21_PROHIBITION_MARKERS) {
    const index = sentence.indexOf(marker);
    if (index < 0) continue;
    if (markerStart < 0 || index < markerStart || (index === markerStart && index + marker.length > markerEnd)) {
      markerStart = index;
      markerEnd = index + marker.length;
    }
  }
  if (markerStart < 0) return null;
  const delimiters = clauseDelimiterSpans(sentence);
  const isSoft = (d: { start: number; end: number }) => WM_V21_SOFT_CLAUSE_DELIMITER.test(sentence.slice(d.start, d.end));

  // Retraction check: scan to the next hard delimiter, crossing soft ones.
  const hardAfter = delimiters.find((d) => d.start >= markerEnd && !isSoft(d));
  const tail = sentence.slice(markerEnd, hardAfter ? hardAfter.start : sentence.length);
  if (WM_V21_PROHIBITION_RETRACTION_CUES.some((cue) => tail.includes(cue))) return null;

  const before = delimiters.filter((d) => d.end <= markerStart);
  let index = before.length - 1;
  let clauseStart = index >= 0 ? before[index].end : 0;
  while (index >= 0) {
    const delimiter = before[index];
    if (!isSoft(delimiter)) break;
    const current = sentence.slice(clauseStart, markerStart).trim();
    const previousStart = index > 0 ? before[index - 1].end : 0;
    const previous = sentence.slice(previousStart, delimiter.start).trim();
    const opensClause = current.length === 0;
    const dangling = WM_V21_DANGLING_ARGUMENT.test(previous);
    if (!opensClause && !dangling) break;
    if (WM_V21_SOURCE_PERMISSION_MARKERS.some((marker) => previous.includes(marker))) break;
    if (WM_V21_PROHIBITION_MARKERS.some((marker) => previous.includes(marker))) break;
    clauseStart = previousStart;
    index -= 1;
    if (!dangling) break;
  }
  const after = delimiters.find((d) => d.start >= markerEnd);
  const clauseEnd = after ? after.start : sentence.length;
  return windowExcerpt(sentence, clauseStart, clauseEnd, markerStart, markerEnd);
}

/**
 * Excerpt of the clause holding the first structural ID. The caller passes only sentences that hold
 * no prohibition marker, so a skipped prohibition is never restored through its ID.
 */
function structuralIdExcerpt(sentence: string): string | null {
  const aligned = alignGroundingText(sentence);
  const match = new RegExp(WM_V21_ID_PATTERN.source, WM_V21_ID_PATTERN.flags.replace('g', '')).exec(aligned);
  if (!match) return null;
  const idStart = match.index;
  const idEnd = idStart + match[0].length;
  const delimiters = clauseDelimiterSpans(sentence);
  const before = delimiters.filter((d) => d.end <= idStart);
  const clauseStart = before.length > 0 ? before[before.length - 1].end : 0;
  const after = delimiters.find((d) => d.start >= idEnd);
  const clauseEnd = after ? after.start : sentence.length;
  const fits = [...sentence.slice(clauseStart, clauseEnd)].length <= WM_V21_EXTRACTIVE_MAX_CHARS;
  // A long ID clause keeps the ID and the text after it rather than an unrelated prefix.
  return windowExcerpt(sentence, fits ? clauseStart : idStart, clauseEnd, idStart, idEnd);
}

function isPersistableGroundingText(text: string): boolean {
  return text.length > 0 && !containsJudgmentFrameCredential(text) && !AUDIT_LINE_STRIP_PREFIX.test(text);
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
  const p4Source = normalizeP4Text(groundingText);
  const sourceNumbers = new Set(extractGroundingNumbers(groundingText));
  const sourceBoundaryKeys = new Set(extractBoundarySpans(groundingText).map((span) => span.key));
  const sourceIds = new Set(extractGroundingIds(groundingText));
  const sourceHasProhibition = WM_V21_PROHIBITION_MARKERS.some((marker) => normalizedSource.includes(marker));
  const sourceHasUnverifiedCue = WM_V21_UNVERIFIED_CUES.some((cue) => normalizedSource.includes(cue));

  const findings: SessionWorldModelSanitizationFinding[] = [];
  const notes: string[] = [];
  let invariantQuarantined = false;

  const record = (
    rule: SessionWorldModelSanitizationRuleV21,
    bucket: SessionWorldModelSanitizationBucketV21,
    action: SessionWorldModelSanitizationActionV21,
    note?: string,
  ): void => {
    findings.push({ rule, bucket, action, reason: WM_V21_SANITIZATION_REASONS[rule] });
    if (note && !notes.includes(note)) notes.push(note);
  };

  const processBucket = (
    bucket: SessionWorldModelSanitizationBucketV21,
    items: readonly string[],
  ): string[] => {
    const strictGrounding = bucket === 'invariant_constraints'
      || bucket === 'confirmed_edges'
      || bucket === 'superseded_edges';
    const assertive = bucket === 'invariant_constraints' || bucket === 'confirmed_edges';
    const cleaned: string[] = [];
    for (const raw of items) {
      if (typeof raw !== 'string' || raw.trim().length === 0) continue;
      let item = raw;
      let normalizedItem = normalizeGroundingText(item);
      const quarantine = (
        rule: SessionWorldModelSanitizationRuleV21,
        action: SessionWorldModelSanitizationActionV21,
        note: string | undefined,
      ): void => {
        record(rule, bucket, action, note);
        if (bucket === 'invariant_constraints') invariantQuarantined = true;
      };

      if (assertive && hasPolarityFlip(normalizeP4Text(item), sourceHasProhibition, p4Source)) {
        quarantine('P4_polarity_flip', 'quarantined_and_fallback', WM_V21_QUARANTINE_NOTES.P4_polarity_flip);
        continue;
      }

      if (strictGrounding) {
        if (extractGroundingIds(item).some((id) => !sourceIds.has(id))) {
          quarantine('P1_ungrounded_id', 'quarantined', WM_V21_QUARANTINE_NOTES.P1_ungrounded_id);
          continue;
        }
        if (extractGroundingNumbers(item).some((n) => !sourceNumbers.has(n))) {
          quarantine('P1_ungrounded_number', 'quarantined', WM_V21_QUARANTINE_NOTES.P1_ungrounded_number);
          continue;
        }
      }

      const drifted = driftedBoundarySpans(item, sourceBoundaryKeys);
      if (drifted.length > 0) {
        if (bucket === 'confirmed_edges') {
          quarantine('P2_boundary_drift', 'rewritten_or_quarantined', WM_V21_QUARANTINE_NOTES.P2_boundary_drift);
          continue;
        }
        record('P2_boundary_drift', bucket, 'rewritten_or_quarantined');
        item = rewriteDriftedBoundaries(item, drifted);
        normalizedItem = normalizeGroundingText(item);
      }

      if (
        assertive
        && sourceHasUnverifiedCue
        && WM_V21_CERTAINTY_WORDS.some((word) => normalizedItem.includes(word) && !normalizedSource.includes(word))
      ) {
        quarantine(
          'P3_epistemic_escalation',
          'demoted_to_open_edges',
          WM_V21_QUARANTINE_NOTES.P3_epistemic_escalation,
        );
        continue;
      }

      const ungroundedAttributions = WM_V21_ATTRIBUTION_TERMS.filter(
        (term) => normalizedItem.includes(term) && !normalizedSource.includes(term),
      );
      if (ungroundedAttributions.length > 0) {
        record('P3_ungrounded_attribution', bucket, 'stripped_attribution');
        let stripped = item;
        for (const term of ungroundedAttributions) stripped = stripped.split(term).join('');
        item = stripped.replace(/の真因/gu, `の真因${WM_V21_ATTRIBUTION_PLACEHOLDER}`);
      }

      cleaned.push(item);
    }
    return cleaned;
  };

  let invariantConstraints = processBucket('invariant_constraints', candidate.invariant_constraints ?? []);
  const confirmedEdges = processBucket('confirmed_edges', candidate.confirmed_edges ?? []);
  const supersededEdges = processBucket('superseded_edges', candidate.superseded_edges ?? []);
  let openEdges = processBucket('open_edges', candidate.open_edges ?? []);
  const rejectedFalsePremises = processBucket('rejected_false_premises', candidate.rejected_false_premises ?? []);

  if (invariantConstraints.length === 0) {
    const previousInvariants = isStringArray(previousVerifiedState?.invariant_constraints)
      ? previousVerifiedState.invariant_constraints.filter((item) => item.trim().length > 0)
      : [];
    if (previousInvariants.length > 0) {
      invariantConstraints = [...previousInvariants];
      record('P4_restore_previous_invariant', 'invariant_constraints', 'restored');
    } else if (invariantQuarantined) {
      // Extractive fallback reads the current event only; it never resurrects candidate text.
      // Lines are split on CRLF / CR / LF and 。 before any whitespace normalization. A sentence
      // with a prohibition always wins over a sentence that only has a structural ID, and the
      // excerpt is cut around the prohibition so that its object and predicate both survive the
      // pin's invariant length limit.
      const sentences = (typeof sourceCorpus === 'string' ? sourceCorpus : '')
        .split(/\r\n?|\n|。/u)
        .map((sentence) => normalizeGroundingText(sentence))
        .filter((sentence) => (
          sentence.length > 0
          && !hasPolarityFlip(normalizeP4Text(sentence), true, p4Source)
          && isPersistableGroundingText(sentence)
        ));
      const usable = (excerpt: string | null): excerpt is string => (
        excerpt !== null
        && excerpt.length > 0
        && !hasPolarityFlip(normalizeP4Text(excerpt), true, p4Source)
        && isPersistableGroundingText(excerpt)
      );
      let excerpt: string | null = null;
      for (const sentence of sentences) {
        const candidateExcerpt = prohibitionExcerpt(sentence);
        if (usable(candidateExcerpt)) {
          excerpt = candidateExcerpt;
          break;
        }
      }
      if (excerpt === null) {
        // The ID path is only for sentences without a prohibition. A sentence whose prohibition was
        // skipped (retracted, denied, or too long to window) must not be restored through its ID.
        for (const sentence of sentences) {
          if (WM_V21_PROHIBITION_MARKERS.some((marker) => sentence.includes(marker))) continue;
          const candidateExcerpt = structuralIdExcerpt(sentence);
          if (usable(candidateExcerpt)) {
            excerpt = candidateExcerpt;
            break;
          }
        }
      }
      if (excerpt !== null) {
        invariantConstraints = [`${WM_V21_EXTRACTIVE_PREFIX}${excerpt}`];
        record('P4_extractive_fallback', 'invariant_constraints', 'restored_extractive');
      }
    }
  }

  // Notes are appended after the existing open_edges and never displace them. The pin's
  // 4-item display limit is a rendering rule only; it is not applied to the persisted state.
  if (notes.length > 0) {
    const appended = notes.slice(0, WM_V21_MAX_QUARANTINE_NOTES);
    openEdges = [...openEdges.filter((edge) => !appended.includes(edge)), ...appended];
  }

  const poisonedItemCount = findings.filter(
    (finding) => finding.rule !== 'P4_restore_previous_invariant' && finding.rule !== 'P4_extractive_fallback',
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
