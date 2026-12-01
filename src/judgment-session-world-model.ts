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
  return persistValidatedSessionMiniWorldModel(journalRootDir, sessionRef, validated, options);
}

async function persistValidatedSessionMiniWorldModel(
  journalRootDir: string,
  sessionRef: string,
  validated: SessionMiniWorldModelV2,
  options: {
    readonly lockMaxAttempts?: number;
    readonly lockRetryDelayMs?: number;
  },
): Promise<SessionWorldModelWriteResult> {
  if (!isSafeSessionRef(sessionRef) || validated.session_ref !== sessionRef) {
    return { written: false, reason: 'session_ref_mismatch' };
  }

  const { directory, filePath, lockPath } = sessionWorldModelPaths(journalRootDir, sessionRef);
  return withSessionWorldModelLock(
    lockPath,
    () => {
      const existing = readSessionMiniWorldModelV2(journalRootDir, sessionRef);
      if (existing !== null && existing.turn_sequence >= validated.turn_sequence) {
        return { written: false, reason: 'stale_turn_sequence' as const };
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
 * `writeGroundedSessionMiniWorldModelV21` is the persistence entry for updater candidates:
 * it sanitizes first and only then calls `writeSessionMiniWorldModelV2`. If grounding
 * cannot be completed, it skips the write and never persists the unsanitized candidate.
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
const WM_V21_EXTRACTIVE_MAX_CHARS = 110;
const WM_V21_EXTRACTIVE_PREFIX = '[原典抜粋復元] ';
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
const WM_V21_NUMBER_SOURCE = String.raw`\d+(?:,\d{3})*(?:\.\d+)?`;
const WM_V21_NUMBER_PATTERN = new RegExp(String.raw`(?<![A-Za-z0-9_.,])(${WM_V21_NUMBER_SOURCE})`, 'gu');
const WM_V21_ID_PATTERN =
  /(?:PR\s*#\d+|Item\s*#\d+|(?:METRIC|ACL|EVAL|ARCHIVE)-[A-Z0-9-]+|WM-?\d{3}|wm_\d{3}|(?:jmo|ref|eval)_[A-Za-z0-9-]+)/gu;
/** `<number><unit?><word comparator>`, e.g. `95%割れ`, `4GB以上`, `66文字超え`. */
const WM_V21_BOUNDARY_SUFFIX_PATTERN = new RegExp(
  String.raw`(?<![A-Za-z0-9_.,])(${WM_V21_NUMBER_SOURCE})\s*(${WM_V21_UNIT_ALTERNATION})?\s*(割れ|未満|以下|超え|超|以上)`,
  'gu',
);
/** `<symbol comparator><number><unit?>`, e.g. `< 95%`, `>= 4GB`. */
const WM_V21_BOUNDARY_PREFIX_PATTERN = new RegExp(
  String.raw`(<=|>=|≦|≧|≤|≥|<|>)\s*(${WM_V21_NUMBER_SOURCE})\s*(${WM_V21_UNIT_ALTERNATION})?`,
  'gu',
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
const WM_V21_PERMISSION_NEGATIONS = ['禁止', '不可', 'しない', 'しないこと', '否定', '拒否', 'ではない'] as const;
const WM_V21_PERMISSION_TAIL_CHARS = 14;
const WM_V21_SCOPE_HEAD_CHARS = 3;

function normalizeGroundingText(text: string): string {
  if (!text) return '';
  return text
    .replace(/[０-９％．／＃：（）＜＞＝＋－]/gu, (ch) => WM_V21_FULLWIDTH_MAP[ch] ?? ch)
    .replace(/\s+/gu, ' ')
    .trim();
}

/** Canonical numeric token: comma separators and trailing zeros are formatting only (`1,000` = `1000`, `80.0` = `80`). */
function canonicalNumber(raw: string): string {
  const value = Number(raw.replace(/,/gu, ''));
  return Number.isFinite(value) ? String(value) : raw;
}

function canonicalUnit(raw: string | undefined): string {
  if (!raw) return '';
  return WM_V21_UNIT_ALIASES[raw] ?? raw;
}

/** Structural IDs are compared as whole IDs by P1, so digits inside them never count as numbers. */
function withoutStructuralIds(normalized: string): string {
  return normalized.replace(WM_V21_ID_PATTERN, ' ');
}

function extractGroundingNumbers(normalized: string): string[] {
  return [...withoutStructuralIds(normalized).matchAll(WM_V21_NUMBER_PATTERN)].map((m) => canonicalNumber(m[1]));
}

function extractGroundingIds(normalized: string): string[] {
  return [...new Set([...normalized.matchAll(WM_V21_ID_PATTERN)].map((m) => m[0].replace(/\s+/gu, '')))];
}

interface BoundarySpan {
  readonly start: number;
  readonly end: number;
  readonly key: string;
  readonly number: string;
  readonly unit: string;
}

/** Boundary expressions as `(number, unit, comparator class)` tokens with their spans. */
function extractBoundarySpans(normalized: string): BoundarySpan[] {
  const text = withoutStructuralIds(normalized);
  const spans: BoundarySpan[] = [];
  for (const m of text.matchAll(WM_V21_BOUNDARY_SUFFIX_PATTERN)) {
    const number = canonicalNumber(m[1]);
    const unit = canonicalUnit(m[2]);
    spans.push({
      start: m.index,
      end: m.index + m[0].length,
      key: `${number}|${unit}|${WM_V21_COMPARATOR_CLASS[m[3]]}`,
      number: m[1],
      unit: m[2] ?? '',
    });
  }
  for (const m of text.matchAll(WM_V21_BOUNDARY_PREFIX_PATTERN)) {
    const number = canonicalNumber(m[2]);
    const unit = canonicalUnit(m[3]);
    spans.push({
      start: m.index,
      end: m.index + m[0].length,
      key: `${number}|${unit}|${WM_V21_COMPARATOR_CLASS[m[1]]}`,
      number: m[2],
      unit: m[3] ?? '',
    });
  }
  return spans.sort((left, right) => left.start - right.start);
}

function driftedBoundarySpans(normalizedItem: string, sourceBoundaryKeys: ReadonlySet<string>): BoundarySpan[] {
  return extractBoundarySpans(normalizedItem).filter((span) => !sourceBoundaryKeys.has(span.key));
}

/** Replaces only the drifted boundary expressions; grounded ones keep their original comparator. */
function rewriteDriftedBoundaries(normalizedItem: string, drifted: readonly BoundarySpan[]): string {
  let out = '';
  let cursor = 0;
  for (const span of drifted) {
    if (span.start < cursor) continue;
    out += `${normalizedItem.slice(cursor, span.start)}${span.number}${span.unit}${WM_V21_BOUNDARY_PLACEHOLDER}`;
    cursor = span.end;
  }
  return `${out}${normalizedItem.slice(cursor)}`;
}

function hasPolarityFlip(normalizedItem: string, sourceHasProhibition: boolean): boolean {
  if (!sourceHasProhibition) return false;
  const itemKeepsProhibition = WM_V21_PROHIBITION_MARKERS.some((marker) => normalizedItem.includes(marker));
  for (const permission of WM_V21_PERMISSION_MARKERS) {
    const index = normalizedItem.indexOf(permission);
    if (index === -1) continue;
    const tail = normalizedItem.slice(index, index + permission.length + WM_V21_PERMISSION_TAIL_CHARS);
    if (WM_V21_PERMISSION_NEGATIONS.some((negation) => tail.includes(negation))) continue;
    // A scoped allowance that keeps the prohibition is a valid boundary, in either word order:
    // "開放可は共有45件のみ。全227件禁止" or "共有45件のみ開放可・個人130件は厳守".
    const head = normalizedItem.slice(Math.max(0, index - WM_V21_SCOPE_HEAD_CHARS), index);
    if (itemKeepsProhibition && (tail.includes('のみ') || head.includes('のみ'))) continue;
    return true;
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
  const sourceNumbers = new Set(extractGroundingNumbers(normalizedSource));
  const sourceBoundaryKeys = new Set(extractBoundarySpans(normalizedSource).map((span) => span.key));
  const sourceIds = new Set(extractGroundingIds(normalizedSource));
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

      if (assertive && hasPolarityFlip(normalizedItem, sourceHasProhibition)) {
        quarantine('P4_polarity_flip', 'quarantined_and_fallback', WM_V21_QUARANTINE_NOTES.P4_polarity_flip);
        continue;
      }

      if (strictGrounding) {
        if (extractGroundingIds(normalizedItem).some((id) => !sourceIds.has(id))) {
          quarantine('P1_ungrounded_id', 'quarantined', WM_V21_QUARANTINE_NOTES.P1_ungrounded_id);
          continue;
        }
        if (extractGroundingNumbers(normalizedItem).some((n) => !sourceNumbers.has(n))) {
          quarantine('P1_ungrounded_number', 'quarantined', WM_V21_QUARANTINE_NOTES.P1_ungrounded_number);
          continue;
        }
      }

      const drifted = driftedBoundarySpans(normalizedItem, sourceBoundaryKeys);
      if (drifted.length > 0) {
        if (bucket === 'confirmed_edges') {
          quarantine('P2_boundary_drift', 'rewritten_or_quarantined', WM_V21_QUARANTINE_NOTES.P2_boundary_drift);
          continue;
        }
        record('P2_boundary_drift', bucket, 'rewritten_or_quarantined');
        item = rewriteDriftedBoundaries(normalizedItem, drifted);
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
      // Split before whitespace normalization so that line breaks still separate sentences.
      const sentences = (typeof sourceCorpus === 'string' ? sourceCorpus : '')
        .split(/[。\n]/u)
        .map((sentence) => normalizeGroundingText(sentence))
        .filter(Boolean);
      const anchored = sentences.find((sentence) => (
        (WM_V21_PROHIBITION_MARKERS.some((marker) => sentence.includes(marker))
          || extractGroundingIds(sentence).length > 0)
        && !hasPolarityFlip(sentence, true)
        && isPersistableGroundingText(sentence)
      ));
      if (anchored) {
        const clipped = [...anchored].slice(0, WM_V21_EXTRACTIVE_MAX_CHARS).join('');
        invariantConstraints = [`${WM_V21_EXTRACTIVE_PREFIX}${clipped}`];
        record('P4_extractive_fallback', 'invariant_constraints', 'restored_extractive');
      }
    }
  }

  if (notes.length > 0) {
    const appended = notes.slice(0, WM_V21_MAX_QUARANTINE_NOTES).filter((note) => !openEdges.includes(note));
    openEdges = [
      ...openEdges.filter((edge) => !appended.includes(edge)).slice(0, Math.max(0, WM_V2_LIMITS.MAX_PIN_ITEMS - appended.length)),
      ...appended,
    ];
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
 * Order: validate -> bind to event -> sanitize (P1-P4) -> telemetry -> `writeSessionMiniWorldModelV2`.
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
  let sanitized: SanitizeSessionMiniWMV21Result;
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
    // Only a previous state persisted by this grounded writer counts as verified grounding.
    // Pre-v2.1 or raw-written states are ignored, so they neither ground numbers nor restore invariants.
    const previous = event.previous_state ? parseSessionMiniWorldModelV2(event.previous_state) : null;
    const previousVerifiedState = previous
      && previous.session_ref === event.session_ref
      && previous.grounding_sanitizer_version === SESSION_WM_GROUNDING_SANITIZER_VERSION_V21
      ? previous
      : null;
    const { grounding_sanitizer_version: _candidateMarker, ...unmarked } = validated;
    sanitized = sanitizeSessionMiniWorldModelV21(
      unmarked,
      buildSessionWorldModelSourceCorpusV21(event),
      previousVerifiedState,
    );
  } catch {
    return { written: false, reason: 'grounding_failed' };
  }

  if (options.onSanitizationTelemetry) {
    try {
      options.onSanitizationTelemetry(toSessionWorldModelSanitizationTelemetryV21(sanitized));
    } catch {
      // Telemetry is best-effort and must never block grounded persistence.
    }
  }

  const grounded = parseSessionMiniWorldModelV2({
    ...sanitized.state,
    grounding_sanitizer_version: SESSION_WM_GROUNDING_SANITIZER_VERSION_V21,
  });
  if (!grounded) return { written: false, reason: 'invalid_state' };
  if (!isSafeSessionRef(event.session_ref) || grounded.session_ref !== event.session_ref) {
    return { written: false, reason: 'session_ref_mismatch' };
  }
  return persistValidatedSessionMiniWorldModel(journalRootDir, event.session_ref, grounded, {
    lockMaxAttempts: options.lockMaxAttempts,
    lockRetryDelayMs: options.lockRetryDelayMs,
  });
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
