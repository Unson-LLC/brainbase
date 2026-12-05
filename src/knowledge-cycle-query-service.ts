export class KnowledgeCycleNotFoundError extends Error {
  readonly code = 'knowledge_cycle_not_found';

  constructor(eventId: string) {
    super(`knowledge cycle not found: ${eventId}`);
    this.name = 'KnowledgeCycleNotFoundError';
  }
}

export class KnowledgeCycleAccessDeniedError extends Error {
  readonly code = 'knowledge_project_access_denied';

  constructor(eventId: string) {
    super(`knowledge cycle access denied: ${eventId}`);
    this.name = 'KnowledgeCycleAccessDeniedError';
  }
}

export interface KnowledgeCycleEvent {
  project_code?: string | null;
  applicability_scope?: { project_code?: string };
  stage_history?: Array<{ stage: string; occurred_at?: string }>;
  candidate_id?: string | null;
  result?: {
    candidate_created?: boolean;
    target_tier?: string;
    processing_stage?: string;
    semantic_state?: string;
  };
  subject?: { type?: string };
  target_tier?: string;
  semantic_state?: string;
  failure_reason?: string | null;
}

export interface KnowledgeCycleCandidate {
  id: string;
  processing_stage?: string;
  semantic_state?: string;
  quarantine_reason?: string | null;
}

export interface KnowledgeCycleReadScope {
  projectCode: string;
}

export interface KnowledgeCycleReader {
  /** Implementations must enforce the caller's access under the same read scope. */
  findEvent(eventId: string, scope: KnowledgeCycleReadScope): Promise<KnowledgeCycleEvent | null>;
  findCandidate(eventId: string, scope: KnowledgeCycleReadScope): Promise<KnowledgeCycleCandidate | null>;
}

export class KnowledgeCycleQueryService {
  constructor(private readonly reader: KnowledgeCycleReader) {}

  async getCycle(eventId: string, scope: KnowledgeCycleReadScope) {
    if (!scope.projectCode) throw new KnowledgeCycleAccessDeniedError(eventId);
    const event = await this.reader.findEvent(eventId, scope);
    if (!event) throw new KnowledgeCycleNotFoundError(eventId);
    const projectCode = event.project_code || event.applicability_scope?.project_code;
    if (projectCode !== scope.projectCode) throw new KnowledgeCycleAccessDeniedError(eventId);

    const candidate = await this.reader.findCandidate(eventId, scope);
    const history = event.stage_history ?? [];
    const candidateId = candidate?.id || event.candidate_id || null;
    const episodeOnly = candidateId === null && (
      event.result?.candidate_created === false ||
      event.result?.target_tier === 'episode' ||
      event.subject?.type === 'episode' ||
      event.target_tier === 'episode'
    );
    return {
      schema_version: 'knowledge_cycle_receipt.v1' as const,
      event_id: eventId,
      candidate_id: candidateId,
      processing_stage: candidate?.processing_stage || history.at(-1)?.stage || event.result?.processing_stage || 'received',
      semantic_state: candidate?.semantic_state || event.semantic_state || event.result?.semantic_state || 'active',
      failure_reason: candidate?.quarantine_reason || event.failure_reason || null,
      retrievable_at: history.find((entry) => entry.stage === 'retrievable')?.occurred_at || null,
      stage_history: history,
      ...(episodeOnly ? { candidate_created: false as const, target_tier: 'episode' as const } : {}),
    };
  }
}

export { RepositoryKnowledgeCycleQueryService } from './repository-knowledge-cycle-query-service.js';
