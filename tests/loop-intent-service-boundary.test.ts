import { describe, expect, it } from 'vitest';

import {
    AgentControlCatalogService,
    InMemoryWorkflowRepository,
    LoopIntentService
} from '../src/automation-run-core/index.js';
import { WorkflowControlRuntime } from '../src/automation-run-core/workflow-control-runtime.js';

type Actor = { projectId?: string };
type Scope = { org_id: string; project_id: string };

function createPolicy() {
    return {
        prepare: async () => {},
        assertProjectAccess(projectId: string, actor: Actor) {
            if (!this.canAccessProject(projectId, actor)) throw new Error('Forbidden');
        },
        assertProjectSelectable: async () => {},
        assertOrgReferenceAllowed() {},
        canAccessProject: (projectId: string, actor: Actor) => actor.projectId === projectId,
        canManageGlobalWorkflowTemplate: () => false,
        canAccessGlobalWorkflowTemplate: () => false
    };
}

function setup() {
    const repository = new InMemoryWorkflowRepository();
    const runtime = new WorkflowControlRuntime({ repository, projectAccessPolicy: createPolicy() });
    return {
        repository,
        catalog: new AgentControlCatalogService({ runtime }),
        service: new LoopIntentService({ runtime })
    };
}

async function createBinding(
    catalog: AgentControlCatalogService,
    scope: Scope,
    actor: Actor,
    bindingInput: Record<string, unknown> = {}
) {
    const { role_agent_instance: agent } = await catalog.createRoleAgentInstance({
        ...scope, role_archetype_id: 'reviewer'
    }, actor);
    const { workflow_template: template } = await catalog.createWorkflowTemplate({
        ...scope, name: 'Review'
    }, actor);
    const { workflow_binding: binding } = await catalog.createWorkflowBinding({
        ...scope, role_agent_instance_id: agent.id, workflow_template_id: template.id, ...bindingInput
    }, actor);
    return binding;
}

const alpha: Scope = { org_id: 'local', project_id: 'alpha' };
const alphaActor: Actor = { projectId: 'alpha' };

describe('LoopIntentService delegation', () => {
    it('forwards create and list arguments to the runtime and returns its result unchanged', async () => {
        const calls: Array<[string, unknown[]]> = [];
        const created = { loop_intent: { id: 'loop_a' } };
        const listed = { loop_intents: [] };
        const runtime = {
            createLoopIntent: (...args: unknown[]) => { calls.push(['create', args]); return created; },
            listLoopIntents: (...args: unknown[]) => { calls.push(['list', args]); return listed; }
        };
        const service = new LoopIntentService({ runtime });
        const input = { org_id: 'o', project_id: 'p', workflow_binding_id: 'b' };
        const actor = { projectId: 'p' };

        expect(service.create(input, actor)).toBe(created);
        expect(service.list({ projectId: 'p' }, actor)).toBe(listed);
        expect(calls).toEqual([
            ['create', [input, actor]],
            ['list', [{ projectId: 'p' }, actor]]
        ]);
    });

    it('propagates a runtime rejection without swallowing it', async () => {
        const runtime = {
            createLoopIntent: async () => { throw new Error('store unavailable'); },
            listLoopIntents: async () => { throw new Error('store unavailable'); }
        };
        const service = new LoopIntentService({ runtime });
        await expect(service.create({})).rejects.toThrow('store unavailable');
        await expect(service.list()).rejects.toThrow('store unavailable');
    });
});

