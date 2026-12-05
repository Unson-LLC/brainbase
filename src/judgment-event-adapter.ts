import { createHash } from 'node:crypto';

import {
  normalizeJudgmentExecutionOutcome,
  type JudgmentExecutionOutcome
} from './judgment-execution-outcome.js';

/** Default fallback project_code when an episode omits project binding. */
export const DEFAULT_JUDGMENT_EVENT_PROJECT_CODE = 'brainbase' as const;

/** Canonical project_code syntax shared with hook/relay/downstream API contracts. */
export const JUDGMENT_EVENT_PROJECT_CODE_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/u;

/** Input boundary for a completed Host episode. Private runtime fields are ignored. */
export interface JudgmentEpisode {
  episode_id?: unknown;
  session_id?: unknown;
  turn_id?: unknown;
  finalized_at?: unknown;
  answer_digest?: unknown;
  completion_status?: unknown;
  final_summary?: unknown;
  final_answer?: unknown;
  summary?: unknown;
  payload?: unknown;
  redaction_status?: unknown;
  execution_outcome?: unknown;
  project_code?: unknown;
  applicability_scope?: unknown;
  [key: string]: unknown;
}

export interface JudgmentKnowledgeEventAdapterOptions {
  /** Organization scope verified by the host, independent of episode data. */
  organizationId?: string;
  /** Use the host route receipt as the last episode project source before the fallback. */
  useInitialRouteProjectCode?: boolean;
  /**
   * Fallback `project_code` when the episode does not carry one.
   * Defaults to `'brainbase'` to preserve backward compatibility with callers
   * and outbox readback contracts that require a non-empty `project_code`.
   */
  fallbackProjectCode?: string;
  /**
   * Optional allowlist matching the delivery token's `projectCodes` claim
   * (downstream `requireProjectAccess`). When provided, an event is emitted
   * only if its resolved `project_code` is included in this list.
   */
  allowedProjectCodes?: readonly string[];
  /**
   * Behavior when the resolved `project_code` is outside `allowedProjectCodes`.
   * - `'skip'` (default): return `null` so an out-of-scope event is not queued.
   * - `'reject'`: throw an Error with `code = 'knowledge_project_access_denied'`.
   */
  onProjectOutOfScope?: 'skip' | 'reject';
}

export interface JudgmentKnowledgeEventPayload {
  summary?: string;
  redaction_status?: 'needs_redaction';
  execution_outcome?: JudgmentExecutionOutcome;
}

export interface JudgmentKnowledgeEvent {
  schema_version: 'knowledge_event.v1';
  contract_version: 'knowledge_event.v1';
  event_id: string;
  occurred_at: string;
  captured_at: string;
  source: {
    type: 'agent_judgment' | 'codex_judgment';
    ref: string;
  };
  subject: { type: 'judgment_episode'; id: string };
  decision_authority: {
    kind: 'judgment_receipt';
    authorized: false;
    graph_promotion_allowed: false;
  };
  organization_id?: string;
  applicability_scope: {
    organization_id?: string;
    scope: 'judgment_episode';
    project_code: string;
  };
  permission_snapshot: {
    knowledge_registration: true;
    external_action: false;
  };
  source_pointer: { uri: string };
  body_hash: string;
  parent_episode_id: string;
  semantic_state?: 'quarantined';
  payload: JudgmentKnowledgeEventPayload;
}

