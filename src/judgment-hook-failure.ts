/**
 * Hook failure and turn instruction ports for the Judgment Host.
 *
 * By default a failing hook blocks the turn (UserPromptSubmit, PreToolUse,
 * PostToolUse, a first Stop) or exits non-zero (a Stop that is already a
 * continuation). An organization host may decide that, for some failures, the
 * person's turn should go on without Brainbase instead:
 *
 * - `hookFailure.decide` answers `block` (the default) or `continue` for one
 *   failure. It sees only the hook name and a fixed `judgment_*` reason code,
 *   never the raw error. A failing port means `block`.
 * - On `continue` at UserPromptSubmit the Host writes a start-failure
 *   diagnostic for the turn and returns a warning. For the rest of that turn,
 *   PreToolUse returns the non-denying warning, PostToolUse records nothing,
 *   and Stop returns a warning without a final receipt: there is no episode to
 *   finalize, and the turn never claims a judgment it did not make.
 * - On `continue` at any other hook the Host returns a warning.
 *
 * `turnContext.instructions` adds an organization instruction block to the
 * UserPromptSubmit context after the Host's own lines. A failure fails the
 * hook (and then `hookFailure` decides).
 */
import type { JudgmentReceipt } from './judgment-host.js';

type MaybePromise<T> = T | PromiseLike<T>;

export type JudgmentHookFailureAction = 'block' | 'continue';

export interface JudgmentHookFailureContext {
  readonly hook_event_name: string;
  /** Fixed `judgment_*` code; never the raw error message. */
  readonly reason_code: string;
  readonly session_ref: string | null;
  readonly turn_id: string | null;
}

export interface JudgmentHookFailurePort {
  decide(context: JudgmentHookFailureContext): MaybePromise<JudgmentHookFailureAction | null>;
}

export interface JudgmentTurnContextInput {
  /** The agent's own session id. Not written to the journal. */
  readonly session_id: string;
  readonly session_ref: string;
  readonly turn_id: string;
  readonly cwd: string | null;
  readonly request: string;
  readonly receipt: JudgmentReceipt;
}

export interface JudgmentTurnContextPort {
  instructions(input: JudgmentTurnContextInput): MaybePromise<string | null>;
}

export interface JudgmentStartFailureDiagnostic {
  readonly schema_version: 'brainbase-judgment-start-failure-v1';
  readonly session_ref: string;
  readonly turn_id: string;
  readonly failed_at: string;
  readonly reason_code: string;
}

export const MAX_TURN_INSTRUCTIONS_LENGTH = 8000;
const REASON_CODE_PATTERN = /^judgment_[a-z0-9_]{1,80}/u;

/** The fixed reason code of a hook error; anything else is `judgment_hook_failed`. */
export function judgmentHookFailureReasonCode(error: unknown): string {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return REASON_CODE_PATTERN.exec(message)?.[0] ?? 'judgment_hook_failed';
}

/** Validates a `hookFailure` answer; anything but `continue` is `block`. */
export function normalizeJudgmentHookFailureAction(value: unknown): JudgmentHookFailureAction {
  return value === 'continue' ? 'continue' : 'block';
}

/** Validates a `turnContext` answer. Throws `judgment_turn_context_invalid`. */
export function normalizeJudgmentTurnInstructions(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > MAX_TURN_INSTRUCTIONS_LENGTH) throw new Error('judgment_turn_context_invalid');
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function judgmentHookContinueWarning(hookEventName: string, reasonCode: string): string {
  return hookEventName === 'UserPromptSubmit'
    ? `⚠️ Brainbase判断Hostを開始できませんでした（${reasonCode}）。このターンはBrainbaseの判断なしで続けます。`
    : `⚠️ Brainbase判断Hostの${hookEventName}が失敗しました（${reasonCode}）。このターンはそのまま続けます。`;
}

export const JUDGMENT_START_FAILED_STOP_WARNING = '⚠️ このターンはBrainbase判断Hostを開始できなかったため、判断の記録と確定をしていません。';
