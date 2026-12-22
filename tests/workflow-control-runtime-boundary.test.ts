import { describe, expect, it } from 'vitest';

import { WorkflowControlRuntime } from '../src/automation-run-core/workflow-control-runtime.js';
import { InMemoryWorkflowRepository } from '../src/automation-run-core/workflow-repository.js';
import { AppError } from '../src/server-support.js';

type Actor = { sub?: string; person_id?: string; projectIds?: string[]; canManageGlobal?: boolean };

const ORG = 'org_a';
const PROJECT = 'proj_a';
const OTHER_PROJECT = 'proj_b';

function createPolicy() {
    const calls: string[] = [];
    const policy = {
        calls,
        prepare: async () => {
            calls.push('prepare');
        },
        canAccessProject: (projectId: string, actor: Actor) => Boolean(actor.projectIds?.includes(projectId)),
        assertProjectAccess(projectId: string, actor: Actor) {
            calls.push(`assertProjectAccess:${projectId}`);
            if (!policy.canAccessProject(projectId, actor)) {
                throw AppError.forbidden(`no access to ${projectId}`);
            }
        },
        assertProjectSelectable: async (projectId: string) => {
            calls.push(`assertProjectSelectable:${projectId}`);
        },
        assertOrgReferenceAllowed: (orgId: string) => {
            calls.push(`assertOrgReferenceAllowed:${orgId}`);
        },
        canManageGlobalWorkflowTemplate: (actor: Actor) => actor.canManageGlobal === true,
        canAccessGlobalWorkflowTemplate: (_template: unknown, actor: Actor) => actor.canManageGlobal === true
    };
    return policy;
}

function setup() {
    const repository = new InMemoryWorkflowRepository();
    const policy = createPolicy();
    const runtime = new WorkflowControlRuntime({ repository, projectAccessPolicy: policy as never });
    const actor: Actor = { sub: 'user_1', projectIds: [PROJECT, OTHER_PROJECT] };
    return { repository, policy, runtime, actor };
}

async function seedBinding(runtime: WorkflowControlRuntime<Actor>, actor: Actor, overrides: Record<string, unknown> = {}) {
    const { role_agent_instance: agent } = await runtime.createRoleAgentInstance({
        org_id: ORG,
        project_id: PROJECT,
        role_archetype_id: 'reviewer'
    }, actor);
    const { workflow_template: template } = await runtime.createWorkflowTemplate({
        org_id: ORG,
        project_id: PROJECT,
        name: 'Review Flow',
        judgment_dag_id: 'dag_template'
    }, actor);
    const { workflow_binding: binding } = await runtime.createWorkflowBinding({
        org_id: ORG,
        project_id: PROJECT,
        role_agent_instance_id: agent.id,
        workflow_template_id: template.id,
        ...overrides
    }, actor);
    return { agent, template, binding };
}

async function expectAppError(promise: Promise<unknown>, code: string, message?: RegExp | string) {
    const error = await promise.then(() => null, (err) => err);
    expect(error).toBeInstanceOf(AppError);
    expect(error.code).toBe(code);
    if (message) expect(error.message).toMatch(message);
    return error;
}

describe('WorkflowControlRuntime construction', () => {
    it('requires a projectAccessPolicy', () => {
        expect(() => new WorkflowControlRuntime({ repository: new InMemoryWorkflowRepository() } as never))
            .toThrow(TypeError);
    });

    it('fails closed when the repository has no transaction()', async () => {
        const policy = createPolicy();
        const runtime = new WorkflowControlRuntime({
            repository: { upsertRoleAgentInstance: () => ({}), writeAuditLog: () => ({}) },
            projectAccessPolicy: policy as never
        });
        await expect(runtime.createRoleAgentInstance({
            org_id: ORG, project_id: PROJECT, role_archetype_id: 'r'
        }, { projectIds: [PROJECT] })).rejects.toThrow('transactional workflow repository');
    });
});

