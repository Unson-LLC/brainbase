import { describe, expect, it } from 'vitest';

import { WORKFLOW_RUN_STATUSES, WorkflowRunner } from '../src/automation-run-core/workflow-runner.js';

type Row = Record<string, any>;

// In-memory stub of the repository port. Every call is appended to `calls` so tests can
// check the order in which the runner creates and moves runs, steps and audit entries.
function createStubRepository(options: { lock?: 'granted' | 'held' | 'absent'; transaction?: boolean; failCreateRun?: boolean } = {}) {
    const calls: { method: string; args: any }[] = [];
    const runs = new Map<string, Row>();
    const steps = new Map<string, Row>();
    const humanSteps: Row[] = [];
    const outputs: Row[] = [];
    const snapshots: Row[] = [];
    const audit: Row[] = [];
    let transactions = 0;
    const record = (method: string, args: any) => calls.push({ method, args: structuredClone(args) });

    const repository: Row = {
        createRun(input: Row) {
            record('createRun', input);
            if (options.failCreateRun) throw new Error('createRun failed');
            const row = { ...input };
            runs.set(row.id, row);
            return { ...row };
        },
        updateRun(id: string, patch: Row) {
            record('updateRun', { id, patch });
            const row = { ...runs.get(id), ...patch };
            runs.set(id, row);
            return { ...row };
        },
        createRunStep(input: Row) {
            record('createRunStep', input);
            steps.set(input.id, { ...input });
            return { ...input };
        },
        updateRunStep(id: string, patch: Row) {
            record('updateRunStep', { id, patch });
            const row = { ...steps.get(id), ...patch };
            steps.set(id, row);
            return { ...row };
        },
        createContextSnapshot(input: Row) {
            record('createContextSnapshot', input);
            snapshots.push({ ...input });
            return { ...input };
        },
        createHumanStep(input: Row) {
            record('createHumanStep', input);
            humanSteps.push({ ...input });
            return { ...input };
        },
        createOutput(input: Row) {
            record('createOutput', input);
            outputs.push({ ...input });
            return { ...input };
        },
        writeAuditLog(input: Row) {
            record('writeAuditLog', input);
            audit.push({ ...input });
        },
        releaseWorkflowLock(input: Row) {
            record('releaseWorkflowLock', input);
        }
    };
    if (options.lock !== 'absent') {
        repository.acquireWorkflowLock = (input: Row) => {
            record('acquireWorkflowLock', input);
            return options.lock === 'held' ? null : { ...input };
        };
    }
    if (options.transaction !== false) {
        repository.transaction = (callback: () => any) => {
            transactions += 1;
            return callback();
        };
    }
    return {
        repository,
        calls,
        runs,
        steps,
        humanSteps,
        outputs,
        snapshots,
        audit,
        methods: () => calls.map((call) => call.method),
        transactions: () => transactions
    };
}

function workflow(overrides: Row = {}) {
    return {
        id: 'wf-alpha',
        name: 'Alpha workflow',
        project_id: 'proj-a',
        owner_id: 'owner-1',
        ...overrides
    };
}

function runnerWith(handler?: (...args: any[]) => any, stubOptions = {}) {
    const stub = createStubRepository(stubOptions);
    const handlers: Row = {};
    const invocations: any[] = [];
    if (handler) {
        handlers['wf-alpha'] = async (ctx: any, wf: any) => {
            invocations.push({ ctx, wf });
            return handler(ctx, wf);
        };
    }
    const runner = new WorkflowRunner({ repository: stub.repository, handlers });
    return { runner, stub, invocations };
}

describe('WORKFLOW_RUN_STATUSES', () => {
    it('is a Set of exactly the eight run statuses', () => {
        expect(WORKFLOW_RUN_STATUSES).toBeInstanceOf(Set);
        expect([...WORKFLOW_RUN_STATUSES]).toEqual([
            'queued',
            'running',
            'success',
            'failed',
            'skipped',
            'waiting_human',
            'needs_action',
            'cancelled'
        ]);
    });

    it('does not accept near-miss spellings or other casing', () => {
        for (const value of ['canceled', 'SUCCESS', 'error', 'completed', 'pending', '', undefined]) {
            expect(WORKFLOW_RUN_STATUSES.has(value as any)).toBe(false);
        }
    });
});

