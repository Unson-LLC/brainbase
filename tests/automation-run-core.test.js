import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import {
    AutomationRunService,
    createAutomationRunService
} from '../src/automation-run.js';
import {
    AutomationRunService as PublicRunService,
    createOssAutomationRunService,
    createAutomationRuntimeServices,
    createBrainbaseAliveWorkflow,
    createDefaultWorkflowHandlers,
    InMemoryWorkflowCheckpointRepository,
    InMemoryWorkflowRepository,
    JsonFileWorkflowRepository,
    PostgresWorkflowCheckpointRepository,
    reviewLoopPackDesign,
    WorkflowRunner
} from '../src/automation-run-core/index.js';

function setup(repository = new InMemoryWorkflowRepository(), runPorts) {
    const projectAccessPolicy = {
        prepare: async () => {},
        assertProjectAccess(projectId, actor) {
            if (!this.canAccessProject(projectId, actor)) throw new Error('Forbidden');
        },
        assertProjectSelectable: async () => {},
        assertOrgReferenceAllowed() {},
        canAccessProject: (projectId, actor) => actor.projectId === projectId || actor.projectCodes?.includes(projectId),
        canManageGlobalWorkflowTemplate: () => false,
        canAccessGlobalWorkflowTemplate: () => false
    };
    const runner = new WorkflowRunner({ repository, handlers: createDefaultWorkflowHandlers() });
    const services = createAutomationRuntimeServices({ repository, projectAccessPolicy, runner, runPorts });
    return { repository, runner, ...services };
}