describe('WorkflowControlRuntime role agent instances', () => {
    it('creates with stable ids, defaults and an audit log, and trims/camelCase inputs', async () => {
        const { runtime, repository, actor, policy } = setup();
        const { role_agent_instance: agent } = await runtime.createRoleAgentInstance({
            orgId: '  Org A  ',
            projectId: PROJECT,
            roleArchetypeId: 'Reviewer',
            tags: [' x ', '', 3]
        }, { ...actor, projectIds: [PROJECT] });
        expect(agent.id).toBe('rai_org_a_proj_a_reviewer');
        expect(agent.org_id).toBe('Org A');
        expect(agent.workspace_id).toBe('default');
        expect(agent.name).toBe('Org A Reviewer agent');
        expect(agent.owner_id).toBe('user_1');
        expect(agent.default_approver_id).toBe('user_1');
        expect(agent.tags).toEqual(['x', '3']);
        expect(agent.enabled).toBe(true);
        expect(policy.calls.slice(0, 2)).toEqual(['prepare', `assertProjectSelectable:${PROJECT}`]);
        const audit = repository.listAuditLogs({ targetId: agent.id });
        expect(audit).toHaveLength(1);
        expect(audit[0]).toMatchObject({
            action: 'workflow.role_agent_instance.upserted',
            target_type: 'role_agent_instance',
            actor_id: 'user_1',
            project_id: PROJECT
        });
    });

    it('falls back to local-user / system when the actor is anonymous', async () => {
        const { runtime, repository } = setup();
        const actor = { projectIds: [PROJECT] };
        const { role_agent_instance: agent } = await runtime.createRoleAgentInstance({
            org_id: ORG, project_id: PROJECT, role_archetype_id: 'r', enabled: false
        }, actor);
        expect(agent.owner_id).toBe('local-user');
        expect(agent.enabled).toBe(false);
        expect(repository.listAuditLogs({ targetId: agent.id })[0].actor_id).toBe('system');
    });

    it.each([
        [{ project_id: PROJECT, role_archetype_id: 'r' }, 'org_id is required'],
        [{ org_id: '   ', project_id: PROJECT, role_archetype_id: 'r' }, 'org_id is required'],
        [{ org_id: ORG, role_archetype_id: 'r' }, 'project_id is required'],
        [{ org_id: ORG, project_id: PROJECT }, 'role_archetype_id is required'],
        [{ org_id: 42, project_id: PROJECT, role_archetype_id: 'r' }, 'org_id is required']
    ])('rejects missing or non-string required input %#', async (input, message) => {
        const { runtime, actor } = setup();
        await expectAppError(runtime.createRoleAgentInstance(input, actor), 'VALIDATION_ERROR', message);
    });

    it('rejects a project the actor cannot access and writes nothing', async () => {
        const { runtime, repository } = setup();
        await expect(runtime.createRoleAgentInstance({
            org_id: ORG, project_id: PROJECT, role_archetype_id: 'r'
        }, { projectIds: [] })).rejects.toThrow(`no access to ${PROJECT}`);
        expect(repository.listRoleAgentInstances({})).toEqual([]);
        expect(repository.listAuditLogs()).toEqual([]);
    });

    it('filters list results by project access', async () => {
        const { runtime, actor } = setup();
        await runtime.createRoleAgentInstance({ org_id: ORG, project_id: PROJECT, role_archetype_id: 'r' }, actor);
        await runtime.createRoleAgentInstance({ org_id: ORG, project_id: OTHER_PROJECT, role_archetype_id: 'r' }, actor);
        const { role_agent_instances: visible } = await runtime.listRoleAgentInstances({}, { projectIds: [PROJECT] });
        expect(visible.map((item) => item.project_id)).toEqual([PROJECT]);
        await expect(runtime.listRoleAgentInstances({ projectId: OTHER_PROJECT }, { projectIds: [PROJECT] }))
            .rejects.toThrow(`no access to ${OTHER_PROJECT}`);
    });
});

describe('WorkflowControlRuntime workflow templates', () => {
    it('rejects global templates for actors without global management', async () => {
        const { runtime, actor } = setup();
        await expectAppError(
            runtime.createWorkflowTemplate({ name: 'Global' }, actor),
            'FORBIDDEN',
            'project_id is required for workflow_template creation'
        );
    });

    it('allows global templates for managers and gates their visibility', async () => {
        const { runtime } = setup();
        const manager = { sub: 'admin', canManageGlobal: true, projectIds: [] };
        const { workflow_template: template } = await runtime.createWorkflowTemplate({ name: 'Global Flow' }, manager);
        expect(template).toMatchObject({
            id: 'wft_global_flow',
            org_id: null,
            project_id: null,
            workflow_kind: 'operational',
            description: ''
        });
        expect((await runtime.listWorkflowTemplates({}, manager)).workflow_templates).toHaveLength(1);
        expect((await runtime.listWorkflowTemplates({}, { projectIds: [PROJECT] })).workflow_templates).toHaveLength(0);
    });

    it('requires a name', async () => {
        const { runtime, actor } = setup();
        await expectAppError(
            runtime.createWorkflowTemplate({ project_id: PROJECT, name: '  ' }, actor),
            'VALIDATION_ERROR',
            'name is required'
        );
    });
});

