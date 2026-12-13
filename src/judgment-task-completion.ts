/**
 * Task completion port for the Judgment Host Stop hook.
 *
 * An organization host may know that the current turn works on a Task with a
 * completion contract (for example, a Task store with readback). It injects
 * this port to tell the Host whether that completion was verified. The Host
 * itself owns the Stop transition:
 *
 * - No port (the default): the Stop hook behaves exactly as before.
 * - The port returns `null`, or a result that is not required or is verified:
 *   the Host finalizes as usual.
 * - The port reports a required completion that is not verified: the Host
 *   sends the answer back once per turn with the repair instruction.
 * - It is still not verified on the next Stop: the Host finalizes, never
 *   blocks again, and adds a visible warning. It never records the Task as
 *   completed.
 * - The port throws or returns a malformed result: the Stop hook fails loudly.
 *
 * The port reads only the snapshot the Host gives it. It is never handed the
 * Stop payload, so a model cannot declare its own completion.
 */
import type { JudgmentToolEvent } from './judgment-host.js';
import type { JudgmentOrganizationToolEvent } from './judgment-tool-events.js';

type MaybePromise<T> = T | PromiseLike<T>;

export interface JudgmentTaskCompletionSnapshot {
  readonly session_ref: string;
  readonly turn_id: string;
  readonly episode_digest: string;
  readonly event_set_digest: string;
  readonly request: string;
  readonly project_code: string | null;
  readonly final_answer: string;
  readonly events: readonly JudgmentToolEvent[];
  /** Organization events recorded by the injected PostToolUse classifier. */
  readonly organization_events: readonly JudgmentOrganizationToolEvent[];
  /** True when the Host already sent this turn back once for Task completion. */
  readonly repair_requested: boolean;
}

export interface JudgmentTaskCompletionResult {
  /** The turn works on a Task whose completion must be verified. */
  readonly required: boolean;
  /** The completion was verified against the Task's own record. */
  readonly verified: boolean;
  /** Fixed reason code, e.g. `readback_unavailable`. */
  readonly reason: string;
  /** Opaque reference such as a digest. Never a raw Task id or URL. */
  readonly task_ref?: string;
  readonly unmet_criterion_ids: readonly string[];
  /** Instruction shown to the model when the Host sends the answer back. */
  readonly repair_instruction?: string;
  /** Leave the repair decision and warning to the configured Stop policies. */
  readonly repair?: 'policy';
}

export interface JudgmentTaskCompletionPort {
  evaluate(snapshot: JudgmentTaskCompletionSnapshot): MaybePromise<JudgmentTaskCompletionResult | null>;
}

const REASON_PATTERN = /^[a-z][a-z0-9_]{0,79}$/u;
const REF_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;
const MAX_UNMET_CRITERIA = 50;
const MAX_REPAIR_INSTRUCTION_LENGTH = 2000;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validates a port result. Throws `judgment_task_completion_invalid` on any malformed field. */
export function normalizeJudgmentTaskCompletionResult(value: unknown): JudgmentTaskCompletionResult | null {
  if (value === null || value === undefined) return null;
  const invalid = () => new Error('judgment_task_completion_invalid');
  if (!record(value)) throw invalid();
  const allowed = new Set(['required', 'verified', 'reason', 'task_ref', 'unmet_criterion_ids', 'repair_instruction', 'repair']);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw invalid();
  const { required, verified, reason, task_ref: taskRef, unmet_criterion_ids: unmet, repair_instruction: repair } = value;
  if (typeof required !== 'boolean' || typeof verified !== 'boolean') throw invalid();
  if (typeof reason !== 'string' || !REASON_PATTERN.test(reason)) throw invalid();
  if (taskRef !== undefined && (typeof taskRef !== 'string' || !REF_PATTERN.test(taskRef))) throw invalid();
  if (!Array.isArray(unmet) || unmet.length > MAX_UNMET_CRITERIA
    || !unmet.every((id) => typeof id === 'string' && REF_PATTERN.test(id))) throw invalid();
  if (value.repair !== undefined && value.repair !== 'policy') throw invalid();
  if (repair !== undefined && (typeof repair !== 'string' || repair.trim().length === 0
    || repair.length > MAX_REPAIR_INSTRUCTION_LENGTH)) throw invalid();
  return Object.freeze({
    required,
    verified,
    reason,
    ...(taskRef !== undefined ? { task_ref: taskRef } : {}),
    unmet_criterion_ids: Object.freeze([...unmet as string[]]),
    ...(value.repair === 'policy' ? { repair: 'policy' as const } : {}),
    ...(repair !== undefined ? { repair_instruction: repair } : {})
  });
}

export function judgmentTaskCompletionUnverified(result: JudgmentTaskCompletionResult | null): boolean {
  return result !== null && result.required && !result.verified;
}

export function judgmentTaskCompletionMessage(result: JudgmentTaskCompletionResult): string {
  const unmet = result.unmet_criterion_ids.length > 0 ? `未達条件ID: ${result.unmet_criterion_ids.join(', ')}。` : '';
  const instruction = result.repair_instruction ?? 'Taskの終了条件を正本で確認し、未達の条件を満たしてから回答を終える';
  return `Taskの終了条件を確認できていません（${result.reason}）。${instruction}。${unmet}説明更新・テスト・自己完了で代替しない。`;
}

export function judgmentTaskCompletionWarning(result: JudgmentTaskCompletionResult): string {
  return `⚠️ Task完了未確認（${result.reason}）: 差し戻し後も終了条件を確認できませんでした。このturnをTask完了として扱いません。`;
}
