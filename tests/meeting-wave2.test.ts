import { describe, expect, it, vi } from 'vitest';
import { GoogleCalendarService } from '../src/google-calendar-service.js';
import { isGoogleCalendarDuplicate } from '../src/google-calendar-utils.js';
import { MeetingKnowledgeEventBridge } from '../src/meeting-knowledge-event-bridge.js';
import type { MeetingAutomationRuntimeRecord } from '../src/meeting-automation-runtime.js';
import { buildMeetingReviewLedgerEntry } from '../src/meeting-review-ledger.js';
import { runScopedMeetingReview } from '../src/meeting-review-context.js';
import { createMeetingTaskOwnerResolver } from '../src/meeting-task-owner-resolver.js';
import { buildMeetingWorkflowPackRecords } from '../src/meeting-workflow-pack.js';

describe('portable meeting automation components', () => {
    it('builds five workflows with reachable bindings and approval-required bootstrap intents', () => {
        const options = { orgId: 'local', projectId: 'planning' };
        const pack = buildMeetingWorkflowPackRecords(options);
        expect(pack.workflow_templates).toHaveLength(5);
        expect(pack.loop_pack_design_review.status).toBe('pass');
        expect(pack.loop_intents).toHaveLength(5);
        for (const intent of pack.loop_intents) {
            expect(intent.eligibility.requires_human_approval).toBe(true);
            expect(pack.workflow_triggers.some(trigger => trigger.id === intent.trigger_id)).toBe(true);
        }
        expect(buildMeetingWorkflowPackRecords({ ...options, seedLoopIntents: false }).loop_intents).toEqual([]);
    });

    it('projects the review outputs and pending human steps against verified loop intents', () => {
        const loop_intent_ids = {
            transcript_to_meeting_note: 'note',
            meeting_note_to_tasks: 'tasks',
            meeting_note_to_decisions: 'decisions',
            post_meeting_follow_up_message: 'follow-up',
        };
        const record: MeetingAutomationRuntimeRecord = {
            record_id: 'review',
            idempotency_key: 'request',
            fingerprint: 'fingerprint',
            org_id: 'local',
            project_id: 'planning',
            state: 'waiting_human',
            review_package: { loop_intent_ids, meeting_note_summary: 'draft' },
            verified_loop_intents: Object.values(loop_intent_ids),
            created_at: '2026-12-03T00:00:00Z',
            actor_id: null,
        };
        const entry = buildMeetingReviewLedgerEntry(record);
        expect(entry.outputs).toHaveLength(5);
        expect(entry.outputs[0]).toMatchObject({ payload: 'draft', loop_intent_id: 'note' });
        expect(entry.human_steps).toHaveLength(5);
        expect(entry.human_steps.every(step => step.status === 'pending')).toBe(true);
        expect(() => buildMeetingReviewLedgerEntry({ ...record, verified_loop_intents: [] })).toThrow(/Unverified/);
    });

    it('authorizes review scope before any runtime ledger access', async () => {
        const authorize = vi.fn().mockRejectedValue(new Error('denied'));
        const ledger = { claimOrReplay: vi.fn(), save: vi.fn(), readback: vi.fn() };
        await expect(runScopedMeetingReview({
            review_package: {
                org_id: 'local',
                project_id: 'planning',
                meeting_note_summary: {},
                task_candidates: [],
                decision_candidates: [],
                follow_up_draft: {},
                promotion_candidates: [],
                loop_intent_ids: {},
            },
            loop_intent_repository: { getLoopIntent: vi.fn() },
        }, 'owner', { authorize, runtime: { ledger } })).rejects.toThrow('denied');
        expect(authorize).toHaveBeenCalledWith({ org_id: 'local', project_id: 'planning' }, 'owner');
        expect(ledger.claimOrReplay).not.toHaveBeenCalled();
    });

    it('leaves ambiguous task owners for human selection and reuses directory lookups', async () => {
        const lookup = vi.fn(async () => [
            { person_id: 'one', display_name: 'A. Sample', aliases: ['Sample'] },
            { person_id: 'two', display_name: 'B. Sample', aliases: ['Sample'] },
        ]);
        const resolve = createMeetingTaskOwnerResolver({ lookup });
        const result = await resolve({ task_candidates: [{ owner_hint: 'Sample' }, { owner_hint: 'Sample' }] },
            { org_id: 'local', project_id: 'planning' });
        expect(lookup).toHaveBeenCalledTimes(1);
        expect(result.task_candidates).toEqual(Array.from({ length: 2 }, () => expect.objectContaining({
            owner_resolution: { status: 'ambiguous' },
        })));
    });

    it('bridges matching candidate IDs with stable event identity and approval metadata', async () => {
        const ingestEvent = vi.fn(async (event: Record<string, unknown>) => event.event_id);
        const putCandidate = vi.fn(async () => {});
        const bridge = new MeetingKnowledgeEventBridge({ ingestEvent, putCandidate });
        const input = {
            packageId: 'package',
            runId: 'run',
            projectCode: 'planning',
            access: 'owner',
            sourceEvent: { event_id: 'source', occurred_at: '2026-12-03T00:00:00Z', source_pointer: 'local:transcript' },
            permissionSnapshot: { visibility: 'private' },
            reviewPackage: {
                decision_candidates: [{ id: 'decision', statement: 'Keep notes local', decision_authority: 'owner', applicability_scope: 'planning' }],
                task_candidates: [{ id: 'task', title: 'Review minutes' }],
                follow_up_draft: { id: 'draft', body: 'Here are the notes.' },
            },
            runnerResult: { decision_candidates: [{ id: 'decision' }], task_candidates: [{ id: 'task' }], follow_up_draft: { id: 'draft' } },
        };
        await expect(bridge.ingest({ ...input, runnerResult: { decision_candidates: [] } })).resolves.toMatchObject({
            status: 'partial', failure_reason: 'candidate_id_set_mismatch',
        });
        expect(ingestEvent).not.toHaveBeenCalled();
        expect(putCandidate).not.toHaveBeenCalled();
        await expect(bridge.ingest(input)).resolves.toMatchObject({ status: 'completed', decision_count: 1 });
        await bridge.ingest(input);
        expect(ingestEvent.mock.calls[0][0].event_id).toEqual(ingestEvent.mock.calls[1][0].event_id);
        expect(putCandidate).toHaveBeenCalledWith(expect.objectContaining({
            recommended_subject_type: 'follow_up', requires_approval: true,
        }), 'owner');
    });

    it('distinguishes timed and all-day calendar events on different dates', async () => {
        const service = new GoogleCalendarService({
            calendarIds: ['primary'],
            execFileImpl: async (_command, args) => {
                if (args[0] === '--version') return { stdout: 'gog v1' };
                if (args[0] === 'auth') return { stdout: '{"account":{"credentials_exists":true,"email":"owner@example.com"}}' };
                return { stdout: JSON.stringify({ items: [
                    { id: 'timed-1', summary: 'Planning', start: { dateTime: '2026-12-03T01:00:00Z' } },
                    { id: 'timed-2', summary: 'Planning', start: { dateTime: '2026-12-10T01:00:00Z' } },
                    { id: 'all-day-1', summary: 'Offsite', start: { date: '2026-12-03' } },
                    { id: 'all-day-2', summary: 'Offsite', start: { date: '2026-12-10' } },
                ] }) };
            },
        });
        const events = await service.listEvents({ from: '2026-12-03', to: '2026-12-11' });
        expect(events).toHaveLength(4);
        for (const title of ['Planning', 'Offsite']) {
            const [first, second] = events.filter(event => event.title === title);
            expect(first.start).toEqual(second.start);
            expect(isGoogleCalendarDuplicate([first], first)).toBe(true);
            expect(isGoogleCalendarDuplicate([first], second)).toBe(false);
        }
    });

    it('normalizes injected calendar responses and surfaces calendar failures', async () => {
        const execFileImpl = vi.fn(async (_command: string, args: string[]) => {
            if (args[0] === '--version') return { stdout: 'gog v1' };
            if (args[0] === 'auth') return { stdout: '{"account":{"credentials_exists":true,"email":"owner@example.com"}}' };
            if (args[2] === 'unavailable') throw new Error('calendar unavailable');
            return { stdout: JSON.stringify({ items: [
                { id: 'one', summary: 'Planning', start: { dateTime: '2026-12-03T00:00:00Z' } },
                { id: 'two', status: 'cancelled' },
            ] }) };
        });
        const service = new GoogleCalendarService({ execFileImpl, calendarIds: ['primary', 'unavailable'] });
        const result = await service.listEventsWithDiagnostics({ from: '2026-12-03', to: '2026-12-04' });
        expect(result.events).toHaveLength(1);
        expect(result.events[0]).toMatchObject({ id: 'gcal:primary:one', start: '09:00' });
        expect(isGoogleCalendarDuplicate(result.events, result.events[0])).toBe(true);
        expect(result.skippedCalendars).toEqual([
            { calendar_id: 'unavailable', reason: 'calendar_fetch_failed', message: 'calendar unavailable' },
        ]);
        await expect(service.listEventsForDate('2026-12-03')).rejects.toThrow('fetch incomplete');
    });
});
