import { describe, expect, it } from 'vitest';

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
    reviewLoopPackDesign,
    WorkflowRunner
} from '../src/automation-run-core/index.js';

function setup() {
    const repository = new InMemoryWorkflowRepository();
    const projectAccessPolicy = {
        prepare: async () => {},
        assertProjectAccess(projectId, actor) {
            if (!this.canAccessProject(projectId, actor)) throw new Error('Forbidden');
        },
        assertProjectSelectable: async () => {},
        assertOrgReferenceAllowed() {},
        canAccessProject: (projectId, actor) => actor.projectId === projectId,
        canManageGlobalWorkflowTemplate: () => false,
        canAccessGlobalWorkflowTemplate: () => false
    };
    const services = createAutomationRuntimeServices({ repository, projectAccessPolicy });
    const runner = new WorkflowRunner({ repository, handlers: createDefaultWorkflowHandlers() });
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
