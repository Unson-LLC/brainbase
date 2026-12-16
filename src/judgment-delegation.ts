/**
 * Transcript, native tool completion and subagent ports for the Judgment Host.
 *
 * Agent hosts do not always deliver one hook per tool call. Codex can run an
 * MCP call inside an orchestration tool without a PostToolUse for the inner
 * call, a delegated child agent runs its own hooks, and a delegated or
 * automated turn carries its real request in the transcript instead of the
 * prompt. Reading those host-specific transcripts belongs to an organization
 * adapter. The Host owns only what it does with the answers:
 *
 * - `turnRequest`: the request text of a delegated or automated turn. Without
 *   the port, or when it answers `null`, the prompt is the request.
 * - `toolCompletions`: completed tool calls the agent never reported through
 *   PostToolUse. The Host records each one through the same path as an
 *   ordinary PostToolUse, before the reporting call, and never twice.
 * - `subagent`: binds a child agent's hooks to its parent's turn. A bound child
 *   cannot call the Host's control tools, its tool calls are kept as delegated
 *   evidence of the parent turn, and its Stop never finalizes the parent.
 *
 * Every port receives the transcript path only after the Host has checked it
 * is a file inside the configured transcript roots. A failing port, or a
 * malformed answer, fails the hook loudly, except at PreToolUse, where it
 * becomes the ordinary non-denying warning.
 */
import type { JudgmentHookPayload } from './judgment-host.js';

type MaybePromise<T> = T | PromiseLike<T>;

export interface JudgmentTranscriptContext {
  readonly hook_event_name: string;
  /** The agent's own session id. Not written to the journal. */
  readonly session_id: string;
  readonly session_ref: string;
  readonly turn_id: string;
  /** Canonical transcript path inside the configured roots, or `null`. */
  readonly transcript_path: string | null;
  readonly cwd: string | null;
}

export interface JudgmentTurnRequestPort {
  resolve(context: JudgmentTranscriptContext & { readonly prompt: string }): MaybePromise<string | null>;
}

export interface JudgmentToolCompletion {
  readonly tool_name: string;
  readonly tool_use_id: string;
  readonly tool_input: unknown;
  readonly tool_response: unknown;
  readonly failed: boolean;
}

export interface JudgmentToolCompletionContext extends JudgmentTranscriptContext {
  /** The tool call that reported this PostToolUse. */
  readonly current_tool_use_id: string;
  /** Tool call ids already recorded for the turn (Host and organization events). */
  readonly recorded_tool_use_ids: readonly string[];
}

export interface JudgmentToolCompletionPort {
  reconcile(context: JudgmentToolCompletionContext): MaybePromise<readonly JudgmentToolCompletion[] | null>;
}

export interface JudgmentSubagentBinding {
  /** The parent agent's session id and turn id. */
  readonly parent_session_id: string;
  readonly parent_turn_id: string;
  /** A stable, non-secret reference for the child thread. */
  readonly child_ref: string;
}

export interface JudgmentSubagentPort {
  bind(context: JudgmentTranscriptContext): MaybePromise<JudgmentSubagentBinding | null>;
}

const MAX_REQUEST_LENGTH = 64 * 1024;
const MAX_COMPLETIONS = 64;
const TOOL_NAME_PATTERN = /^[A-Za-z0-9_.:/-]{1,200}$/u;
const REF_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/u;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validates a `turnRequest` answer. Throws `judgment_turn_request_invalid`. */
export function normalizeJudgmentTurnRequest(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_REQUEST_LENGTH) {
    throw new Error('judgment_turn_request_invalid');
  }
  return value.trim();
}

/**
 * Validates a `toolCompletions` answer. Throws `judgment_tool_completion_invalid`
 * on a malformed list and `judgment_tool_completion_conflict` when one id
 * carries two different calls. The reporting call itself is dropped.
 */