describe('WorkflowRunner input and lock boundary', () => {
    it('rejects a workflow without an id before touching the repository', async () => {
        for (const bad of [undefined, null, {}, { id: '' }]) {
            const { runner, stub } = runnerWith(() => ({}));
            await expect(runner.runWorkflow(bad as any)).rejects.toThrow('workflow.id is required');
            expect(stub.calls).toEqual([]);
        }
    });

    it('records a closed skipped run and never calls the handler when the lock is held', async () => {
        const { runner, stub, invocations } = runnerWith(() => ({}), { lock: 'held' });
        const { run, result } = await runner.runWorkflow(workflow(), { runId: 'run-1', actorId: 'actor-9' });

        expect(invocations).toHaveLength(0);
        expect(stub.methods()).toEqual(['acquireWorkflowLock', 'createRun', 'writeAuditLog']);
        expect(run).toMatchObject({
            id: 'run-1',
            status: 'skipped',
            closure_state: 'closed',
            action_required: 'rerun',
            human_waiting: false,
            duration_ms: 0,
            started_by: 'actor-9',
            message: "Workflow 'wf-alpha' is already running"
        });
        expect(result).toEqual({ status: 'skipped', message: "Workflow 'wf-alpha' is already running" });
        expect(stub.audit[0]).toMatchObject({ action: 'workflow.run.skipped_locked', target_id: 'run-1' });
        expect(stub.transactions()).toBe(1);
    });

    it('asks for the lock with the run id and a ttl of at least the timeout', async () => {
        const { runner, stub } = runnerWith(() => ({}));
        await runner.runWorkflow(workflow({ timeout_ms: 600000 }), { runId: 'run-1', lockTtlMs: 1000 });
        expect(stub.calls[0]).toEqual({
            method: 'acquireWorkflowLock',
            args: { workspace_id: 'default', workflow_id: 'wf-alpha', locked_by: 'run-1', ttl_ms: 600000 }
        });

        const second = runnerWith(() => ({}));
        await second.runner.runWorkflow(workflow({ timeout_ms: 1000 }), { runId: 'run-2', lockTtlMs: 900000 });
        expect(second.stub.calls[0].args.ttl_ms).toBe(900000);
    });

    it('runs without a lock port and without a transaction port', async () => {
        const { runner, stub } = runnerWith(() => ({ status: 'success' }), { lock: 'absent', transaction: false });
        const { run } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run.status).toBe('success');
        expect(stub.methods()[0]).toBe('createRun');
        expect(stub.transactions()).toBe(0);
    });

    it('releases the lock and rethrows when creating the run fails', async () => {
        const { runner, stub, invocations } = runnerWith(() => ({}), { failCreateRun: true });
        await expect(runner.runWorkflow(workflow(), { runId: 'run-1' })).rejects.toThrow('createRun failed');
        expect(invocations).toHaveLength(0);
        expect(stub.methods()).toEqual(['acquireWorkflowLock', 'createRun', 'releaseWorkflowLock']);
        expect(stub.calls[2].args).toEqual({ workspace_id: 'default', workflow_id: 'wf-alpha', locked_by: 'run-1' });
    });

    it('generates a run_ prefixed id when none is given', async () => {
        const { runner } = runnerWith(() => ({}));
        const { run } = await runner.runWorkflow(workflow());
        expect(run.id).toMatch(/^run_[0-9a-f-]{36}$/);
    });
});

