import {
  normalizeKnowledgeEvent,
  sameKnowledgeEventIdentity,
  type KnowledgeEventRecord,
} from './knowledge-event.js';

export class KnowledgeEventConflictError extends Error {
  readonly code = 'knowledge_event_conflict';
  readonly event_id: string;

  constructor(eventId: string) {
    super(`knowledge event ID conflicts with an existing event: ${eventId}`);
    this.name = 'KnowledgeEventConflictError';
    this.event_id = eventId;
  }
}

export interface KnowledgeEventRepository {
  /**
   * Atomically insert by event ID within the repository's authorized scope.
   * On conflict return the stored event without updating its identity fields.
   */
  record(event: KnowledgeEventRecord): Promise<{ event: KnowledgeEventRecord; inserted: boolean }>;
}

export class KnowledgeEventService {
  constructor(private readonly repository: KnowledgeEventRepository) {}

  async record(value: unknown) {
    const event = normalizeKnowledgeEvent(value);
    const stored = await this.repository.record(event);
    if (stored.event.event_id !== event.event_id || !sameKnowledgeEventIdentity(stored.event, event)) {
      throw new KnowledgeEventConflictError(String(event.event_id));
    }
    return { event: stored.event, idempotent: !stored.inserted };
  }
}

export { KnowledgeEventIngestionService, InMemoryKnowledgeEventRepository, KnowledgeEventValidationError, KnowledgeEventCandidateIdRequiredError, isRawEpisodeEvent, isValidKnowledgeEventCandidateIdPair } from './knowledge-event-ingestion-service.js';
