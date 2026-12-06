import { describe, expect, it, vi } from 'vitest';
import { createJudgmentKnowledgeEventOssDeliveryPort } from '../src/judgment-event-outbox-http.js';

function event(event_id = 'kev_oss_adapter') {
    return {
        schema_version: 'knowledge_event.v1',
        contract_version: 'knowledge_event.v1',
        event_id,
        occurred_at: '2026-10-18T00:00:00.000Z',
        captured_at: '2026-10-18T00:00:00.000Z',
        source: { type: 'codex_judgment', ref: `session:${event_id}` },
        subject: { type: 'judgment_episode', id: `episode:${event_id}` },
        applicability_scope: { scope: 'judgment_episode', project_code: 'brainbase' },
        payload: { summary: 'OSS adapter candidate' }
    };
}

describe('judgment event outbox HTTP delivery', () => {
    it('keeps credential and tenant checks in the adapter boundary', async () => {
        const fetchImpl = vi.fn(async (url, options) => {
            if (options.method === 'POST') {
                const posted = JSON.parse(options.body);
                return {
                    ok: true,
                    status: 202,
                    json: async () => ({
                        event_id: posted.event_id,
                        candidate_id: `candidate_${posted.event_id}`
                    })
                };
            }
            return {
                ok: true,
                status: 200,
                json: async () => ({
                    schema_version: 'knowledge_cycle_receipt.v1',
                    event_id: queued.event_id,
                    candidate_id: 'candidate_kev_person_token',
                    processing_stage: 'retrievable',
                    semantic_state: 'active'
                })
            };
        });
        const delivery = createJudgmentKnowledgeEventOssDeliveryPort({
            endpoint: 'https://brainbase.example/api/knowledge/events',
            organizationId: null,
            serviceToken: 'person-token',
            organizationFromCredential: true,
            fetchImpl
        });
        const queued = event('kev_person_token');
        const post = await delivery.post(queued);
        expect(post.candidate_id).toBe('candidate_kev_person_token');

        await expect(delivery.readback({ event: queued, post })).resolves.toMatchObject({
            event_id: queued.event_id,
            candidate_id: post.candidate_id,
            processing_stage: 'retrievable'
        });
        expect(fetchImpl.mock.calls[1][0])
            .toBe('https://brainbase.example/api/knowledge/cycles/kev_person_token?project_code=brainbase');

        const request = fetchImpl.mock.calls[0][1];
        expect(request.headers).toEqual({
            'Content-Type': 'application/json',
            Authorization: 'Bearer person-token'
        });
        expect(request.headers['x-brainbase-organization-id']).toBeUndefined();

        const requiredOrganization = createJudgmentKnowledgeEventOssDeliveryPort({
            endpoint: 'https://brainbase.example/api/knowledge/events',
            fetchImpl
        });
        await expect(requiredOrganization.post(queued)).rejects.toMatchObject({
            code: 'knowledge_event_organization_context_required',
            phase: 'post'
        });
        expect(fetchImpl).toHaveBeenCalledTimes(2);
    });
});