describe('WorkflowRunner step transitions', () => {
    it('moves run and step from running to success in order and releases the lock last', async () => {
        const { runner, stub } = runnerWith(() => ({ status: 'success', message: 'done', data: { n: 1 }, outputCount: 1 }));
        const { run, result } = await runner.runWorkflow(workflow(), { runId: 'run-1' });

        expect(stub.methods()).toEqual([
            'acquireWorkflowLock',
            'createRun',
            'createRunStep',
            'createOutput',
            'updateRun',
            'updateRunStep',
            'writeAuditLog',
            'releaseWorkflowLock'
        ]);
        expect(stub.calls[1].args).toMatchObject({ status: 'running', closure_state: 'open', action_required: 'none' });
        expect(stub.calls[2].args).toMatchObject({ step_key: 'run', step_name: 'Run workflow', status: 'running', workflow_run_id: 'run-1' });
        expect(run).toMatchObject({ status: 'success', closure_state: 'closed', action_required: 'none', output_count: 1, message: 'done', data_preview: '{"n":1}' });
        expect(result).toMatchObject({ status: 'success', outputCount: 1, actionRequired: 'none', humanStep: null });
        const [step] = [...stub.steps.values()];
        expect(step).toMatchObject({ status: 'success', action_required: 'none', output_count: 1 });
        expect(stub.audit.at(-1)).toMatchObject({ action: 'workflow.run.finished', after: { status: 'success', closure_state: 'closed' } });
        expect(stub.outputs[0]).toMatchObject({ type: 'result', title: 'done', preview: '{"n":1}', metadata: { output_count: 1 } });
        expect(stub.transactions()).toBe(2);
    });

    it('creates exactly one step per run (no multi-step sequence)', async () => {
        const { runner, stub } = runnerWith(() => ({}));
        await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(stub.methods().filter((m) => m === 'createRunStep')).toHaveLength(1);
    });

    it('treats an empty handler result as success without an output', async () => {
        const { runner, stub } = runnerWith(() => undefined);
        const { run } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run).toMatchObject({ status: 'success', closure_state: 'closed', output_count: 0, message: null, data_preview: null });
        expect(stub.outputs).toHaveLength(0);
    });

    it('creates an output when only outputCount is positive', async () => {
        const { runner, stub } = runnerWith(() => ({ outputCount: 2 }));
        await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(stub.outputs).toHaveLength(1);
        expect(stub.outputs[0]).toMatchObject({ title: 'Alpha workflow output', preview: null });
    });

    it('truncates a long data preview at 1000 characters', async () => {
        const { runner } = runnerWith(() => ({ data: 'x'.repeat(2000) }));
        const { run } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run.data_preview).toHaveLength(1003);
        expect(run.data_preview.endsWith('...')).toBe(true);
    });

    it.each([
        ['success', 'closed'],
        ['skipped', 'closed'],
        ['failed', 'needs_action'],
        ['needs_action', 'needs_action'],
        ['cancelled', 'needs_action'],
        ['queued', 'needs_action'],
        ['running', 'needs_action']
    ])('keeps handler status %s and derives closure_state %s', async (status, closure) => {
        const { runner, stub } = runnerWith(() => ({ status }));
        const { run } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run.status).toBe(status);
        expect(run.closure_state).toBe(closure);
        expect([...stub.steps.values()][0].status).toBe(status);
    });

    it('maps an unknown handler status to success', async () => {
        const { runner } = runnerWith(() => ({ status: 'canceled' }));
        const { run, result } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run.status).toBe('success');
        expect(run.closure_state).toBe('closed');
        expect(result.status).toBe('canceled');
    });

    it('lets the handler override closure_state', async () => {
        const { runner } = runnerWith(() => ({ status: 'failed', closureState: 'closed', actionRequired: 'none' }));
        const { run } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run).toMatchObject({ status: 'failed', closure_state: 'closed' });
    });

    it('stops at failed with check_error when the handler throws, and still releases the lock', async () => {
        const { runner, stub } = runnerWith(() => {
            throw new Error('boom');
        });
        const outcome = await runner.runWorkflow(workflow(), { runId: 'run-1' });

        expect(outcome).toEqual({ run: expect.any(Object), error: 'boom' });
        expect(outcome.run).toMatchObject({ status: 'failed', closure_state: 'needs_action', action_required: 'check_error', error_message: 'boom' });
        expect([...stub.steps.values()][0]).toMatchObject({ status: 'failed', action_required: 'check_error', error_message: 'boom' });
        expect(stub.outputs).toHaveLength(0);
        expect(stub.methods()).toEqual([
            'acquireWorkflowLock',
            'createRun',
            'createRunStep',
            'updateRun',
            'updateRunStep',
            'writeAuditLog',
            'releaseWorkflowLock'
        ]);
        expect(stub.audit.at(-1)).toMatchObject({ action: 'workflow.run.failed', after: { error_message: 'boom', timeout: false } });
    });

    it('stringifies a non-Error rejection into error_message', async () => {
        const { runner } = runnerWith(() => Promise.reject('plain reason'));
        const { run } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run.error_message).toBe('plain reason');
    });

    it('fails on timeout and keeps the lock until the handler settles', async () => {
        let settle!: () => void;
        const pending = new Promise<Row>((resolve) => {
            settle = () => resolve({ status: 'success' });
        });
        const { runner, stub } = runnerWith(() => pending);
        const { run, error } = await runner.runWorkflow(workflow({ timeout_ms: 20 }), { runId: 'run-1' });

        expect(error).toBe('Workflow timed out after 20ms');
        expect(run).toMatchObject({ status: 'failed', action_required: 'check_error' });
        expect(stub.audit.at(-1)).toMatchObject({ action: 'workflow.run.failed', after: { timeout: true } });
        expect(stub.methods()).not.toContain('releaseWorkflowLock');

        settle();
        await pending;
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(stub.methods().filter((m) => m === 'releaseWorkflowLock')).toHaveLength(1);
        expect(stub.runs.get('run-1')?.status).toBe('failed');
    });

    it('does not apply a timeout when timeout_ms is zero or negative', async () => {
        for (const timeout of [0, -5]) {
            const { runner } = runnerWith(() => new Promise((resolve) => setTimeout(() => resolve({ status: 'success' }), 30)));
            const { run } = await runner.runWorkflow(workflow({ timeout_ms: timeout }), { runId: 'run-1' });
            expect(run.status).toBe('success');
        }
    });

    it('marks needs_action when no handler is registered for the key', async () => {
        const { runner, stub } = runnerWith();
        const { run } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run).toMatchObject({
            status: 'needs_action',
            closure_state: 'needs_action',
            action_required: 'update_input',
            message: 'No workflow handler registered for wf-alpha'
        });
        expect(stub.methods()).toContain('releaseWorkflowLock');
    });

    it('resolves the handler by implementation_key before the workflow id', async () => {
        const stub = createStubRepository();
        const seen: string[] = [];
        const runner = new WorkflowRunner({
            repository: stub.repository,
            handlers: { 'wf-alpha': async () => { seen.push('id'); return {}; } }
        });
        runner.registerHandler('impl-x', async () => {
            seen.push('impl');
            return {};
        });
        await runner.runWorkflow(workflow({ implementation_key: 'impl-x' }), { runId: 'run-1' });
        expect(seen).toEqual(['impl']);
    });

    it('passes run fields and resolved context to the handler', async () => {
        const { runner, invocations } = runnerWith(() => ({}));
        await runner.runWorkflow(
            workflow({ context_sources: [{ source_type: 'doc', source_ref: 'doc-1' }] }),
            { runId: 'run-1', workspaceId: 'ws-1', triggerType: 'schedule', env: 'staging', dryRun: true, actorId: 'actor-1' }
        );
        expect(invocations).toHaveLength(1);
        expect(invocations[0].ctx).toMatchObject({
            workspaceId: 'ws-1',
            projectId: 'proj-a',
            workflowId: 'wf-alpha',
            runId: 'run-1',
            triggerType: 'schedule',
            env: 'staging',
            dryRun: true,
            actorId: 'actor-1',
            humanStepResolution: null
        });
        expect(invocations[0].ctx.resolvedContext).toHaveLength(1);
        expect(invocations[0].ctx.resolvedContext[0]).toMatchObject({ source_type: 'doc', source_ref: 'doc-1', permission: 'read', item_count: 0 });
    });
});