describe('automation run core', () => {
    it('shares the existing portable run service and factory', () => {
        expect(PublicRunService).toBe(AutomationRunService);
        expect(createOssAutomationRunService).toBe(createAutomationRunService);
    });

    it('seeds defaults idempotently and executes the registered workflow', async () => {
        const { repository, runner, automationRuntimeDefaultsService } = setup();
        await Promise.all([automationRuntimeDefaultsService.ensure(), automationRuntimeDefaultsService.ensure()]);
        expect(repository.listWorkflows()).toHaveLength(1);
        const { run } = await runner.runWorkflow(repository.getWorkflow('brainbase-alive'));
        expect(run.status).toBe('success');
        expect(repository.listOutputs(run.id)).toHaveLength(1);
    });

    it('scopes catalog mutations and the approval inbox through the supplied policy', async () => {
        const { repository, runner, agentControlCatalogService, companionApprovalInboxService } = setup();
        const actor = { projectId: 'alpha' };
        const agent = { project_id: 'alpha', org_id: 'local', role_archetype_id: 'reviewer' };
        await expect(agentControlCatalogService.createRoleAgentInstance(agent, {})).rejects.toThrow('Forbidden');
        await agentControlCatalogService.createRoleAgentInstance(agent, actor);
        expect((await agentControlCatalogService.listRoleAgentInstances({}, actor)).role_agent_instances).toHaveLength(1);
        await expect(agentControlCatalogService.createWorkflowTemplate({ name: 'Global' }, actor)).rejects.toThrow();

        const workflow = { ...createBrainbaseAliveWorkflow({ projectId: 'alpha' }), hitl_policy: 'required' };
        repository.upsertWorkflow(workflow);
        const { run } = await runner.runWorkflow(workflow);
        expect(run.status).toBe('waiting_human');
        expect((await companionApprovalInboxService.list({}, actor)).items).toEqual([
            expect.objectContaining({ run_id: run.id, project_id: 'alpha' })
        ]);
        expect((await companionApprovalInboxService.list({}, { projectId: 'beta' })).items).toEqual([]);
    });

    it('records a loop intent for a binding in the authorized project', async () => {
        const { agentControlCatalogService: catalog, loopIntentService } = setup();
        const scope = { org_id: 'local', project_id: 'alpha' };
        const actor = { projectId: 'alpha' };
        const { role_agent_instance: agent } = await catalog.createRoleAgentInstance({
            ...scope, role_archetype_id: 'reviewer'
        }, actor);
        const { workflow_template: template } = await catalog.createWorkflowTemplate({
            ...scope, name: 'Review'
        }, actor);
        const { workflow_binding: binding } = await catalog.createWorkflowBinding({
            ...scope, role_agent_instance_id: agent.id, workflow_template_id: template.id
        }, actor);
        const { loop_intent: intent } = await loopIntentService.create({
            ...scope, workflow_binding_id: binding.id, input_payload: { draft: "private" }
        }, actor);
        const { loop_intents: listed } = await loopIntentService.list({}, actor);
        expect(listed).toEqual([expect.objectContaining({ id: intent.id })]);
        expect(listed[0]).not.toHaveProperty('input_payload');
        expect((await loopIntentService.list({}, { projectId: 'beta' })).loop_intents).toEqual([]);
    });

    it('runs, reads and retries workflows through the injected access policy', async () => {
        const { automationRunService } = setup();
        await expect(automationRunService.runWorkflow('brainbase-alive')).rejects.toThrow('Forbidden');
        const actor = { sub: 'owner', projectCodes: ['general'] };
        const { run } = await automationRunService.runWorkflow('brainbase-alive', {
            actorId: actor.sub, projectCodes: actor.projectCodes
        });
        await expect(automationRunService.getRun(run.id, {})).rejects.toThrow('Forbidden');
        expect((await automationRunService.getRun(run.id, actor)).outputs).toHaveLength(1);
        const retry = await automationRunService.rerun(run.id, {}, actor);
        expect(retry.run).toMatchObject({ parent_run_id: run.id, status: 'success' });
    });

    it('authorizes human decisions and uses the injected approval-only rule', async () => {
        const assertHumanStepAccess = vi.fn((step, actor) => {
            if (actor.sub !== 'approver') throw new Error('Approver required');
        });
        const { repository, automationRunService, companionApprovalInboxService } = setup(undefined, {
            assertHumanStepAccess,
            approvalOnlyWorkflows: new Map([['brainbase-alive', { label: 'Smoke approval', prefix: 'workflow.smoke' }]])
        });
        repository.upsertWorkflow({ ...createBrainbaseAliveWorkflow(), hitl_policy: 'required' });
        const actor = { sub: 'approver', projectCodes: ['general'] };
        const { run } = await automationRunService.runWorkflow('brainbase-alive', {
            actorId: actor.sub, projectCodes: actor.projectCodes
        });
        expect((await companionApprovalInboxService.list({}, actor)).items).toHaveLength(1);
        const [step] = repository.listHumanSteps(run.id);
        await expect(automationRunService.resolveHumanStep(step.id, {}, { ...actor, sub: 'other' }))
            .rejects.toThrow('Approver required');
        const result = await automationRunService.resolveHumanStep(step.id, {}, actor);
        expect(result.human_step.status).toBe('approved');
        expect(result.resumed_run).toMatchObject({ id: run.id, status: 'success' });
        expect((await companionApprovalInboxService.list({}, actor)).items).toEqual([]);
    });

    it('reads a JSON ledger across instances without losing concurrent writes', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'brainbase-workflow-'));
        try {
            const filePath = join(dir, 'ledger.json');
            const first = new JsonFileWorkflowRepository({ filePath });
            const second = new JsonFileWorkflowRepository({ filePath });
            await Promise.all([
                first.transaction(() => first.upsertWorkflow({ ...createBrainbaseAliveWorkflow(), id: 'one' })),
                second.transaction(() => second.upsertWorkflow({ ...createBrainbaseAliveWorkflow(), id: 'two' }))
            ]);
            await first.sync();
            expect(first.listWorkflows().map(({ id }) => id).sort()).toEqual(['one', 'two']);
            const { automationRunService } = setup(second);
            const { run } = await automationRunService.runWorkflow('one', { projectCodes: ['general'] });
            await first.sync();
            expect(first.getRun(run.id).status).toBe('success');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('awaits the workflow lock port and keeps a contended run from executing', async () => {
        const repository = new InMemoryWorkflowRepository();
        repository.acquireWorkflowLock = vi.fn().mockResolvedValue(null);
        const handler = vi.fn();
        const runner = new WorkflowRunner({ repository, handlers: { 'brainbase-alive': handler } });
        const { run } = await runner.runWorkflow(createBrainbaseAliveWorkflow());
        expect(run.status).toBe('skipped');
        expect(handler).not.toHaveBeenCalled();
    });

    it('delegates external run identity to the durable execution port', async () => {
        const externalRunService = { start: vi.fn().mockResolvedValue({ replayed: true }) };
        const { automationRunService } = setup(undefined, { externalRunService });
        await expect(automationRunService.runWorkflow('scheduled', {
            externalRunId: 'delivery-1', organizationId: 'tenant', input: { source: 'test' }
        })).resolves.toEqual({ replayed: true });
        expect(externalRunService.start).toHaveBeenCalledWith(expect.objectContaining({
            workflowId: 'scheduled',
            externalRunId: 'delivery-1',
            organizationId: 'tenant',
            payload: { source: 'test' }
        }));
    });

    it('checks the injected checkpoint writer and rolls back on failure', async () => {
        const failure = new Error('writer changed');
        const client = { query: vi.fn(), release: vi.fn() };
        const assertWriter = vi.fn().mockRejectedValue(failure);
        const pool = { connect: vi.fn().mockResolvedValue(client) };
        const repo = new PostgresWorkflowCheckpointRepository({
            operationRepository: { pool, writerToken: 'test-writer', assertWriter }
        });
        await expect(repo.prepare({ operationKey: 'key', fingerprint: 'fp' })).rejects.toBe(failure);
        expect(assertWriter).toHaveBeenCalledWith(client);
        expect(client.query.mock.calls).toEqual([['BEGIN'], ['ROLLBACK']]);
        expect(client.release).toHaveBeenCalledOnce();
    });

    it('blocks unsafe side effects without a human gate', () => {
        const review = reviewLoopPackDesign({ outputs: [{ id: 'publish', side_effect_type: 'external_send' }] });
        expect(review.status).toBe('needs_revision');
        expect(review.issues).toContainEqual(expect.objectContaining({ code: 'unsafe_side_effect' }));
    });

    it('replays a prepared checkpoint and rejects a conflicting fingerprint', async () => {
        const repo = new InMemoryWorkflowCheckpointRepository();
        const claim = { operationKey: 'run:step', fingerprint: 'original', recoveryCheckpoint: { workflow_run_id: 'run' } };
        const first = await repo.prepare(claim);
        expect(await repo.prepare(claim)).toEqual(first);
        await expect(repo.prepare({ ...claim, fingerprint: 'other' })).rejects.toThrow();
        expect(await repo.list({ runId: 'run' })).toEqual([first]);
    });
});
