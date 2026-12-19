/**
 * PostToolUse tool-event classification port for the Judgment Host.
 *
 * The OSS Host records only the portable Brainbase knowledge tools. An
 * organization host has its own tools whose results matter to later Stop
 * checks (a Task read-back, a state record, a value proof). It injects a
 * classifier, and the Host keeps what the classifier returns as an
 * organization event of the turn:
 *
 * - No classifier (the default): PostToolUse behaves exactly as before.
 * - The Host's own tools are never offered to the classifier, so it cannot
 *   change the Host's audit events or owner audit lines.
 * - Organization events live in their own journal stream. They keep only the
 *   classifier's bounded `safe_metadata`, never the raw tool input or result.
 * - A replay with the same tool_use_id is idempotent; a different result for
 *   the same tool_use_id fails with `judgment_organization_event_conflict`.
 * - The classifier is asked only while the turn has an episode and is not
 *   finalized. A classifier that throws, or a malformed classification,
 *   fails the hook loudly.
 *
 * The recorded events are handed to the Task completion port, the Stop
 * policies and the PreToolUse port as `organization_events`.
 */
import type { JudgmentReceipt, JudgmentRequest, JudgmentToolEvent } from './judgment-host.js';

type MaybePromise<T> = T | PromiseLike<T>;

export interface JudgmentToolEventClassifierContext {
  readonly session_ref: string;
  /**
   * The agent's own session id and working directory, so a classifier can
   * match the call against the agent's local records. Never written to the
   * journal.
   */
  readonly session_id: string;
  readonly cwd: string | null;
  readonly turn_id: string;
  readonly tool: {
    readonly name: string;
    readonly use_id: string;
    readonly input: unknown;
    readonly response: unknown;
    /** True for PostToolUseFailure. */
    readonly failed: boolean;
  };
  readonly episode: {
    readonly episode_digest: string;
    readonly request: JudgmentRequest;
    readonly receipt: JudgmentReceipt;
  };
  readonly events: readonly JudgmentToolEvent[];
  readonly organization_events: readonly JudgmentOrganizationToolEvent[];
}

export interface JudgmentToolEventClassification {
  /** Organization event kind, `[a-z][a-z0-9_]{1,39}`. */
  readonly kind: string;
  readonly success: boolean;
  /** Bounded JSON object kept in the journal instead of the raw tool data. */
  readonly safe_metadata?: Record<string, unknown>;
  /** Shown to the person after the tool call. */
  readonly display_line?: string;
  /** Added to the model context after the tool call. */
  readonly model_context?: string;
}

export interface JudgmentToolEventClassifier {
  /** Return `null` when the tool is not an organization event. */
  classify(context: JudgmentToolEventClassifierContext): MaybePromise<JudgmentToolEventClassification | null>;
}

export interface JudgmentOrganizationToolEvent {
  schema_version: 'brainbase-organization-tool-event-v1';
  session_ref: string;
  turn_id: string;
  sequence: number;
  recorded_at: string;
  tool_use_id: string;
  tool_name: string;
  kind: string;
  success: boolean;
  safe_metadata: Record<string, unknown>;
  display_line: string | null;
  model_context: string | null;
  /**
   * Host-computed digests of the raw tool input and response (`null` for a
   * failed call's response). Present on events recorded since journal format
   * v1.1; the raw values themselves are never kept.
   */
  input_digest?: string;
  response_digest?: string | null;
  event_fingerprint: string;
  event_digest: string;
}

const KIND_PATTERN = /^[a-z][a-z0-9_]{1,39}$/u;
const MAX_TEXT_LENGTH = 4000;
export const MAX_ORGANIZATION_EVENT_METADATA_BYTES = 16 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function optionalText(value: unknown): boolean {
  return value === undefined
    || (typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_TEXT_LENGTH);
}

function plainJson(value: unknown, depth = 0): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every((item) => plainJson(item, depth + 1));
  if (record(value) && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.values(value).every((item) => plainJson(item, depth + 1));
  }
  return false;
}

/** Validates a classification. Throws `judgment_tool_event_invalid`. */
export function normalizeJudgmentToolEventClassification(value: unknown): JudgmentToolEventClassification | null {
  if (value === null || value === undefined) return null;
  const invalid = () => new Error('judgment_tool_event_invalid');
  if (!record(value)) throw invalid();
  const allowed = new Set(['kind', 'success', 'safe_metadata', 'display_line', 'model_context']);
  if (Object.keys(value).some((key) => !allowed.has(key))) throw invalid();
  if (typeof value.kind !== 'string' || !KIND_PATTERN.test(value.kind)) throw invalid();
  if (typeof value.success !== 'boolean') throw invalid();
  if (value.safe_metadata !== undefined) {
    if (!record(value.safe_metadata) || !plainJson(value.safe_metadata)) throw invalid();
    if (Buffer.byteLength(JSON.stringify(value.safe_metadata), 'utf8') > MAX_ORGANIZATION_EVENT_METADATA_BYTES) throw invalid();
  }
  if (!optionalText(value.display_line) || !optionalText(value.model_context)) throw invalid();
  return Object.freeze({
    kind: value.kind,
    success: value.success,
    ...(value.safe_metadata !== undefined ? { safe_metadata: structuredClone(value.safe_metadata) } : {}),
    ...(value.display_line !== undefined ? { display_line: value.display_line as string } : {}),
    ...(value.model_context !== undefined ? { model_context: value.model_context as string } : {})
  });
}