describe('WorkflowRunner context boundary', () => {
    it('writes one snapshot per context source inside the creating transaction', async () => {
        const { runner, stub } = runnerWith(() => ({}));
        await runner.runWorkflow(
            workflow({ context_sources: [{ type: 'a', source_ref: 'r1' }, { source_type: 'b', source_ref: 'r2', required: true }] }),
            { runId: 'run-1' }
        );
        expect(stub.methods().slice(0, 5)).toEqual([
            'acquireWorkflowLock',
            'createRun',
            'createRunStep',
            'createContextSnapshot',
            'createContextSnapshot'
        ]);
        expect(stub.snapshots.map((s) => s.source_type)).toEqual(['a', 'b']);
        expect(stub.snapshots[0].content_hash).toMatch(/^h\d+$/);
    });

    it('ignores context_sources that are not an array', async () => {
        const { runner, stub } = runnerWith(() => ({}));
        await runner.runWorkflow(workflow({ context_sources: { source_ref: 'x' } }), { runId: 'run-1' });
        expect(stub.snapshots).toHaveLength(0);
    });

    it.each([
        ['without source_ref', { source_type: 'doc', required: true }, 'doc'],
        ['marked unavailable', { source_type: 'doc', source_ref: 'doc-9', required: true, available: false }, 'doc-9']
    ])('stops at needs_action before the handler when a required source is %s', async (_label, source, named) => {
        const { runner, stub, invocations } = runnerWith(() => ({}));
        const { run, result } = await runner.runWorkflow(workflow({ context_sources: [source] }), { runId: 'run-1' });

        expect(invocations).toHaveLength(0);
        expect(run).toMatchObject({ status: 'needs_action', closure_state: 'needs_action', action_required: 'update_input' });
        expect(result).toEqual({ status: 'needs_action', message: `Required context missing: ${named}` });
        expect([...stub.steps.values()][0]).toMatchObject({ status: 'needs_action', action_required: 'update_input' });
        expect(stub.audit.at(-1)).toMatchObject({ action: 'workflow.run.needs_action' });
        expect(stub.methods().at(-1)).toBe('releaseWorkflowLock');
    });

    it('does not stop for an optional source that is missing', async () => {
        const { runner, invocations } = runnerWith(() => ({}));
        const { run } = await runner.runWorkflow(workflow({ context_sources: [{ source_type: 'doc', available: false }] }), { runId: 'run-1' });
        expect(invocations).toHaveLength(1);
        expect(run.status).toBe('success');
    });
});