describe('WorkflowControlRuntime workflow bindings', () => {
    it('defaults to approval_required and inherits owners and judgment dag', async () => {
        const { runtime, actor } = setup();
        const { agent, template, binding } = await seedBinding(runtime, actor, { stop_conditions: ' a , ,b ' });
        expect(binding).toMatchObject({
            id: `wfb_${'org_a'}_${agent.id}_${template.id}`.toLowerCase(),
            autonomy_level: 'approval_required',
            judgment_dag_id: 'dag_template',
            approval_owner_id: agent.default_approver_id,
            cost_owner_id: agent.owner_id,
            name: `${agent.name} -> ${template.name}`,
            stop_conditions: ['a', 'b']
        });
    });

    it('rejects unknown autonomy levels', async () => {
        const { runtime, actor } = setup();
        await expectAppError(seedBinding(runtime, actor, { autonomy_level: 'yolo' }), 'VALIDATION_ERROR', /autonomy_level must be one of/);
    });

    it.each([
        [{ stop_conditions: 5 }, 'stop_conditions must be an array of non-empty strings'],
        [{ stop_conditions: ['ok', ''] }, 'stop_conditions[1] must be a non-empty string'],
        [{ stop_conditions: ['ok', 1] }, 'stop_conditions[1] must be a non-empty string']
    ])('rejects malformed stop_conditions %#', async (overrides, message) => {
        const { runtime, actor } = setup();
        await expectAppError(seedBinding(runtime, actor, overrides), 'VALIDATION_ERROR', message);
    });

    it('rejects missing role agent / template references', async () => {
        const { runtime, actor } = setup();
        const { agent } = await seedBinding(runtime, actor);
        await expect(runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: 'rai_missing', workflow_template_id: 'x'
        }, actor)).rejects.toThrow("role_agent_instance 'rai_missing' not found");
        await expect(runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: 'wft_missing'
        }, actor)).rejects.toThrow("workflow_template 'wft_missing' not found");
    });

    it('rejects cross-org and cross-project references', async () => {
        const { runtime, actor } = setup();
        const { agent, template } = await seedBinding(runtime, actor);
        await expectAppError(runtime.createWorkflowBinding({
            org_id: 'org_b', project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: template.id
        }, actor), 'VALIDATION_ERROR', `belongs to org '${ORG}'`);
        await expectAppError(runtime.createWorkflowBinding({
            org_id: ORG, project_id: OTHER_PROJECT, role_agent_instance_id: agent.id, workflow_template_id: template.id
        }, actor), 'VALIDATION_ERROR', `belongs to project '${PROJECT}'`);

        const { role_agent_instance: otherAgent } = await runtime.createRoleAgentInstance({
            org_id: ORG, project_id: OTHER_PROJECT, role_archetype_id: 'r'
        }, actor);
        await expectAppError(runtime.createWorkflowBinding({
            org_id: ORG, project_id: OTHER_PROJECT, role_agent_instance_id: otherAgent.id, workflow_template_id: template.id
        }, actor), 'VALIDATION_ERROR', `workflow_template '${template.id}' belongs to project '${PROJECT}'`);
    });
});

describe('WorkflowControlRuntime workflow triggers', () => {
    it('defaults trigger_type to human and rejects unknown types', async () => {
        const { runtime, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const { workflow_trigger: trigger } = await runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id
        }, actor);
        expect(trigger).toMatchObject({ trigger_type: 'human', name: 'human trigger', schedule: null, enabled: true });
        await expectAppError(runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_type: 'webhook'
        }, actor), 'VALIDATION_ERROR', 'trigger_type must be one of human, event, schedule');
    });

    it('rejects unknown and mismatched bindings', async () => {
        const { runtime, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        await expect(runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: 'wfb_missing'
        }, actor)).rejects.toThrow("workflow_binding 'wfb_missing' not found");
        await expectAppError(runtime.createWorkflowTrigger({
            org_id: 'org_b', project_id: PROJECT, workflow_binding_id: binding.id
        }, actor), 'VALIDATION_ERROR', `belongs to org '${ORG}'`);
        await expectAppError(runtime.createWorkflowTrigger({
            org_id: ORG, project_id: OTHER_PROJECT, workflow_binding_id: binding.id
        }, actor), 'VALIDATION_ERROR', `belongs to project '${PROJECT}'`);
    });
});

