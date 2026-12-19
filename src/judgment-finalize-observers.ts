/**
 * After-finalize observers and hook telemetry for the Judgment Host.
 *
 * Finalize observers extend the existing `knowledgeEventSink`: the sink queues
 * the knowledge event inside finalization, and observers run afterwards, once
 * the final receipt is written, for organization follow-ups such as a relay,
 * starting a queue sender, or a notice to the person.
 *
 * - No observers (the default): Stop behaves exactly as before.
 * - Observers run in order after a final receipt exists, never after a block.
 *   A Stop that replays an existing final runs them again with the same
 *   `final_digest`, so an observer must be idempotent by that digest.
 * - An observer cannot undo or change the final receipt. When it throws or
 *   returns a malformed result, the Host shows a fixed warning naming the
 *   observer and goes on: failing Stop after the final is written would only
 *   repeat finalization.
 *
 * Hook telemetry is a fail-open callback. It receives fixed stage names and
 * reason codes only, never prompt, answer, tool or credential values.
 */
import type { JudgmentFinalReceipt, JudgmentToolEvent } from './judgment-host.js';
import type { JudgmentOrganizationToolEvent } from './judgment-tool-events.js';

type MaybePromise<T> = T | PromiseLike<T>;

export interface JudgmentFinalizeObserverContext {
  readonly session_ref: string;
  /** The agent's own session id and working directory. Never written to the journal. */
  readonly session_id: string;
  readonly cwd: string | null;
  readonly turn_id: string;
  readonly final: JudgmentFinalReceipt;
  readonly request: string;
  readonly project_code: string | null;
  readonly final_answer: string;
  readonly events: readonly JudgmentToolEvent[];
  readonly organization_events: readonly JudgmentOrganizationToolEvent[];
}

export interface JudgmentFinalizeObserverResult {
  /** One line shown to the person with the final receipt. */
  readonly notice?: string;
}

export interface JudgmentFinalizeObserver {
  /** Stable id, `[a-z][a-z0-9_]{1,39}`, unique within the list. */
  readonly id: string;
  observe(context: JudgmentFinalizeObserverContext): MaybePromise<JudgmentFinalizeObserverResult | null | void>;
}

export type JudgmentHookTelemetryStage = 'arrived' | 'completed' | 'blocked' | 'failed';

export interface JudgmentHookTelemetryEvent {
  readonly schema_version: 'brainbase-judgment-hook-telemetry-v1';
  readonly hook_event_name: string;
  readonly stage: JudgmentHookTelemetryStage;
  readonly turn_id: string | null;
  /** Fixed `judgment_*` code for a failure, the block kind for a block, otherwise null. */
  readonly reason_code: string | null;
}

const OBSERVER_ID_PATTERN = /^[a-z][a-z0-9_]{1,39}$/u;
const SAFE_REASON_PATTERN = /^judgment_[a-z0-9_]{1,80}$/u;
const SAFE_BLOCK_KIND_PATTERN = /^[a-z][a-z0-9_]{1,40}$/u;
const KNOWN_HOOK_EVENTS = new Set(['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Stop']);
const MAX_NOTICE_LENGTH = 1000;

/** Validates the configured list. Throws `judgment_finalize_observer_config_invalid`. */
export function assertJudgmentFinalizeObservers(observers: unknown): readonly JudgmentFinalizeObserver[] {
  const invalid = () => new TypeError('judgment_finalize_observer_config_invalid');
  if (!Array.isArray(observers)) throw invalid();
  const ids = new Set<string>();
  for (const observer of observers) {
    if (observer === null || typeof observer !== 'object' || typeof observer.id !== 'string'
      || !OBSERVER_ID_PATTERN.test(observer.id) || typeof observer.observe !== 'function' || ids.has(observer.id)) {
      throw invalid();
    }
    ids.add(observer.id);
  }
  return observers as readonly JudgmentFinalizeObserver[];
}

/** Returns the notice, `null` for no notice, or throws `judgment_finalize_observer_invalid`. */
export function normalizeJudgmentFinalizeObserverResult(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const invalid = () => new Error('judgment_finalize_observer_invalid');
  if (typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const keys = Object.keys(value);
  if (keys.some((key) => key !== 'notice')) throw invalid();
  const notice = (value as { notice?: unknown }).notice;
  if (notice === undefined) return null;
  if (typeof notice !== 'string' || notice.trim().length === 0 || notice.length > MAX_NOTICE_LENGTH || /[\r\n]/u.test(notice)) {
    throw invalid();
  }
  return notice;
}

export function judgmentFinalizeObserverFailureNotice(observerId: string): string {
  return `⚠️ finalize後処理（${observerId}）に失敗しました。判断の記録は完了しています。`;
}

export function judgmentHookTelemetryEvent(input: {
  hookEventName: unknown;
  stage: JudgmentHookTelemetryStage;
  turnId: unknown;
  reason?: unknown;
}): JudgmentHookTelemetryEvent {
  const hookEventName = typeof input.hookEventName === 'string' && KNOWN_HOOK_EVENTS.has(input.hookEventName)
    ? input.hookEventName : 'unknown';
  let reasonCode: string | null = null;
  if (input.stage === 'failed') {
    const message = input.reason instanceof Error ? input.reason.message : input.reason;
    reasonCode = typeof message === 'string' && SAFE_REASON_PATTERN.test(message) ? message : 'judgment_unknown_failure';
  } else if (input.stage === 'blocked') {
    reasonCode = typeof input.reason === 'string' && SAFE_BLOCK_KIND_PATTERN.test(input.reason) ? input.reason : 'unspecified';
  }
  return Object.freeze({
    schema_version: 'brainbase-judgment-hook-telemetry-v1',
    hook_event_name: hookEventName,
    stage: input.stage,
    turn_id: typeof input.turnId === 'string' && input.turnId.trim().length > 0 ? input.turnId.trim() : null,
    reason_code: reasonCode
  });
}
