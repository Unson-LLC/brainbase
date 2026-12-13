/**
 * Stop policy chain port for the Judgment Host.
 *
 * An organization host may have its own reasons to send a final answer back
 * to the model before the turn is finalized: an unanswered knowledge lookup,
 * an unnecessary question to the person, missing evidence it requires. It
 * injects those checks as an ordered list of policies. The Host owns the
 * Stop transition:
 *
 * - No policies (the default): the Stop hook behaves exactly as before.
 * - Policies run in order after the Host's own checks. The first policy that
 *   asks to continue sends the answer back, and the Host keeps one marker per
 *   send-back, so a policy sends one turn back at most `max_send_backs` times
 *   (default 1, at most 16).
 * - A policy that asks to continue after its last send-back cannot block. With
 *   the default limit of 1, a Stop that is already a continuation
 *   (`stop_hook_active`) cannot block either. Its reason is shown as a warning
 *   on the final receipt and the chain goes on.
 * - A `note` decision never blocks. An explicit `audit_degraded` note
 *   is persisted with the final receipt and shown on replay.
 * - A policy that throws, or returns a malformed decision, fails the Stop hook
 *   loudly with no final receipt.
 *
 * Policies read only the snapshot the Host gives them, never the Stop payload.
 */
import type { JudgmentReceipt, JudgmentToolEvent } from './judgment-host.js';
import type { JudgmentTaskCompletionResult } from './judgment-task-completion.js';
import type { JudgmentOrganizationToolEvent } from './judgment-tool-events.js';

type MaybePromise<T> = T | PromiseLike<T>;

export interface JudgmentStopPolicySnapshot {
  readonly session_ref: string;
  readonly turn_id: string;
  readonly episode_digest: string;
  readonly event_set_digest: string;
  readonly request: string;
  readonly project_code: string | null;
  readonly selected_dag_ids: readonly string[];
  readonly final_answer: string;
  readonly events: readonly JudgmentToolEvent[];
  /** Organization events recorded by the injected PostToolUse classifier. */
  readonly organization_events: readonly JudgmentOrganizationToolEvent[];
  /** The verified shape of the Task completion check for this Stop. */
  readonly task_completion: JudgmentTaskCompletionResult | null;
  /** Policy ids that already sent this turn back at least once. */
  readonly sent_back: readonly string[];
  /** How many times each policy in `sent_back` sent this turn back. */
  readonly sent_back_counts: Readonly<Record<string, number>>;
  /** True when this Stop is already a continuation of a block. */
  readonly continuation: boolean;
  /** The turn's adoption receipt, as frozen at UserPromptSubmit. */
  readonly receipt: JudgmentReceipt;
  /**
   * True when the agent reports that the person interrupted or cancelled the
   * turn (`is_interrupt`, or a cancelled `stop_reason`).
   */
  readonly interrupted: boolean;
}

export type JudgmentStopPolicyDecision =
  | { readonly action: 'continue'; readonly reason: string }
  | { readonly action: 'note'; readonly message: string; readonly audit_degraded?: true };

export interface JudgmentStopPolicy {
  /** Stable id, `[a-z][a-z0-9_]{1,39}`, unique within the chain. */
  readonly id: string;
  /**
   * How many times this policy may send one turn back, an integer from 1 to
   * 16. Defaults to 1. Above 1, `stop_hook_active` does not end the policy's
   * send-backs; only its own count does.
   */
  readonly max_send_backs?: number;
  evaluate(snapshot: JudgmentStopPolicySnapshot): MaybePromise<JudgmentStopPolicyDecision | null>;
}

const POLICY_ID_PATTERN = /^[a-z][a-z0-9_]{1,39}$/u;
export const MAX_STOP_POLICY_SEND_BACKS = 16;
const CANCELLED_STOP_REASONS = new Set(['cancelled', 'canceled', 'user_cancelled', 'user-canceled', 'user_canceled', 'user-cancelled']);

/** Whether the Stop payload reports an interrupted or cancelled turn. */
export function judgmentStopInterrupted(payload: Record<string, unknown>): boolean {
  if (payload.is_interrupt === true || payload.isInterrupt === true) return true;
  const reason = payload.stop_reason ?? payload.stopReason;
  return typeof reason === 'string' && CANCELLED_STOP_REASONS.has(reason.trim().toLowerCase());
}

export function judgmentStopPolicyLimit(policy: JudgmentStopPolicy): number {
  return policy.max_send_backs ?? 1;
}
const MAX_TEXT_LENGTH = 4000;

function boundedText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT_LENGTH;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validates the configured chain. Throws `judgment_stop_policy_config_invalid`. */
export function assertJudgmentStopPolicies(policies: unknown): readonly JudgmentStopPolicy[] {
  const invalid = () => new TypeError('judgment_stop_policy_config_invalid');
  if (!Array.isArray(policies)) throw invalid();
  const ids = new Set<string>();
  for (const policy of policies) {
    if (!record(policy) || typeof policy.id !== 'string' || !POLICY_ID_PATTERN.test(policy.id)
      || typeof policy.evaluate !== 'function' || ids.has(policy.id)) throw invalid();
    if (policy.max_send_backs !== undefined && (!Number.isInteger(policy.max_send_backs)
      || (policy.max_send_backs as number) < 1 || (policy.max_send_backs as number) > MAX_STOP_POLICY_SEND_BACKS)) throw invalid();
    ids.add(policy.id);
  }
  return policies as readonly JudgmentStopPolicy[];
}

/** Validates one decision. Throws `judgment_stop_policy_invalid`. */
export function normalizeJudgmentStopPolicyDecision(value: unknown): JudgmentStopPolicyDecision | null {
  if (value === null || value === undefined) return null;
  const invalid = () => new Error('judgment_stop_policy_invalid');
  if (!record(value)) throw invalid();
  const keys = Object.keys(value);
  if (value.action === 'continue') {
    if (keys.length !== 2 || !boundedText(value.reason)) throw invalid();
    return Object.freeze({ action: 'continue', reason: value.reason });
  }
  if (value.action === 'note') {
    if (!boundedText(value.message) || keys.some((key) => !['action', 'message', 'audit_degraded'].includes(key))
      || ('audit_degraded' in value && value.audit_degraded !== true)) throw invalid();
    return Object.freeze({
      action: 'note',
      message: value.message,
      ...(value.audit_degraded === true ? { audit_degraded: true as const } : {})
    });
  }
  throw invalid();
}

export function judgmentStopPolicyExhaustedWarning(policyId: string, reason: string): string {
  return `⚠️ Stop方針（${policyId}）: 差し戻し後も条件を満たしていません。${reason}`;
}