describe('WorkflowControlRuntime loop intent state transitions', () => {
    it.each([
        ['auto_execute', 'ready', 'eligible', false, []],
        ['draft_only', 'ready', 'eligible', true, ['draft_output_only']],
        ['approval_required', 'ready', 'needs_approval', true, ['autonomy_level_approval_required']],
        ['human_only', 'human_only', 'human_only', true, ['autonomy_level_human_only']]
    ])('autonomy %s -> status %s / eligibility %s', async (level, status, eligibilityStatus, approval, reasons) => {
        const { runtime, actor, repository } = setup();
        const { binding } = await seedBinding(runtime, actor, { autonomy_level: level });
        const { loop_intent: intent } = await runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id
        }, actor);
        expect(intent.status).toBe(status);
        expect(intent.eligibility).toEqual({
            status: eligibilityStatus,
            autonomy_level: level,
            requires_human_approval: approval,
            reasons
        });
        expect(intent.trigger_type).toBe('human');
        expect(intent.requested_by).toBe('user_1');
        expect(intent.judgment_dag_id).toBe('dag_template');
        expect(repository.listAuditLogs({ targetId: intent.id })[0].action).toBe('workflow.loop_intent.created');
    });

    it('blocks when the binding is disabled, the trigger is disabled, or explicit blockers are given', async () => {
        const { runtime, actor } = setup();
        const { binding } = await seedBinding(runtime, actor, { autonomy_level: 'auto_execute', enabled: false });
        const { workflow_trigger: trigger } = await runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_type: 'event', enabled: false
        }, actor);
        const { loop_intent: intent } = await runtime.createLoopIntent({
            org_id: ORG,
            project_id: PROJECT,
            workflow_binding_id: binding.id,
            trigger_id: trigger.id,
            trigger_type: 'schedule',
            blockedReasons: [' quota ', '']
        }, actor);
        expect(intent.status).toBe('blocked');
        expect(intent.trigger_type).toBe('event');
        expect(intent.eligibility).toEqual({
            status: 'blocked',
            autonomy_level: 'auto_execute',
            requires_human_approval: true,
            reasons: ['workflow_binding_disabled', 'workflow_trigger_disabled', 'quota']
        });
    });

    it('clones input_payload and hides it from list results', async () => {
        const { runtime, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const payload = { nested: { a: 1 } };
        const { loop_intent: intent } = await runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, input_payload: payload
        }, actor);
        payload.nested.a = 2;
        expect(intent.input_payload).toEqual({ nested: { a: 1 } });
        const { loop_intents: listed } = await runtime.listLoopIntents({ projectId: PROJECT }, actor);
        expect(listed).toHaveLength(1);
        expect(listed[0]).not.toHaveProperty('input_payload');
        expect(listed[0].id).toBe(intent.id);
    });

    it.each([
        ['a string', 'text', 'input_payload must be a JSON object or array'],
        ['a number', 7, 'input_payload must be a JSON object or array'],
        ['a cycle', (() => { const o: Record<string, unknown> = {}; o.self = o; return o; })(), 'input_payload must be JSON serializable']
    ])('rejects input_payload that is %s', async (_label, value, message) => {
        const { runtime, actor, repository } = setup();
        const { binding } = await seedBinding(runtime, actor);
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, input_payload: value
        }, actor), 'VALIDATION_ERROR', message);
        expect(repository.listLoopIntents({})).toEqual([]);
    });

    it('treats empty input_payload values as null', async () => {
        const { runtime, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const { loop_intent: intent } = await runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, input_payload: ''
        }, actor);
        expect(intent.input_payload).toBeNull();
    });

    it('rejects unknown, foreign or mismatched triggers', async () => {
        const { runtime, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const { binding: otherBinding } = await seedBinding(runtime, actor, { id: 'wfb_other' });
        const { workflow_trigger: otherTrigger } = await runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: otherBinding.id
        }, actor);
        await expect(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_id: 'wftg_missing'
        }, actor)).rejects.toThrow("workflow_trigger 'wftg_missing' not found");
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_id: otherTrigger.id
        }, actor), 'VALIDATION_ERROR', `belongs to binding '${otherBinding.id}'`);
    });

    it('rejects unknown manual trigger_type when no trigger is referenced', async () => {
        const { runtime, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_type: 'cron'
        }, actor), 'VALIDATION_ERROR', /trigger_type must be one of/);
    });

    it('rolls back the intent when the audit write fails inside the transaction', async () => {
        const { runtime, actor, repository } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const original = repository.writeAuditLog.bind(repository);
        repository.writeAuditLog = () => {
            throw new Error('audit unavailable');
        };
        await expect(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, id: 'loop_fixed'
        }, actor)).rejects.toThrow('audit unavailable');
        repository.writeAuditLog = original;
        expect(repository.getLoopIntent('loop_fixed')).toBeNull();
    });
});
