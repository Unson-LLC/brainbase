import type { JudgmentEpisode, JudgmentToolEvent, JudgmentTurnJournal } from './judgment-host.js';
import type { JudgmentOrganizationToolEvent } from './judgment-tool-events.js';

export type JudgmentPostToolUseEvent = JudgmentToolEvent | JudgmentOrganizationToolEvent;

export interface JudgmentPostToolUseContext {
  readonly hook_event_name: 'PostToolUse' | 'PostToolUseFailure';
  readonly tool_use_id: string;
  readonly episode: JudgmentEpisode;
  readonly event: JudgmentPostToolUseEvent | null;
  readonly promoted_events: readonly JudgmentPostToolUseEvent[];
  readonly journal: JudgmentTurnJournal;
}

export type JudgmentPostToolUseResult =
  | null
  | { readonly action: 'block'; readonly reason: string }
  | { readonly action: 'context'; readonly additionalContext: string; readonly systemMessage?: string };

export interface JudgmentPostToolUsePort {
  evaluate(context: JudgmentPostToolUseContext): JudgmentPostToolUseResult | PromiseLike<JudgmentPostToolUseResult>;
}

export function normalizeJudgmentPostToolUseResult(value: unknown): JudgmentPostToolUseResult {
  if (value === null) return null;
  const invalid = () => new Error('judgment_post_tool_use_result_invalid');
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid();
  const result = value as Record<string, unknown>;
  const text = (field: unknown, maxLength: number): string => {
    if (typeof field !== 'string' || field.length > maxLength || !field.trim()) throw invalid();
    return field.trim();
  };
  if (result.action === 'block' && Object.keys(result).every((key) => key === 'action' || key === 'reason')) {
    return { action: 'block', reason: text(result.reason, 8000) };
  }
  if (result.action === 'context'
    && Object.keys(result).every((key) => ['action', 'additionalContext', 'systemMessage'].includes(key))) {
    return {
      action: 'context',
      additionalContext: text(result.additionalContext, 16000),
      ...(result.systemMessage !== undefined ? { systemMessage: text(result.systemMessage, 8000) } : {})
    };
  }
  throw invalid();
}
