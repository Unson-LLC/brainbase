import { describe, expect, it } from 'vitest';

import { CompanionApprovalInboxService } from '../src/automation-run-core/companion-approval-inbox-service.js';

type Row = Record<string, any>;

interface Fixture {
    runs?: Row[];
    humanSteps?: Record<string, Row[]>;
    outputs?: Record<string, Row[]>;
    auditLogs?: Record<string, Row[]>;
    contextSnapshots?: Record<string, Row[]>;
    workflows?: Record<string, Row>;
    allowedProjects?: string[] | null;
}

interface InboxService {
    list(options?: { projectId?: string | null; limit?: number }, actor?: unknown): Promise<{
        items: Row[];
        count: number;
        has_more: boolean;
        omitted_count: number;
    }>;
}

function createService(fixture: Fixture = {}) {
    const calls = {
        prepare: [] as unknown[],
        assertProjectAccess: [] as unknown[],
        listRuns: [] as unknown[],
        listAuditLogs: [] as unknown[]
    };
    const allowed = fixture.allowedProjects ?? null;
    const repository = {
        listRuns(args: unknown) {
            calls.listRuns.push(args);
            return [...(fixture.runs ?? [])];
        },
        listHumanSteps: (runId: string) => [...(fixture.humanSteps?.[runId] ?? [])],
        getWorkflow: (workflowId: string) => fixture.workflows?.[workflowId],
        listOutputs: (runId: string) => [...(fixture.outputs?.[runId] ?? [])],
        listAuditLogs(args: { targetId: string; limit: number }) {
            calls.listAuditLogs.push(args);
            return [...(fixture.auditLogs?.[args.targetId] ?? [])];
        },
        listContextSnapshots: (runId: string) => [...(fixture.contextSnapshots?.[runId] ?? [])]
    };
    const projectAccessPolicy = {
        async prepare(actor: unknown) {
            calls.prepare.push(actor);
        },
        assertProjectAccess(projectId: string, actor: unknown) {
            calls.assertProjectAccess.push([projectId, actor]);
            if (allowed && !allowed.includes(projectId)) throw new Error(`forbidden: ${projectId}`);
        },
        canAccessProject: (projectId: string) => !allowed || allowed.includes(projectId)
    };
    // The JS module infers `projectId` as `null` from its default value, so widen the call signature here.
    const service = new CompanionApprovalInboxService({ repository, projectAccessPolicy }) as unknown as InboxService;
    return { service, calls };
}

function waitingRun(id: string, overrides: Row = {}): Row {
    return { id, workflow_id: `wf-${id}`, project_id: 'proj-a', status: 'waiting_human', ...overrides };
}

function pendingStep(id: string, overrides: Row = {}): Row {
    return { id, status: 'pending', prompt: `approve ${id}`, ...overrides };
}

describe('CompanionApprovalInboxService state boundaries', () => {
    it('returns an empty inbox when there are no runs', async () => {
        const { service } = createService();
        await expect(service.list()).resolves.toEqual({ items: [], count: 0, has_more: false, omitted_count: 0 });
    });

    it.each(['success', 'succeeded', 'cancelled', 'canceled', 'resolved', 'skipped', 'closed', 'SUCCESS', 'Closed'])(
        'excludes terminal run status %s even with a pending step',
        async (status) => {
            const { service } = createService({
                runs: [waitingRun('r1', { status, human_waiting: true })],
                humanSteps: { r1: [pendingStep('s1')] }
            });
            const result = await service.list();
            expect(result.items).toEqual([]);
        }
    );

    it('excludes runs whose closure_state is closed', async () => {
        const { service } = createService({
            runs: [waitingRun('r1', { closure_state: 'closed' })],
            humanSteps: { r1: [pendingStep('s1')] }
        });
        expect((await service.list()).count).toBe(0);
    });

    it('treats running runs as actionable only when a human signal is present', async () => {
        const { service } = createService({
            runs: [
                waitingRun('plain', { status: 'running' }),
                waitingRun('flag', { status: 'running', human_waiting: true }),
                waitingRun('action', { status: 'running', action_required: 'approve' }),
                waitingRun('none', { status: 'running', action_required: 'none' }),
                waitingRun('truthy', { status: 'running', human_waiting: 'yes' })
            ],
            humanSteps: {
                plain: [pendingStep('s-plain')],
                flag: [pendingStep('s-flag')],
                action: [pendingStep('s-action')],
                none: [pendingStep('s-none')],
                truthy: [pendingStep('s-truthy')]
            }
        });
        const result = await service.list();
        expect(result.items.map((item: Row) => item.run_id)).toEqual(['flag', 'action']);
    });

    it('matches waiting_human status case-insensitively', async () => {
        const { service } = createService({
            runs: [waitingRun('r1', { status: 'WAITING_HUMAN' })],
            humanSteps: { r1: [pendingStep('s1')] }
        });
        expect((await service.list()).items.map((item: Row) => item.run_id)).toEqual(['r1']);
    });

    it('drops actionable runs that have no pending human step left', async () => {
        const { service } = createService({
            runs: [waitingRun('decided'), waitingRun('empty'), waitingRun('mixed')],
            humanSteps: {
                decided: [pendingStep('a', { status: 'approved' }), pendingStep('b', { status: 'rejected' })],
                mixed: [pendingStep('c', { status: 'approved' }), pendingStep('d', { status: 'PENDING' }), pendingStep('e', { status: undefined })]
            }
        });
        const result = await service.list();
        expect(result.items).toHaveLength(1);
        expect(result.items[0].run_id).toBe('mixed');
        expect(result.items[0].pending_human_steps.map((step: Row) => step.id)).toEqual(['d']);
    });

    it('re-reads state on every call so a decided step leaves the inbox', async () => {
        const steps = [pendingStep('s1')];
        const { service } = createService({ runs: [waitingRun('r1')], humanSteps: { r1: steps } });
        expect((await service.list()).count).toBe(1);
        steps[0].status = 'approved';
        expect((await service.list()).count).toBe(0);
    });
});