const MAX_SUMMARY_LENGTH = 2000;
const AUDIT_LINE = /^(?:🧠 |📚 |⚠️ |🔁 |🛠️ )/u;
const SENSITIVE_CONTENT = [
  /\b(?:api[_-]?key|password|passwd|secret|token)\s*[:=]\s*\S+/iu,
  /\bsk-[a-z0-9_-]{8,}\b/iu,
  /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/iu
];

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${field} is required`);
  return value;
}

function eventIdFor(episode: JudgmentEpisode): string {
  const digest = createHash('sha256')
    .update(JSON.stringify([
      episode.episode_id,
      episode.session_id,
      episode.turn_id,
      episode.finalized_at,
      episode.answer_digest
    ]) as string)
    .digest('hex');
  return `kev_${digest}`;
}

/** Remove audit lines and quarantine likely secrets from a judgment answer. */
export function sanitizeJudgmentAnswer(value: unknown):
  | { sensitive: true; redaction_status: 'needs_redaction' }
  | { sensitive: false; summary: string }
  | null {
  if (typeof value !== 'string') return null;
  const summary = value
    .split(/\r?\n/u)
    .filter((line) => !AUDIT_LINE.test(line))
    .join('\n')
    .trim();
  if (!summary) return null;
  if (SENSITIVE_CONTENT.some((pattern) => pattern.test(summary))) {
    return { sensitive: true, redaction_status: 'needs_redaction' };
  }
  return { sensitive: false, summary: summary.slice(0, MAX_SUMMARY_LENGTH) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Validate and trim a portable knowledge event project_code. */
export function normalizeJudgmentEventProjectCode(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return JUDGMENT_EVENT_PROJECT_CODE_PATTERN.test(trimmed) ? trimmed : null;
}

/**
 * Exact-match check aligned with downstream `requireProjectAccess`
 * (`allowed.includes(projectCode)`). Neither `projectCode` nor entries in
 * `allowedProjectCodes` are implicitly trimmed; wildcards and invalid codes
 * fail closed.
 */
export function isProjectCodeAllowed(
  projectCode: string | null | undefined,
  allowedProjectCodes: readonly string[] | null | undefined
): boolean {
  if (
    typeof projectCode !== 'string'
    || !JUDGMENT_EVENT_PROJECT_CODE_PATTERN.test(projectCode)
    || !Array.isArray(allowedProjectCodes)
    || allowedProjectCodes.length === 0
  ) {
    return false;
  }
  return allowedProjectCodes.some(
    (entry) => typeof entry === 'string'
      && JUDGMENT_EVENT_PROJECT_CODE_PATTERN.test(entry)
      && entry === projectCode
  );
}

function isMissingProjectCode(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === 'string' && value.trim().length === 0);
}

function rawEpisodeProjectCode(episode: JudgmentEpisode, useInitialRouteProjectCode: boolean): unknown {
  if (!isMissingProjectCode(episode.project_code)) return episode.project_code;
  if (isRecord(episode.applicability_scope) && !isMissingProjectCode(episode.applicability_scope.project_code)) {
    return episode.applicability_scope.project_code;
  }
  if (isRecord(episode.payload) && !isMissingProjectCode(episode.payload.project_code)) {
    return episode.payload.project_code;
  }
  if (isRecord(episode.adoption)) {
    const requestCode = isRecord(episode.adoption.request) ? episode.adoption.request.project_code : undefined;
    if (!isMissingProjectCode(requestCode)) return requestCode;
    const receiptCode = isRecord(episode.adoption.receipt) ? episode.adoption.receipt.project_code : undefined;
    if (!isMissingProjectCode(receiptCode)) return receiptCode;
  }
  return useInitialRouteProjectCode && isRecord(episode.initial_route_receipt)
    ? episode.initial_route_receipt.project_code : undefined;
}

function resolveEpisodeProjectCode(
  episode: JudgmentEpisode,
  options: JudgmentKnowledgeEventAdapterOptions = {}
): string | null {
  const fallback = options.fallbackProjectCode === undefined
    ? DEFAULT_JUDGMENT_EVENT_PROJECT_CODE
    : normalizeJudgmentEventProjectCode(options.fallbackProjectCode);
  if (!fallback) {
    throw new Error('fallbackProjectCode is invalid');
  }
  const raw = rawEpisodeProjectCode(episode, options.useInitialRouteProjectCode === true);
  let resolved: string;
  if (isMissingProjectCode(raw)) {
    resolved = fallback;
  } else {
    const normalized = normalizeJudgmentEventProjectCode(raw);
    if (!normalized) {
      throw new Error('project_code is invalid');
    }
    resolved = normalized;
  }
  if (options.allowedProjectCodes !== undefined && !isProjectCodeAllowed(resolved, options.allowedProjectCodes)) {
    if (options.onProjectOutOfScope === 'reject') {
      const error = new Error(`knowledge_project_access_denied:${resolved}`) as Error & { code?: string };
      error.code = 'knowledge_project_access_denied';
      throw error;
    }
    return null;
  }
  return resolved;
}

/**
 * Project a completed Host episode into a non-authoritative knowledge event.
 *
 * This is a portable projection only. Organization identity, Task binding,
 * transcript storage, and delivery/outbox behavior remain adapter concerns.
 */
export function toKnowledgeEventFromJudgmentEpisode(
  episode: JudgmentEpisode | null | undefined,
  options: JudgmentKnowledgeEventAdapterOptions = {}
): JudgmentKnowledgeEvent | null {
  if (!episode || episode.completion_status !== 'complete') return null;
  const payload = isRecord(episode.payload) ? episode.payload : undefined;
  const answer = episode.final_summary || episode.final_answer || payload?.summary || episode.summary;
  const sanitized = episode.redaction_status === 'needs_redaction'
    ? { sensitive: true as const, redaction_status: 'needs_redaction' as const }
    : sanitizeJudgmentAnswer(answer);
  if (!sanitized) return null;

  const episodeId = requiredString(episode.episode_id, 'episode_id');
  const sessionId = requiredString(episode.session_id, 'session_id');
  const turnId = requiredString(episode.turn_id, 'turn_id');
  const completedAt = requiredString(episode.finalized_at, 'finalized_at');
  const bodyHash = requiredString(episode.answer_digest, 'answer_digest');

  const hasPortableOutcome = Boolean(episode.execution_outcome);
  const outcome = hasPortableOutcome
    ? normalizeJudgmentExecutionOutcome(episode.execution_outcome)
    : null;
  if (outcome && outcome.status !== 'completed') return null;
  const projectCode = resolveEpisodeProjectCode(episode, options);
  if (!projectCode) return null;
  const organizationId = options.organizationId === undefined
    ? undefined : requiredString(options.organizationId, 'organizationId');
  const organizationScope = organizationId === undefined ? {} : { organization_id: organizationId };
  const sourceType = outcome?.host.type === 'claude-code' || outcome?.host.type === 'antigravity'
    ? 'agent_judgment' : 'codex_judgment';

  return {
    schema_version: 'knowledge_event.v1',
    contract_version: 'knowledge_event.v1',
    event_id: eventIdFor(episode),
    occurred_at: completedAt,
    captured_at: completedAt,
    source: {
      type: sourceType,
      ref: outcome ? `${outcome.execution_id}:${outcome.turn_id}` : `${sessionId}:${turnId}`
    },
    subject: { type: 'judgment_episode', id: episodeId },
    decision_authority: {
      kind: 'judgment_receipt',
      authorized: false,
      graph_promotion_allowed: false
    },
    ...organizationScope,
    applicability_scope: { scope: 'judgment_episode', project_code: projectCode, ...organizationScope },
    permission_snapshot: { knowledge_registration: true, external_action: false },
    source_pointer: {
      uri: outcome
        ? `brainbase-judgment://${encodeURIComponent(outcome.host.type)}/${encodeURIComponent(outcome.execution_id)}#turn=${encodeURIComponent(outcome.turn_id)}`
        : `codex://threads/${sessionId}#turn=${turnId}`
    },
    body_hash: bodyHash,
    parent_episode_id: episodeId,
    ...(sanitized.sensitive
      ? {
        semantic_state: 'quarantined' as const,
        payload: {
          redaction_status: 'needs_redaction' as const,
          ...(outcome ? { execution_outcome: outcome } : {})
        }
      }
      : {
        payload: {
          summary: sanitized.summary,
          ...(outcome ? { execution_outcome: outcome } : {})
        }
      })
  };
}
