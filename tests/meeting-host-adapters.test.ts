import { expect, it, vi } from 'vitest';
import { createGoogleCalendarService } from '../src/google-calendar-service.js';
import { createHonchoService } from '../src/honcho.js';
import { MeetingAutomationService } from '../src/meeting-automation-service.js';
import { createMeetingMinutesContextGraphPort, MeetingMinutesContextReceiptService } from '../src/meeting-minutes-context-receipt-service.js';
import { createMeetingTaskOwnerResolver } from '../src/meeting-task-owner-resolver.js';

const scope = { org_id: 'local', project_id: 'planning' };
const review_package = {
    ...scope, meeting_note_summary: {}, task_candidates: [], decision_candidates: [],
    follow_up_draft: {}, promotion_candidates: [], loop_intent_ids: {},
};

it('authorizes ingestion before resolving runtime ports and passes the authenticated scope to the core', async () => {
    const ledger = { claimOrReplay: vi.fn(), save: vi.fn(), readback: vi.fn() };
    const authorize = vi.fn().mockRejectedValueOnce(new Error('denied'));
    const ports = vi.fn(() => ({ ledger }));
    const runMeetingAutomationRuntime = vi.fn();
    const repository = { getLoopIntent: vi.fn() };
    const service = new MeetingAutomationService({
        authorize, repository, meetingAutomationRuntimePorts: ports,
        meetingAutomationCommonCore: { runMeetingAutomationRuntime },
        resolveActorId: () => 'owner',
    });
    await expect(service.ingestReviewPackage({ review_package }, 'owner')).rejects.toThrow('denied');
    expect(ports).not.toHaveBeenCalled();
    expect(runMeetingAutomationRuntime).not.toHaveBeenCalled();

    await service.ingestReviewPackage({
        orgId: scope.org_id, projectId: scope.project_id, reviewPackage: review_package,
    }, 'owner');
    expect(authorize).toHaveBeenLastCalledWith(scope, 'owner');
    expect(runMeetingAutomationRuntime).toHaveBeenCalledWith(expect.objectContaining({
        ...scope, actor_id: 'owner', loop_intent_repository: repository,
    }), { ledger });
});

it('leaves the workflow store untouched when all calendar inputs fail', async () => {
    const savePack = vi.fn();
    const createLoopIntent = vi.fn();
    const execFileImpl = vi.fn().mockRejectedValue(new Error('calendar unavailable'));
    const calendar = createGoogleCalendarService({
        env: { BRAINBASE_GOOGLE_CALENDAR_IDS: 'team,operations' }, execFileImpl,
    });
    const service = new MeetingAutomationService({
        authorize: vi.fn(), repository: { getLoopIntent: vi.fn() },
        meetingAutomationRuntimePorts: { ledger: { claimOrReplay: vi.fn(), save: vi.fn(), readback: vi.fn() } },
        workflow: { savePack, createLoopIntent, calendar, transaction: operation => operation() },
    });
    await expect(service.createCalendarLoopIntents({
        ...scope, from: '2026-12-04', to: '2026-12-05', account: 'owner@example.test',
    }, 'owner')).rejects.toMatchObject({
        details: { skipped_events: [{ calendar_id: 'team' }, { calendar_id: 'operations' }].map(
            calendar => expect.objectContaining(calendar),
        ) },
    });
    expect(savePack).not.toHaveBeenCalled();
    expect(createLoopIntent).not.toHaveBeenCalled();
});

it('uses actor-specific context receipt ports for creation and identity-bound readback', async () => {
    const ports = {
        actor: { resolve: vi.fn() }, auth: { authorize: vi.fn() }, tenant: { authorize: vi.fn() },
        project: { authorize: vi.fn() },
        repository: { get: vi.fn(), put: vi.fn(), claimOrReplay: vi.fn() },
    };
    const resolvePorts = vi.fn(() => ports);
    const create = vi.fn();
    const read = vi.fn();
    const service = new MeetingMinutesContextReceiptService(resolvePorts, {
        createMeetingMinutesContextReceipt: create,
        readMeetingMinutesContextReceipt: read,
    });
    const identity = { run_id: 'run', project_code: 'planning', transcript_sha256: 'a'.repeat(64) };
    await service.create(identity, 'creator');
    await service.get('mmctx_123', identity, 'reader');
    expect(resolvePorts.mock.calls).toEqual([['creator'], ['reader']]);
    expect(create).toHaveBeenCalledWith(identity, ports);
    expect(read).toHaveBeenCalledWith('mmctx_123', identity, ports);
});

it('restricts injected owner ranking to authorized directory matches', async () => {
    const people = [
        { person_id: 'one', display_name: 'A. Sample', aliases: ['Sample'] },
        { person_id: 'two', display_name: 'B. Sample', aliases: ['Sample'] },
    ];
    const lookup = vi.fn(async () => people);
    const selectOwner = vi.fn().mockReturnValueOnce('outside-project').mockReturnValueOnce('two');
    const resolve = createMeetingTaskOwnerResolver({ lookup }, {
        readHint: candidate => String(candidate.assignee_hint),
        selectOwner,
    });
    const input = { task_candidates: [{ assignee_hint: 'Sample' }] };
    await expect(resolve(input, scope)).resolves.toMatchObject({
        task_candidates: [{ owner_resolution: { status: 'ambiguous' } }],
    });
    await expect(resolve(input, scope)).resolves.toMatchObject({
        task_candidates: [{ selected_owner_id: 'two' }],
    });
    expect(lookup).toHaveBeenCalledWith(scope, { hint: 'Sample' });
});

it('disables Honcho without a URL and honors an injected fetch and workspace', async () => {
    const logger = { info: vi.fn() };
    const fetch = vi.fn(async () => new Response('{}', { status: 200 }));
    expect(createHonchoService({ env: {}, fetch, logger })).toBeNull();
    expect(logger.info).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();

    const client = createHonchoService({
        env: { HONCHO_API_URL: 'https://honcho.example.test', HONCHO_WORKSPACE_ID: 'project' }, fetch,
    });
    await client?.init();
    expect(fetch).toHaveBeenCalledWith('https://honcho.example.test/v3/workspaces', expect.objectContaining({
        body: JSON.stringify({ id: 'project' }),
    }));
});

it('accepts host Graph result envelopes and excludes out-of-project mention matches', async () => {
    const listGraphEntities = vi.fn(async (_access, query) => ({
        items: query.entityType === 'person' ? [
            { id: 'inside', display_name: 'Sample', project_code: 'planning' },
            { id: 'outside', display_name: 'Sample', project_code: 'other' },
        ] : [],
    }));
    const graph = createMeetingMinutesContextGraphPort({ listGraphEntities }, 'member');
    const result = await graph({
        identity: { run_id: 'run', project_code: 'planning', transcript_sha256: 'a'.repeat(64) },
        retrieval_context: { mention_candidates: [{ surface_form: 'Sample', entity_types: ['person'] }] },
    });
    expect(listGraphEntities).toHaveBeenCalledWith('member', {
        entityType: 'person', projectCode: 'planning', query: 'Sample', limit: 8,
    });
    expect(result?.graph).toEqual(expect.objectContaining({
        entities: { person: [{ id: 'inside', display_name: 'Sample', project_code: 'planning' }] },
    }));
    expect(result).toMatchObject({
        status: 'resolved',
        graph: { entities: { person: [{ id: 'inside' }] } },
        retrieval: { gaps: [] },
    });
});