describe('CompanionApprovalInboxService limit boundaries', () => {
    function runsFixture(total: number): Fixture {
        const runs = Array.from({ length: total }, (_, index) => waitingRun(`r${index}`));
        const humanSteps = Object.fromEntries(runs.map((run) => [run.id, [pendingStep(`s-${run.id}`)]]));
        return { runs, humanSteps };
    }

    it.each([
        { total: 3, limit: 2, count: 2, hasMore: true, omitted: 1 },
        { total: 3, limit: 3, count: 3, hasMore: false, omitted: 0 },
        { total: 3, limit: 4, count: 3, hasMore: false, omitted: 0 },
        { total: 3, limit: 0, count: 0, hasMore: true, omitted: 3 },
        { total: 0, limit: 0, count: 0, hasMore: false, omitted: 0 }
    ])('total=$total limit=$limit -> count=$count has_more=$hasMore omitted=$omitted', async ({ total, limit, count, hasMore, omitted }) => {
        const { service } = createService(runsFixture(total));
        const result = await service.list({ limit });
        expect(result.count).toBe(count);
        expect(result.items).toHaveLength(count);
        expect(result.has_more).toBe(hasMore);
        expect(result.omitted_count).toBe(omitted);
    });

    it('defaults to 100 items and reports the overflow', async () => {
        const { service } = createService(runsFixture(101));
        const result = await service.list();
        expect(result.count).toBe(100);
        expect(result.has_more).toBe(true);
        expect(result.omitted_count).toBe(1);
        expect(result.items[99].run_id).toBe('r99');
    });

    it('applies the limit after filtering, not to the raw run list', async () => {
        const fixture = runsFixture(2);
        fixture.runs!.unshift(waitingRun('done', { status: 'success' }));
        const { service, calls } = createService(fixture);
        const result = await service.list({ limit: 2 });
        expect(calls.listRuns).toEqual([{ projectId: null, limit: null }]);
        expect(result.items.map((item: Row) => item.run_id)).toEqual(['r0', 'r1']);
        expect(result.has_more).toBe(false);
    });
});

describe('CompanionApprovalInboxService project access', () => {
    it('prepares the policy and skips assertion when no project is given', async () => {
        const actor = { id: 'user-1' };
        const { service, calls } = createService();
        await service.list({}, actor);
        expect(calls.prepare).toEqual([actor]);
        expect(calls.assertProjectAccess).toEqual([]);
    });

    it('rejects a project the actor cannot access before reading runs', async () => {
        const { service, calls } = createService({ allowedProjects: ['proj-a'] });
        await expect(service.list({ projectId: 'proj-x' })).rejects.toThrow('forbidden: proj-x');
        expect(calls.listRuns).toEqual([]);
    });

    it('forwards the project filter and hides runs from inaccessible projects', async () => {
        const { service, calls } = createService({
            allowedProjects: ['proj-a'],
            runs: [waitingRun('ok'), waitingRun('hidden', { project_id: 'proj-b' })],
            humanSteps: { ok: [pendingStep('s1')], hidden: [pendingStep('s2')] }
        });
        const result = await service.list({ projectId: 'proj-a' });
        expect(calls.listRuns).toEqual([{ projectId: 'proj-a', limit: null }]);
        expect(result.items.map((item: Row) => item.run_id)).toEqual(['ok']);
    });
});