describe('WorkflowRunner human step boundary', () => {
    it('waits for a human before the handler when hitl_policy is set', async () => {
        const { runner, stub, invocations } = runnerWith(() => ({}));
        const { run, result, humanStep } = await runner.runWorkflow(
            workflow({ hitl_policy: 'Approve_Before_Run', default_approver_id: 'approver-1' }),
            { runId: 'run-1' }
        );

        expect(invocations).toHaveLength(0);
        expect(run).toMatchObject({ status: 'waiting_human', closure_state: 'open', human_waiting: true, action_required: 'approve' });
        expect(result).toEqual({ status: 'waiting_human', actionRequired: 'approve', message: 'Human approval required by policy: Approve_Before_Run' });
        expect(humanStep).toMatchObject({ step_type: 'approval', requested_to: 'approver-1', prompt: 'Approve Alpha workflow', reason: 'Approve_Before_Run' });
        expect([...stub.steps.values()][0]).toMatchObject({ status: 'waiting_human', action_required: 'approve' });
        expect(stub.methods().at(-1)).toBe('releaseWorkflowLock');
    });

    it.each(['none', 'NONE', undefined])('runs the handler when hitl_policy is %s', async (policy) => {
        const { runner, invocations } = runnerWith(() => ({}));
        await runner.runWorkflow(workflow({ hitl_policy: policy }), { runId: 'run-1' });
        expect(invocations).toHaveLength(1);
    });

    it('skips the policy gate for a dry run', async () => {
        const { runner, invocations } = runnerWith(() => ({}));
        const { run } = await runner.runWorkflow(workflow({ hitl_policy: 'always' }), { runId: 'run-1', dryRun: true });
        expect(invocations).toHaveLength(1);
        expect(run).toMatchObject({ status: 'success', dry_run: true });
    });

    it('resumes past the policy gate with a human_resume step', async () => {
        const { runner, stub, invocations } = runnerWith(() => ({}));
        const resolution = { decision: 'approved' };
        await runner.runWorkflow(workflow({ hitl_policy: 'always' }), { runId: 'run-1', humanStepResolution: resolution });
        expect(invocations).toHaveLength(1);
        expect(invocations[0].ctx.humanStepResolution).toEqual(resolution);
        expect(stub.calls.find((c) => c.method === 'createRunStep')?.args).toMatchObject({ step_key: 'human_resume', step_name: 'Human resume' });
    });

    it('moves to waiting_human when the handler returns status waiting_human', async () => {
        const { runner, stub } = runnerWith(() => ({ status: 'waiting_human', message: 'please review' }));
        const { run, humanStep } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run).toMatchObject({ status: 'waiting_human', closure_state: 'open', human_waiting: true, action_required: 'approve', message: 'please review' });
        expect(humanStep).toMatchObject({ step_type: 'approval', prompt: 'please review', reason: 'hitl_policy', requested_to: 'owner-1' });
        expect(stub.outputs).toHaveLength(0);
        expect(stub.methods().at(-1)).toBe('releaseWorkflowLock');
    });

    it('takes the human step from the handler result and keeps its action', async () => {
        const { runner, stub } = runnerWith(() => ({
            status: 'success',
            actionRequired: 'review',
            humanStep: { stepType: 'input', prompt: 'fill in', reason: 'missing' }
        }));
        const { run, humanStep } = await runner.runWorkflow(workflow(), { runId: 'run-1' });
        expect(run).toMatchObject({ status: 'waiting_human', action_required: 'review' });
        expect(humanStep).toMatchObject({ step_type: 'input', prompt: 'fill in', reason: 'missing' });
        expect([...stub.steps.values()][0]).toMatchObject({ status: 'waiting_human', action_required: 'review' });
    });
});
