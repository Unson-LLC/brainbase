import { randomUUID } from 'node:crypto';
import type { LearningEpisode } from './learning-candidate.js';

type SourceType = 'review' | 'explicit_learn' | 'session_log' | 'codex_session_log';
type Outcome = 'success' | 'failure' | 'partial';
type PromotionHint = NonNullable<LearningEpisode['promotion_hint']>;

export interface LearningArtifactIdentity {
  adapter_name: string;
  source_path: string;
  fingerprint: string;
}

export interface NewLearningEpisode extends LearningEpisode {
  source_type: SourceType;
  outcome: Outcome;
  session_id?: string | null;
  task_id?: string | null;
  ingestion?: LearningArtifactIdentity | null;
}

export interface RecordedLearningEpisode extends NewLearningEpisode {
  id: string;
  deduped: boolean;
}

export interface LearningEpisodeStore {
  /**
   * Persist the episode. If an artifact is provided, match it by all three identity
   * fields and update its last-seen time atomically with the episode write.
   */
  record(episode: NewLearningEpisode & { id: string }): Promise<RecordedLearningEpisode>;
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return values.some((allowed) => allowed === value);
}

export function normalizeLearningEpisode(payload: NewLearningEpisode): NewLearningEpisode {
  const summary = typeof payload.summary === 'string' ? payload.summary.trim() : '';
  if (!summary) throw new Error('summary is required');
  if (!isOneOf<SourceType>(['review', 'explicit_learn', 'session_log', 'codex_session_log'], payload.source_type)) {
    throw new Error('source_type must be review, explicit_learn, session_log, or codex_session_log');
  }
  if (!isOneOf<Outcome>(['success', 'failure', 'partial'], payload.outcome)) {
    throw new Error('outcome must be success, failure, or partial');
  }
  const promotionHint = payload.promotion_hint ?? 'auto';
  if (!isOneOf<PromotionHint>(['auto', 'wiki', 'skill', 'both'], promotionHint)) {
    throw new Error('promotion_hint must be auto, wiki, skill, or both');
  }
  return {
    source_type: payload.source_type,
    project_id: typeof payload.project_id === 'string' ? payload.project_id : null,
    session_id: typeof payload.session_id === 'string' ? payload.session_id : null,
    task_id: typeof payload.task_id === 'string' ? payload.task_id : null,
    skill_refs: normalizeReferences(payload.skill_refs),
    wiki_refs: normalizeReferences(payload.wiki_refs),
    outcome: payload.outcome,
    summary,
    evidence: payload.evidence && typeof payload.evidence === 'object' ? payload.evidence : {},
    promotion_hint: promotionHint,
    ingestion: normalizeArtifactIdentity(payload.ingestion),
  };
}

function normalizeReferences(refs: unknown): string[] {
  return Array.isArray(refs) ? refs.filter((ref) => typeof ref === 'string' && ref.trim()) : [];
}

function normalizeArtifactIdentity(value: NewLearningEpisode['ingestion']): LearningArtifactIdentity | null {
  if (!value) return null;
  const adapter = typeof value.adapter_name === 'string' ? value.adapter_name.trim() : '';
  const source = typeof value.source_path === 'string' ? value.source_path.trim() : '';
  const fingerprint = typeof value.fingerprint === 'string' ? value.fingerprint.trim() : '';
  return adapter && source && fingerprint ? { adapter_name: adapter, source_path: source, fingerprint } : null;
}

export class LearningService {
  constructor(private readonly store: LearningEpisodeStore) {}

  async recordEpisode(payload: NewLearningEpisode): Promise<RecordedLearningEpisode> {
    const episode = normalizeLearningEpisode(payload);
    return this.store.record({ id: `lep_${randomUUID()}`, ...episode });
  }
}

export { LearningPromotionService } from './learning-promotion-service.js';