describe('CompanionApprovalInboxService priority and item shape', () => {
    it.each([
        { name: 'failed run', run: { status: 'failed', human_waiting: true }, steps: 1, outputs: [], expected: 'high' },
        { name: 'high-risk step target', run: {}, steps: 1, stepMeta: { write_back_target: 'task_store' }, outputs: [], expected: 'high' },
        { name: 'high-risk output target', run: {}, steps: 1, outputs: [{ id: 'o1', metadata: { write_back_target: 'external_message_draft' } }], expected: 'high' },
        { name: 'two pending steps', run: {}, steps: 2, outputs: [], expected: 'medium' },
        { name: 'one pending step', run: {}, steps: 1, outputs: [], expected: 'low' },
        { name: 'unknown target', run: {}, steps: 1, stepMeta: { write_back_target: 'notes' }, outputs: [], expected: 'low' }
    ])('$name -> $expected', async ({ run, steps, stepMeta, outputs, expected }) => {
        const { service } = createService({
            runs: [waitingRun('r1', run)],
            humanSteps: { r1: Array.from({ length: steps }, (_, index) => pendingStep(`s${index}`, { metadata: stepMeta })) },
            outputs: { r1: outputs }
        });
        const [item] = (await service.list()).items;
        expect(item.priority).toBe(expected);
    });

    it('builds a fully defaulted item from a minimal run', async () => {
        const { service, calls } = createService({
            runs: [{ id: 'run/1', status: 'waiting_human' }],
            humanSteps: { 'run/1': [{ id: 's1', status: 'pending' }] }
        });
        const [item] = (await service.list()).items;
        expect(calls.listAuditLogs).toEqual([{ targetId: 'run/1', limit: 20 }]);
        expect(item).toMatchObject({
            id: 'approval_run/1',
            kind: 'workflow_approval',
            title: 'run/1',
            summary: '1件の承認待ち、0件のoutput',
            priority: 'low',
            owner_id: null,
            action_kind: 'approval',
            workflow_id: undefined,
            workflow_name: undefined,
            api_path: '/api/workflow-runs/run%2F1',
            project_id: null,
            org_id: null,
            case_scope: null,
            created_at: null,
            updated_at: null,
            source_url: null,
            outputs: [],
            context: [],
            audit_refs: [],
            evidence: [],
            metadata: { meeting_identity: null, source_event: null, stop_conditions: [] }
        });
        expect(item.pending_human_steps[0]).toMatchObject({
            id: 's1',
            prompt: '',
            status: 'pending',
            approval_kind: 'approval',
            write_back_target: null,
            protects: [],
            loop_intent_id: null
        });
    });

    it('resolves title, owner and timestamps in fallback order', async () => {
        const { service } = createService({
            runs: [
                waitingRun('r1', { started_at: '2026-01-01T00:00:00Z', finished_at: '2026-01-02T00:00:00Z' }),
                waitingRun('r2', { metadata: { title: 'Meta title', owner_id: 'meta-owner' }, created_at: '2026-02-01T00:00:00Z' })
            ],
            humanSteps: {
                r1: [pendingStep('s1', { requested_to: 'step-owner' })],
                r2: [pendingStep('s2')]
            },
            workflows: { 'wf-r1': { name: 'Workflow One', owner_id: 'wf-owner' } }
        });
        const [first, second] = (await service.list()).items;
        expect(first).toMatchObject({
            title: 'Workflow One',
            workflow_name: 'Workflow One',
            owner_id: 'step-owner',
            created_at: '2026-01-01T00:00:00Z',
            updated_at: '2026-01-02T00:00:00Z'
        });
        expect(second).toMatchObject({
            title: 'Meta title',
            workflow_name: 'wf-r2',
            owner_id: 'meta-owner',
            created_at: '2026-02-01T00:00:00Z',
            updated_at: '2026-02-01T00:00:00Z'
        });
    });

    it('summarizes outputs at the 240-character boundary', async () => {
        const long = 'x'.repeat(300);
        const { service } = createService({
            runs: [waitingRun('r1')],
            humanSteps: { r1: [pendingStep('s1')] },
            outputs: {
                r1: [
                    { id: 'o1', preview: `  ${long}  ` },
                    { id: 'o2', payload: [1, 2, 3] },
                    { id: 'o3', payload: { a: 1, b: 2, c: 3, d: 4, e: 5, f: 6, g: 7 } },
                    { id: 'o4', payload: long },
                    { id: 'o5', payload: null },
                    { id: 'o6', preview: '   ', payload: {} }
                ]
            }
        });
        const [item] = (await service.list()).items;
        expect(item.outputs.map((output: Row) => output.summary)).toEqual([
            'x'.repeat(240),
            '3件',
            'a, b, c, d, e, f',
            'x'.repeat(240),
            '',
            '[object Object]'
        ]);
        expect(item.summary).toBe('1件の承認待ち、6件のoutput');
    });

    it('keeps only audit log ids that are present in audit_refs', async () => {
        const { service } = createService({
            runs: [waitingRun('r1')],
            humanSteps: { r1: [pendingStep('s1')] },
            auditLogs: { r1: [{ id: 'log-1', action: 'created' }, { action: 'no-id' }] }
        });
        const [item] = (await service.list()).items;
        expect(item.audit_refs).toEqual(['log-1']);
        expect(item.evidence.map((entry: Row) => entry.summary)).toEqual(['created', 'no-id']);
    });
});
