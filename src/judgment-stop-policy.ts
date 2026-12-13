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
 *   asks to continue sends the answer back, and the Host keeps a marker so
 *   that policy sends one turn back at most once.
 * - A policy that asks to continue again after its send-back, or while Stop is
 *   already a continuation (`stop_hook_active`), cannot block. Its reason is
 *   shown as a warning on the final receipt and the chain goes on.
 * - A `note` decision never blocks; it is shown on the final receipt.
 * - A policy that throws, or returns a malformed decision, fails the Stop hook
 *   loudly with no final receipt.
 *
 * Policies read only the snapshot the Host gives them, never the Stop payload.
 */
import type { JudgmentToolEvent } from './judgment-host.js';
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
  /** Policy ids that already sent this turn back once. */
  readonly sent_back: readonly string[];
  /** True when this Stop is already a continuation of a block. */
  readonly continuation: boolean;
}

export type JudgmentStopPolicyDecision =
  | { readonly action: 'continue'; readonly reason: string }
  | { readonly action: 'note'; readonly message: string };

export interface JudgmentStopPolicy {
  /** Stable id, `[a-z][a-z0-9_]{1,39}`, unique within the chain. */
  readonly id: string;
  evaluate(snapshot: JudgmentStopPolicySnapshot): MaybePromise<JudgmentStopPolicyDecision | null>;
}

const POLICY_ID_PATTERN = /^[a-z][a-z0-9_]{1,39}$/u;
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
    if (keys.length !== 2 || !boundedText(value.message)) throw invalid();
    return Object.freeze({ action: 'note', message: value.message });
  }
  throw invalid();
}

export function judgmentStopPolicyExhaustedWarning(policyId: string, reason: string): string {
  return `⚠️ Stop方針（${policyId}）: 差し戻し後も条件を満たしていません。${reason}`;
}
