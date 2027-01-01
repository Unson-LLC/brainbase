// Access checks, terminal states, protected write-back targets and the basic limits are
// covered by companion-approval-inbox-service-boundary.test.ts.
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
        listAuditLogs: [] as unknown[]
    };
    const repository = {
        listRuns: () => [...(fixture.runs ?? [])],
        listHumanSteps: (runId: string) => [...(fixture.humanSteps?.[runId] ?? [])],
        getWorkflow: (workflowId: string) => fixture.workflows?.[workflowId],
        listOutputs: (runId: string) => [...(fixture.outputs?.[runId] ?? [])],
        listAuditLogs(args: { targetId: string; limit: number }) {
            calls.listAuditLogs.push(args);
            return [...(fixture.auditLogs?.[args.targetId] ?? [])];
        },
        listContextSnapshots: (runId: string) => [...(fixture.contextSnapshots?.[runId] ?? [])]
    };
    const projectAccessPolicy = { prepare() {}, assertProjectAccess() {}, canAccessProject: () => true };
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

    it('ignores a running run without a human signal or with a non-boolean human_waiting value', async () => {
        const { service } = createService({
            runs: [
                waitingRun('plain', { status: 'running' }),
                waitingRun('flag', { status: 'running', human_waiting: true }),
                waitingRun('truthy', { status: 'running', human_waiting: 'yes' })
            ],
            humanSteps: {
                plain: [pendingStep('s-plain')],
                flag: [pendingStep('s-flag')],
                truthy: [pendingStep('s-truthy')]
            }
        });
        const result = await service.list();
        expect(result.items.map((item: Row) => item.run_id)).toEqual(['flag']);
    });

    it('matches waiting_human status case-insensitively', async () => {
        const { service } = createService({
            runs: [waitingRun('r1', { status: 'WAITING_HUMAN' })],
            humanSteps: { r1: [pendingStep('s1')] }
        });
        expect((await service.list()).items.map((item: Row) => item.run_id)).toEqual(['r1']);
    });

    it('ignores steps that are decided or have no status', async () => {
        const { service } = createService({
            runs: [waitingRun('rejected'), waitingRun('mixed')],
            humanSteps: {
                rejected: [pendingStep('b', { status: 'rejected' })],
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
        { total: 3, limit: 4, count: 3, hasMore: false, omitted: 0 },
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
});

describe('CompanionApprovalInboxService priority and item shape', () => {
    it('keeps low priority for a write-back target that is not protected', async () => {
        const { service } = createService({
            runs: [waitingRun('r1')],
            humanSteps: { r1: [pendingStep('s1', { metadata: { write_back_target: 'notes' } })] }
        });
        expect((await service.list()).items[0].priority).toBe('low');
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

    it('summarizes a missing payload and an empty object payload', async () => {
        const { service } = createService({
            runs: [waitingRun('r1')],
            humanSteps: { r1: [pendingStep('s1')] },
            outputs: { r1: [{ id: 'o1', payload: null }, { id: 'o2', preview: '   ', payload: {} }] }
        });
        const [item] = (await service.list()).items;
        expect(item.outputs.map((output: Row) => output.summary)).toEqual(['', '[object Object]']);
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