describe('LoopIntentService with an in-memory repository', () => {
    it('registers an intent from the binding and hides its input payload when listed', async () => {
        const { catalog, service, repository } = setup();
        const binding = await createBinding(catalog, alpha, alphaActor);

        const { loop_intent: intent } = await service.create({
            ...alpha, workflow_binding_id: binding.id, input_payload: { note: 'kept private' }
        }, alphaActor);

        expect(intent).toMatchObject({
            org_id: 'local',
            project_id: 'alpha',
            workflow_binding_id: binding.id,
            role_agent_instance_id: binding.role_agent_instance_id,
            workflow_template_id: binding.workflow_template_id,
            trigger_id: null,
            trigger_type: 'human',
            status: 'ready',
            eligibility: { status: 'needs_approval', requires_human_approval: true }
        });
        expect(repository.getLoopIntent(intent.id)).toMatchObject({ input_payload: { note: 'kept private' } });

        const { loop_intents: listed } = await service.list({ workflowBindingId: binding.id }, alphaActor);
        expect(listed).toHaveLength(1);
        expect(listed[0]).toMatchObject({ id: intent.id });
        expect(listed[0]).not.toHaveProperty('input_payload');
    });

    it('marks an intent blocked when explicit blockers are given and keeps a caller-chosen id', async () => {
        const { catalog, service } = setup();
        const binding = await createBinding(catalog, alpha, alphaActor, { autonomy_level: 'auto_execute' });

        const { loop_intent: intent } = await service.create({
            ...alpha, id: 'loop_fixed', workflow_binding_id: binding.id, blocked_reasons: ['awaiting_input']
        }, alphaActor);

        expect(intent.id).toBe('loop_fixed');
        expect(intent.status).toBe('blocked');
        expect(intent.eligibility).toMatchObject({ status: 'blocked', reasons: ['awaiting_input'] });
    });

    it('returns an empty list before any intent exists and for unknown filter ids', async () => {
        const { catalog, service } = setup();
        expect((await service.list({}, alphaActor)).loop_intents).toEqual([]);

        const binding = await createBinding(catalog, alpha, alphaActor);
        await service.create({ ...alpha, workflow_binding_id: binding.id }, alphaActor);

        expect((await service.list({ workflowBindingId: 'wfb_missing' }, alphaActor)).loop_intents).toEqual([]);
        expect((await service.list({ triggerId: 'trigger_missing' }, alphaActor)).loop_intents).toEqual([]);
        expect((await service.list({ orgId: 'other-org' }, alphaActor)).loop_intents).toEqual([]);
        expect((await service.list({}, alphaActor)).loop_intents).toHaveLength(1);
    });

    it('rejects an unknown workflow binding id and stores nothing', async () => {
        const { service, repository } = setup();
        await expect(service.create({ ...alpha, workflow_binding_id: 'wfb_missing' }, alphaActor))
            .rejects.toThrow("workflow_binding 'wfb_missing' not found");
        expect(repository.listLoopIntents()).toEqual([]);
    });

    it('rejects an unknown trigger id and stores nothing', async () => {
        const { catalog, service, repository } = setup();
        const binding = await createBinding(catalog, alpha, alphaActor);
        await expect(service.create({
            ...alpha, workflow_binding_id: binding.id, trigger_id: 'trigger_missing'
        }, alphaActor)).rejects.toThrow("workflow_trigger 'trigger_missing' not found");
        expect(repository.listLoopIntents()).toEqual([]);
    });

    it.each([
        ['org_id', { project_id: 'alpha', workflow_binding_id: 'wfb_x' }],
        ['project_id', { org_id: 'local', workflow_binding_id: 'wfb_x' }],
        ['workflow_binding_id', { org_id: 'local', project_id: 'alpha' }]
    ])('requires %s', async (field, input) => {
        const { service } = setup();
        await expect(service.create(input, alphaActor)).rejects.toThrow(`${field} is required`);
    });

    it('rejects a binding that belongs to another org or project', async () => {
        const { catalog, service } = setup();
        const binding = await createBinding(catalog, alpha, alphaActor);

        await expect(service.create({ org_id: 'other', project_id: 'alpha', workflow_binding_id: binding.id }, alphaActor))
            .rejects.toThrow(`workflow_binding '${binding.id}' belongs to org 'local'`);

        const betaActor = { projectId: 'beta' };
        await expect(service.create({ org_id: 'local', project_id: 'beta', workflow_binding_id: binding.id }, betaActor))
            .rejects.toThrow(`workflow_binding '${binding.id}' belongs to project 'alpha'`);
    });

    it('refuses queries and registrations for a project the actor cannot access', async () => {
        const { catalog, service } = setup();
        const binding = await createBinding(catalog, alpha, alphaActor);
        await service.create({ ...alpha, workflow_binding_id: binding.id }, alphaActor);

        const outsider = { projectId: 'beta' };
        await expect(service.list({ projectId: 'alpha' }, outsider)).rejects.toThrow('Forbidden');
        expect((await service.list({}, outsider)).loop_intents).toEqual([]);
        await expect(service.create({ ...alpha, workflow_binding_id: binding.id }, outsider))
            .rejects.toThrow('Forbidden');
    });
});
