import { describe, expect, it } from 'vitest';

import {
    InMemoryKnowledgeEventRepository,
    KnowledgeEventConflictError,
    KnowledgeEventService
} from '../src/knowledge-event-ingestion-service.js';

function decisionEvent(overrides = {}) {
    return {
        schema_version: 'knowledge_event.v1',
        event_id: 'kev_decision_1',
        occurred_at: '2026-08-13T01:00:00.000Z',
        captured_at: '2026-08-13T01:01:00.000Z',
        source: { type: 'meeting_review_package', id: 'meeting_1' },
        subject: { type: 'decision', id: 'decision_pricing_2026' },
        decision: { statement: '法人プランの最低価格を月額10万円にする' },
        decision_authority: { authorized: true, decider_id: 'person_ceo', domain: 'pricing' },
        applicability_scope: { project_code: 'brainbase', scope: 'organization' },
        permission_snapshot: { visibility: 'org', contains_pii: false },
        source_pointer: { type: 'meeting_minutes', uri: 'drive://meeting_1#decision-1' },
        body_hash: 'sha256:decision-body-v1',
        parent_episode_id: 'episode_meeting_1',
        unresolved_conflict: false,
        ...overrides
    };
}

describe('KnowledgeEventService knowledge_event.v1 contract', () => {
    it('commits one event and replays the stored receipt', async () => {
        const repository = new InMemoryKnowledgeEventRepository();
        const service = new KnowledgeEventService({
            eventRepository: repository,
            candidateRepository: {},
            graphRepository: {},
            externalActions: {}
        });
        const event = decisionEvent({
            subject: { type: 'episode', id: 'episode_1' },
            source: { type: 'raw_episode', id: 'episode_1' },
            target_tier: 'episode'
        });

        await expect(service.ingest(event)).resolves.toMatchObject({ candidate_created: false });
        await expect(service.ingest(event)).resolves.toMatchObject({ idempotent: true });
        await expect(service.ingest({ ...event, body_hash: 'changed' })).rejects.toBeInstanceOf(KnowledgeEventConflictError);
    });
});
