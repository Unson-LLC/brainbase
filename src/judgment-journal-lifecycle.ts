/**
 * Journal lifecycle port for the Judgment Host.
 *
 * One optional port with four optional steps, each run inside the Host's turn
 * lock so an adapter can keep its own journal in step with the Host's:
 *
 * - `episodeStarted`: a new episode is about to be written (never on a replay).
 *   A failure fails UserPromptSubmit and no episode is written, so a retry of
 *   the same turn calls it again, possibly with another `episode_digest`.
 *   Key the adapter's own write by session and turn.
 * - `auditLines`: extra owner-visible audit lines, required after the Host's
 *   own lines at the top of the final answer. It must return the same lines
 *   for the same episode and events; the Host binds a send-back to them.
 * - `beforeFinalize`: the audit checks passed and the final receipt is about to
 *   be written. A failure fails Stop and no final receipt is written.
 * - `episodeFinalized`: the final receipt exists, also when a Stop replays an
 *   existing final. A failure fails Stop; the final receipt stays, and the
 *   next Stop calls it again with the same `final_digest`.
 *
 * Without the port (the default) every hook behaves exactly as before. Unlike
 * `finalizeObservers`, which run after the lock and only warn, these steps run
 * under the lock and a failure stops the hook.
 */
import type { JudgmentEpisode, JudgmentFinalReceipt, JudgmentToolEvent } from './judgment-host.js';
import type { JudgmentOrganizationToolEvent } from './judgment-tool-events.js';

type MaybePromise<T> = T | PromiseLike<T>;

export interface JudgmentEpisodeStartContext {
  readonly session_ref: string;
  /** The agent's own session id and working directory. Never written to the journal. */
  readonly session_id: string;
  readonly cwd: string | null;
  readonly turn_id: string;
  readonly episode: JudgmentEpisode;
  readonly request: string;
  readonly project_code: string | null;
}

export interface JudgmentAuditLineContext {
  readonly session_ref: string;
  readonly turn_id: string;
  readonly episode_digest: string;
  readonly request: string;
  readonly project_code: string | null;
  readonly selected_dag_ids: readonly string[];
  readonly events: readonly JudgmentToolEvent[];
  readonly organization_events: readonly JudgmentOrganizationToolEvent[];
  /** The Host's own required lines, in order. */
  readonly host_lines: readonly string[];
}

export interface JudgmentFinalizeContext {
  readonly session_ref: string;
  readonly session_id: string;
  readonly cwd: string | null;
  readonly turn_id: string;
  readonly episode_digest: string;
  readonly final: JudgmentFinalReceipt;
  readonly request: string;
  readonly project_code: string | null;
  readonly final_answer: string;
  readonly events: readonly JudgmentToolEvent[];
  readonly organization_events: readonly JudgmentOrganizationToolEvent[];
}

export interface JudgmentJournalLifecyclePort {
  episodeStarted?(context: JudgmentEpisodeStartContext): MaybePromise<void>;
  auditLines?(context: JudgmentAuditLineContext): MaybePromise<readonly string[] | null | void>;
  beforeFinalize?(context: JudgmentFinalizeContext): MaybePromise<void>;
  episodeFinalized?(context: JudgmentFinalizeContext): MaybePromise<void>;
}

export const MAX_EXTRA_AUDIT_LINES = 8;
export const MAX_AUDIT_LINE_LENGTH = 300;
const STEPS = ['episodeStarted', 'auditLines', 'beforeFinalize', 'episodeFinalized'] as const;

/** Validates the configured port. Throws `judgment_journal_lifecycle_config_invalid`. */
export function assertJudgmentJournalLifecyclePort(port: unknown): JudgmentJournalLifecyclePort {
  const invalid = () => new TypeError('judgment_journal_lifecycle_config_invalid');
  if (port === null || typeof port !== 'object' || Array.isArray(port)) throw invalid();
  for (const step of STEPS) {
    const value = (port as Record<string, unknown>)[step];
    if (value !== undefined && typeof value !== 'function') throw invalid();
  }
  return port as JudgmentJournalLifecyclePort;
}

/**
 * Returns the extra audit lines, `[]` for none, or throws
 * `judgment_journal_audit_lines_invalid`. A line is one non-empty line of at
 * most 300 characters, unique, and not one of the Host's own lines.
 */
export function normalizeJudgmentAuditLines(value: unknown, hostLines: readonly string[]): string[] {
  if (value === null || value === undefined) return [];
  const invalid = () => new Error('judgment_journal_audit_lines_invalid');
  if (!Array.isArray(value) || value.length > MAX_EXTRA_AUDIT_LINES) throw invalid();
  const seen = new Set(hostLines.map((line) => line.replace(/[ \t]+$/u, '')));
  const lines: string[] = [];
  for (const line of value) {
    if (typeof line !== 'string') throw invalid();
    const trimmed = line.replace(/[ \t]+$/u, '');
    if (trimmed.trim().length === 0 || trimmed.length > MAX_AUDIT_LINE_LENGTH || /[\r\n]/u.test(trimmed) || seen.has(trimmed)) {
      throw invalid();
    }
    seen.add(trimmed);
    lines.push(trimmed);
  }
  return lines;
}

/** Runs one step; any failure becomes the step's fixed `judgment_journal_*` code. */
export async function runJudgmentJournalStep<T>(
  code: 'episode_start' | 'audit_lines' | 'before_finalize' | 'episode_finalize',
  operation: () => MaybePromise<T>
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    throw new Error(`judgment_journal_${code}_failed`, { cause: error });
  }
}