export function normalizeJudgmentToolCompletions(value: unknown, currentToolUseId: string): JudgmentToolCompletion[] {
  if (value === null || value === undefined) return [];
  const invalid = () => new Error('judgment_tool_completion_invalid');
  if (!Array.isArray(value) || value.length > MAX_COMPLETIONS) throw invalid();
  const unique = new Map<string, JudgmentToolCompletion>();
  for (const item of value) {
    if (!record(item)) throw invalid();
    const keys = Object.keys(item);
    if (keys.some((key) => !['tool_name', 'tool_use_id', 'tool_input', 'tool_response', 'failed'].includes(key))) throw invalid();
    if (typeof item.tool_name !== 'string' || !TOOL_NAME_PATTERN.test(item.tool_name)) throw invalid();
    if (typeof item.tool_use_id !== 'string' || item.tool_use_id.trim().length === 0 || item.tool_use_id.length > 200) throw invalid();
    if (typeof item.failed !== 'boolean') throw invalid();
    const completion = Object.freeze({
      tool_name: item.tool_name,
      tool_use_id: item.tool_use_id.trim(),
      tool_input: item.tool_input ?? null,
      tool_response: item.tool_response ?? null,
      failed: item.failed
    });
    if (completion.tool_use_id === currentToolUseId) continue;
    const previous = unique.get(completion.tool_use_id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(completion)) {
      throw new Error('judgment_tool_completion_conflict');
    }
    unique.set(completion.tool_use_id, completion);
  }
  return [...unique.values()];
}

/** Validates a `subagent` answer. Throws `judgment_subagent_binding_invalid`. */
export function normalizeJudgmentSubagentBinding(value: unknown, child: { session_id: string; turn_id: string }): JudgmentSubagentBinding | null {
  if (value === null || value === undefined) return null;
  const invalid = () => new Error('judgment_subagent_binding_invalid');
  if (!record(value)) throw invalid();
  if (Object.keys(value).some((key) => !['parent_session_id', 'parent_turn_id', 'child_ref'].includes(key))) throw invalid();
  const { parent_session_id: parentSessionId, parent_turn_id: parentTurnId, child_ref: childRef } = value;
  if (typeof parentSessionId !== 'string' || parentSessionId.length === 0 || parentSessionId.length > 200) throw invalid();
  if (typeof parentTurnId !== 'string' || parentTurnId.trim().length === 0 || parentTurnId.length > 200) throw invalid();
  if (typeof childRef !== 'string' || !REF_PATTERN.test(childRef)) throw invalid();
  // A child is never its own parent.
  if (parentSessionId === child.session_id && parentTurnId.trim() === child.turn_id) throw invalid();
  return Object.freeze({ parent_session_id: parentSessionId, parent_turn_id: parentTurnId.trim(), child_ref: childRef });
}

const CONTROL_TOOL_PATTERN = /brainbase_(?:resolve_turn|personal_kg_answer_record|judgment_(?:audit_read|state_record|value_proof_record|value_proof_feedback_record))\b/u;

/**
 * The Host's control tools: a bound child agent may not reclassify, audit or
 * finalize its parent's turn. The literal name is checked in the tool name and
 * in a wrapped code input; this is a misuse guard, not a sandbox.
 */
export function judgmentControlToolCall(toolName: string, input: unknown): boolean {
  if (CONTROL_TOOL_PATTERN.test(toolName)) return true;
  const source = typeof input === 'string' ? input : record(input) && typeof input.code === 'string' ? input.code : '';
  return CONTROL_TOOL_PATTERN.test(source);
}

export const JUDGMENT_SUBAGENT_CONTROL_DENIAL = 'この子agentは親の判断契約へ紐付け済みです。判断契約の再分類・監査確定は親が行います。委任された作業を実行し、結果を親へ返してください。';
export const JUDGMENT_SUBAGENT_CONTEXT = 'Hostが親の判断契約とこの子agentへの委任を確認しました。委任範囲内で作業し、結果を親へ返してください。通常の権限・承認は引き続き必要です。';

/** The payload a reconciled completion is recorded with. */
export function completionPayload(payload: JudgmentHookPayload, completion: JudgmentToolCompletion): JudgmentHookPayload {
  return {
    ...payload,
    hook_event_name: completion.failed ? 'PostToolUseFailure' : 'PostToolUse',
    tool_name: completion.tool_name,
    tool_use_id: completion.tool_use_id,
    tool_input: completion.tool_input,
    tool_response: completion.failed ? null : completion.tool_response
  };
}
