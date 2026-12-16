import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
    legacyMeetingKnowledgeId,
    MeetingKnowledgeEventBridge,
    type MeetingKnowledgeBridgeInput,
} from '../src/meeting-knowledge-event-bridge.js';

function fixture() {
    const ingestEvent = vi.fn(async () => 'recorded');
    const putCandidate = vi.fn(async () => {});
    const input: MeetingKnowledgeBridgeInput<string> = {
        packageId: 'pkg',
        runId: 'run',
        projectCode: 'planning',
        access: 'owner',
        sourceEvent: { event_id: 'source', occurred_at: '2026-01-01T00:00:00Z', source_pointer: 'local:notes' },
        permissionSnapshot: { visibility: 'private' },
        reviewPackage: {
            decision_candidates: [{
                id: 'decision', statement: 'Keep notes local',
                decision_authority: 'owner', applicability_scope: 'planning',
            }],
            task_candidates: [{ id: 'task', title: 'Review notes' }],
            follow_up_draft: { id: 'draft', body: 'Notes attached' },
        },
        runnerResult: {
            status: 'completed',
            decision_candidates: [{ id: 'decision' }],
            task_candidates: [{ id: 'task' }],
            follow_up_draft: { id: 'draft' },
        },
    };
    const ports = { ingestEvent, putCandidate };
    return { input, ports, bridge: new MeetingKnowledgeEventBridge(ports) };
}

describe('MeetingKnowledgeEventBridge.preflight', () => {
    it.each(['reviewPackage', 'runnerResult'] as const)('rejects a non-array in %s', side => {
        const { input, bridge } = fixture();
        // Simulate a malformed payload at the runtime boundary.
        Object.assign(input[side], { decision_candidates: {} });
        expect(bridge.preflight(input)).toEqual({ status: 'partial', failure_reason: 'decision_candidates_missing' });
    });

    it.each([['empty', ''], ['whitespace', ' \t\n']])('rejects a reviewed ID with %s content', (_, id) => {
        const { input, bridge } = fixture();
        input.reviewPackage.task_candidates = [{ id, title: 'Review notes' }];
        expect(bridge.preflight(input)).toEqual({ status: 'partial', failure_reason: 'candidate_id_invalid' });
    });

    it('rejects duplicate runner IDs even when the distinct IDs match', () => {
        const { input, bridge } = fixture();
        input.runnerResult.decision_candidates = [{ id: 'decision' }, { id: 'decision' }];
        expect(bridge.preflight(input)).toEqual({ status: 'partial', failure_reason: 'candidate_id_invalid' });
    });

    it('detects different task IDs even when counts match', () => {
        const { input, bridge } = fixture();
        input.runnerResult.task_candidates = [{ id: 'another' }];
        expect(bridge.preflight(input)).toEqual({ status: 'partial', failure_reason: 'candidate_id_set_mismatch' });
    });

    it('detects a draft missing from the review package', () => {
        const { input, bridge } = fixture();
        input.reviewPackage.follow_up_draft = null;
        expect(bridge.preflight(input)).toEqual({ status: 'partial', failure_reason: 'candidate_id_set_mismatch' });
    });

    it('rejects an incomplete run with matching IDs', () => {
        const { input, bridge } = fixture();
        input.runnerResult.status = 'running';
        expect(bridge.preflight(input)).toEqual({ status: 'partial', failure_reason: 'runner_incomplete' });
    });
});

describe('MeetingKnowledgeEventBridge.ingest', () => {
    it.each(['task', 'draft'])('rejects a whitespace-only %s before writing anything', async kind => {
        const { input, ports, bridge } = fixture();
        const blank = ' \t\n';
        if (kind === 'task') input.reviewPackage.task_candidates = [{ id: 'task', title: blank }];
        else input.reviewPackage.follow_up_draft = { id: 'draft', body: blank };

        await expect(bridge.ingest(input)).resolves.toEqual({ status: 'partial', failure_reason: 'candidate_body_invalid' });
        expect(ports.ingestEvent).not.toHaveBeenCalled();
        expect(ports.putCandidate).not.toHaveBeenCalled();
    });

    it('uses the injected clock and IDs and writes only the task when the draft is null', async () => {
        const { input, ports } = fixture();
        input.reviewPackage.follow_up_draft = null;
        input.runnerResult.follow_up_draft = null;
        const now = () => '2026-01-02T00:00:00.000Z';
        const makeId = (...parts: string[]) => parts.join('/');
        const bridge = new MeetingKnowledgeEventBridge({ ...ports, now, makeId });

        await expect(bridge.ingest(input)).resolves.toEqual({
            status: 'completed', parent_episode_id: 'episode/pkg/run',
            decision_count: 1, decision_results: ['recorded'],
            task_candidates: [{ id: 'task', title: 'Review notes', status: 'approval_required' }],
            follow_up_draft: null,
        });
        expect(ports.ingestEvent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            event_id: 'kev/pkg/run/decision', parent_episode_id: 'episode/pkg/run', captured_at: now(),
        }), input.access);
        expect(ports.putCandidate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
            id: 'cand/meeting_task/pkg/run/task', source_event_ids: ['meeting_task/pkg/run/task'],
            recommended_subject_type: 'task', body: 'Review notes',
        }), input.access);
    });

    it('preserves colon-joined legacy IDs while default event IDs hash a JSON array', async () => {
        const { input, bridge, ports } = fixture();
        const parts = ['pkg', 'run', 'decision'];
        const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);
        const legacy = legacyMeetingKnowledgeId('kev', ...parts);
        expect(legacy).toBe(`kev_${digest('pkg:run:decision')}`);
        expect(legacyMeetingKnowledgeId('kev', ...parts)).toBe(legacy);

        await bridge.ingest(input);
        const defaultId = `kev_${digest(JSON.stringify(parts))}`;
        expect(ports.ingestEvent).toHaveBeenCalledWith(expect.objectContaining({ event_id: defaultId }), input.access);
        expect(defaultId).not.toBe(legacy);
    });
});
