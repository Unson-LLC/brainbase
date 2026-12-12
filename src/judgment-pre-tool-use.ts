/**
 * PreToolUse port for agent hook surfaces such as Codex hooks.
 *
 * The OSS Judgment Host does not act on PreToolUse by default: it returns `{}`
 * and leaves the agent's own permission and approval boundary in charge. An
 * organization host may inject this port to add context before a tool runs,
 * or to stop one tool call it can show is outside the adopted judgment.
 *
 * Authority boundary:
 * - The port may return `deny` or `ask`, or extra model context. It can never
 *   return `allow`: the Host never grants action authority.
 * - When the Host cannot read the turn's journal, or the port fails or answers
 *   with a malformed decision, the Host does not deny the tool. It returns a
 *   visible warning and leaves the decision to the ordinary platform
 *   permission boundary. An unavailable audit never becomes a denial
 *   mechanism of its own.
 */
import type { JudgmentReceipt, JudgmentRequest, JudgmentToolEvent } from './judgment-host.js';
import type { JudgmentOrganizationToolEvent } from './judgment-tool-events.js';

type MaybePromise<T> = T | PromiseLike<T>;

export interface JudgmentPreToolUseContext {
  readonly session_ref: string;
  readonly turn_id: string;
  readonly cwd: string | null;
  readonly tool: {
    readonly name: string;
    readonly use_id: string | null;
    readonly input: unknown;
  };
  /** The adopted turn, or `null` when no episode was started for this turn. */
  readonly episode: {
    readonly episode_digest: string;
    readonly request: JudgmentRequest;
    readonly receipt: JudgmentReceipt;
  } | null;
  /** Tool events already recorded for this turn, in journal order. */
  readonly events: readonly JudgmentToolEvent[];
  /** Organization events recorded by the injected PostToolUse classifier. */
  readonly organization_events: readonly JudgmentOrganizationToolEvent[];
}

export type JudgmentPreToolUseDecision =
  | { readonly decision: 'deny' | 'ask'; readonly reason: string; readonly context?: string }
  | { readonly context: string };

export interface JudgmentPreToolUsePort {
  /** Return `null` to keep the default (no Host output). */
  decide(context: JudgmentPreToolUseContext): MaybePromise<JudgmentPreToolUseDecision | null>;
}

export interface JudgmentPreToolUseOutput {
  hookSpecificOutput: {
    hookEventName: 'PreToolUse';
    permissionDecision?: 'deny' | 'ask';
    permissionDecisionReason?: string;
    additionalContext?: string;
  };
  systemMessage?: string;
}

const MAX_TEXT_LENGTH = 8000;

function boundedText(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT_LENGTH;
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Validates a port decision. Throws `judgment_pre_tool_use_decision_invalid` on a malformed one, including `allow`. */
export function normalizeJudgmentPreToolUseDecision(value: unknown): JudgmentPreToolUseDecision | null {
  if (value === null || value === undefined) return null;
  const invalid = () => new Error('judgment_pre_tool_use_decision_invalid');
  if (!record(value)) throw invalid();
  const keys = Object.keys(value);
  if ('decision' in value) {
    if (keys.some((key) => !['decision', 'reason', 'context'].includes(key))) throw invalid();
    if (value.decision !== 'deny' && value.decision !== 'ask') throw invalid();
    if (!boundedText(value.reason)) throw invalid();
    if (value.context !== undefined && !boundedText(value.context)) throw invalid();
    return Object.freeze({
      decision: value.decision,
      reason: value.reason,
      ...(value.context !== undefined ? { context: value.context as string } : {})
    });
  }
  if (keys.length !== 1 || !boundedText(value.context)) throw invalid();
  return Object.freeze({ context: value.context });
}

export function judgmentPreToolUseOutput(decision: JudgmentPreToolUseDecision | null): JudgmentPreToolUseOutput | Record<string, never> {
  if (decision === null) return {};
  if ('decision' in decision) {
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: decision.decision,
        permissionDecisionReason: decision.reason,
        ...(decision.context ? { additionalContext: decision.context } : {})
      }
    };
  }
  return { hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: decision.context } };
}

/** Non-denying output used when the Host or the port cannot decide. */
export function degradedJudgmentPreToolUseOutput(reason: string): JudgmentPreToolUseOutput {
  const warning = `⚠️ Brainbase監査未完了: このtool実行を確認できません（${reason}）。`;
  return {
    systemMessage: warning,
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext: [
        warning,
        '通常の権限・承認境界だけで可否を判断し、完全監査や復旧完了を主張しないでください。'
      ].join('\n')
    }
  };
}
