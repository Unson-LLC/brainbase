import { describe, expect, it, vi } from 'vitest';

import { WorkflowControlRuntime } from '../src/automation-run-core/workflow-control-runtime.js';
import { InMemoryWorkflowRepository } from '../src/automation-run-core/workflow-repository.js';
import { AppError } from '../src/server-support.js';

// Complements tests/workflow-control-runtime-boundary.test.ts. That file covers the
// happy paths, state transitions and the basic rejection cases. This file pins the
// authorization and referential-integrity boundaries that were still open:
// which policy hook decides each path, that rejected calls write nothing, the
// template-side org checks, the trigger-side checks of loop intents, and the
// transaction guard for every create path.

type Actor = { sub?: string; person_id?: string; projectIds?: string[]; canManageGlobal?: boolean };

const ORG = 'org_a';
const OTHER_ORG = 'org_b';
const DENIED_ORG = 'org_denied';
const PROJECT = 'proj_a';
const OTHER_PROJECT = 'proj_b';

function createPolicy() {
    const calls: string[] = [];
    const globalTemplateChecks: Array<{ templateId: string; actor: Actor }> = [];
    const policy = {
        calls,
        globalTemplateChecks,
        prepare: vi.fn(async () => {
            calls.push('prepare');
        }),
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
            if (orgId === DENIED_ORG) throw AppError.forbidden(`org ${orgId} is not allowed`);
        },
        canManageGlobalWorkflowTemplate: vi.fn((actor: Actor) => actor.canManageGlobal === true),
        canAccessGlobalWorkflowTemplate: (template: { id: string }, actor: Actor) => {
            globalTemplateChecks.push({ templateId: template.id, actor });
            return actor.canManageGlobal === true;
        }
    };
    return policy;
}

function setup() {
    const repository = new InMemoryWorkflowRepository();
    const policy = createPolicy();
    const runtime = new WorkflowControlRuntime({ repository, projectAccessPolicy: policy as never });
    const actor: Actor = { sub: 'user_1', projectIds: [PROJECT, OTHER_PROJECT] };
    const manager: Actor = { sub: 'admin_1', canManageGlobal: true, projectIds: [PROJECT, OTHER_PROJECT] };
    return { repository, policy, runtime, actor, manager };
}

async function seedAgentAndTemplate(runtime: WorkflowControlRuntime<Actor>, actor: Actor, project = PROJECT) {
    const { role_agent_instance: agent } = await runtime.createRoleAgentInstance({
        org_id: ORG, project_id: project, role_archetype_id: 'reviewer'
    }, actor);
    const { workflow_template: template } = await runtime.createWorkflowTemplate({
        org_id: ORG, project_id: project, name: 'Review Flow'
    }, actor);
    return { agent, template };
}

async function seedBinding(runtime: WorkflowControlRuntime<Actor>, actor: Actor, project = PROJECT) {
    const { agent, template } = await seedAgentAndTemplate(runtime, actor, project);
    const { workflow_binding: binding } = await runtime.createWorkflowBinding({
        org_id: ORG, project_id: project, role_agent_instance_id: agent.id, workflow_template_id: template.id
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

function snapshotCounts(repository: InMemoryWorkflowRepository) {
    return {
        templates: repository.listWorkflowTemplates({}).length,
        bindings: repository.listWorkflowBindings({}).length,
        triggers: repository.listWorkflowTriggers({}).length,
        intents: repository.listLoopIntents({}).length,
        audits: repository.listAuditLogs({ limit: 1000 }).length
    };
}

describe('constructor guard', () => {
    it.each([
        ['undefined', undefined],
        ['null', null]
    ])('throws a TypeError with a clear message when projectAccessPolicy is %s', (_label, policy) => {
        expect(() => new WorkflowControlRuntime({
            repository: new InMemoryWorkflowRepository(),
            projectAccessPolicy: policy
        } as never)).toThrow(new TypeError('Workflow control requires projectAccessPolicy'));
    });

    it('does not validate the repository at construction time', () => {
        expect(() => new WorkflowControlRuntime({
            repository: undefined,
            projectAccessPolicy: createPolicy()
        } as never)).not.toThrow();
    });
});

describe('createWorkflowTemplate authorization', () => {
    it('does not consult global management when project_id is given, and checks project then org', async () => {
        const { runtime, policy, actor } = setup();
        await runtime.createWorkflowTemplate({ org_id: ORG, project_id: PROJECT, name: 'Scoped' }, actor);
        expect(policy.canManageGlobalWorkflowTemplate).not.toHaveBeenCalled();
        expect(policy.calls).toEqual([
            'prepare',
            `assertProjectSelectable:${PROJECT}`,
            `assertProjectAccess:${PROJECT}`,
            `assertOrgReferenceAllowed:${ORG}`
        ]);
    });

    it('rejects a project-scoped template for an actor without project access, even a global manager', async () => {
        const { runtime, repository } = setup();
        const outsider: Actor = { sub: 'admin_2', canManageGlobal: true, projectIds: [] };
        await expectAppError(
            runtime.createWorkflowTemplate({ project_id: PROJECT, name: 'Scoped' }, outsider),
            'FORBIDDEN',
            `no access to ${PROJECT}`
        );
        expect(snapshotCounts(repository)).toMatchObject({ templates: 0, audits: 0 });
    });

    it('checks global management before anything else when project_id is missing, and writes nothing on denial', async () => {
        const { runtime, policy, repository, actor } = setup();
        await expectAppError(
            runtime.createWorkflowTemplate({ org_id: ORG, project_id: '   ', name: 'Global' }, actor),
            'FORBIDDEN',
            'project_id is required for workflow_template creation'
        );
        expect(policy.canManageGlobalWorkflowTemplate).toHaveBeenCalledWith(actor);
        expect(policy.calls).toEqual(['prepare']);
        expect(snapshotCounts(repository)).toMatchObject({ templates: 0, audits: 0 });
    });

    it('still applies the org reference check to global templates', async () => {
        const { runtime, repository, manager } = setup();
        await expectAppError(
            runtime.createWorkflowTemplate({ org_id: DENIED_ORG, name: 'Global' }, manager),
            'FORBIDDEN',
            `org ${DENIED_ORG} is not allowed`
        );
        expect(snapshotCounts(repository)).toMatchObject({ templates: 0, audits: 0 });
    });

    it('records a workflow.template.upserted audit entry for a global template', async () => {
        const { runtime, repository, manager } = setup();
        const { workflow_template: template } = await runtime.createWorkflowTemplate({ name: 'Global Flow' }, manager);
        const audits = repository.listAuditLogs({ targetId: template.id });
        expect(audits).toHaveLength(1);
        expect(audits[0]).toMatchObject({
            action: 'workflow.template.upserted',
            target_type: 'workflow_template',
            actor_id: 'admin_1',
            org_id: null,
            project_id: null
        });
    });
});

describe('listWorkflowTemplates filtering', () => {
    async function seedMixedTemplates() {
        const ctx = setup();
        await ctx.runtime.createWorkflowTemplate({ id: 'wft_a', project_id: PROJECT, name: 'A' }, ctx.manager);
        await ctx.runtime.createWorkflowTemplate({ id: 'wft_b', project_id: OTHER_PROJECT, name: 'B' }, ctx.manager);
        await ctx.runtime.createWorkflowTemplate({ id: 'wft_global', name: 'Global' }, ctx.manager);
        return ctx;
    }

    it('filters project templates by canAccessProject and global ones by canAccessGlobalWorkflowTemplate', async () => {
        const { runtime, policy } = await seedMixedTemplates();
        const member: Actor = { sub: 'member', projectIds: [PROJECT] };
        const { workflow_templates: visible } = await runtime.listWorkflowTemplates({}, member);
        expect(visible.map((item) => item.id)).toEqual(['wft_a']);
        expect(policy.globalTemplateChecks).toEqual([{ templateId: 'wft_global', actor: member }]);
    });

    it('shows global templates only to actors the global policy allows', async () => {
        const { runtime } = await seedMixedTemplates();
        const globalOnly: Actor = { sub: 'admin_3', canManageGlobal: true, projectIds: [] };
        const { workflow_templates: visible } = await runtime.listWorkflowTemplates({}, globalOnly);
        expect(visible.map((item) => item.id)).toEqual(['wft_global']);
    });

    it('rejects an explicit projectId the actor cannot access', async () => {
        const { runtime } = await seedMixedTemplates();
        await expectAppError(
            runtime.listWorkflowTemplates({ projectId: OTHER_PROJECT }, { projectIds: [PROJECT] }),
            'FORBIDDEN',
            `no access to ${OTHER_PROJECT}`
        );
    });

    it('works with a repository that has no sync()', async () => {
        const policy = createPolicy();
        const repository = {
            listWorkflowTemplates: vi.fn(() => [{ id: 'wft_a', project_id: PROJECT }, { id: 'wft_b', project_id: OTHER_PROJECT }])
        };
        const runtime = new WorkflowControlRuntime({ repository, projectAccessPolicy: policy as never });
        const { workflow_templates: visible } = await runtime.listWorkflowTemplates({ orgId: ORG }, { projectIds: [PROJECT] });
        expect(visible.map((item: { id: string }) => item.id)).toEqual(['wft_a']);
        expect(repository.listWorkflowTemplates).toHaveBeenCalledWith({ orgId: ORG, projectId: null, workflowKind: null });
    });
});

describe('createWorkflowBinding referential integrity', () => {
    it('reports unknown references as 404 not found and writes nothing', async () => {
        const { runtime, repository, actor } = setup();
        const { agent } = await seedAgentAndTemplate(runtime, actor);
        const before = snapshotCounts(repository);
        const missingAgent = await expectAppError(runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: 'rai_missing', workflow_template_id: 'wft_x'
        }, actor), 'SESSION_NOT_FOUND', "role_agent_instance 'rai_missing' not found");
        expect(missingAgent.statusCode ?? missingAgent.status).toBe(404);
        await expectAppError(runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: 'wft_missing'
        }, actor), 'SESSION_NOT_FOUND', "workflow_template 'wft_missing' not found");
        expect(snapshotCounts(repository)).toEqual(before);
    });

    it('rejects a template owned by another org even when the role agent matches', async () => {
        const { runtime, repository, actor } = setup();
        const { agent } = await seedAgentAndTemplate(runtime, actor);
        const { workflow_template: foreign } = await runtime.createWorkflowTemplate({
            org_id: OTHER_ORG, project_id: PROJECT, name: 'Foreign'
        }, actor);
        const before = snapshotCounts(repository);
        await expectAppError(runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: foreign.id
        }, actor), 'VALIDATION_ERROR', `workflow_template '${foreign.id}' belongs to org '${OTHER_ORG}'`);
        expect(snapshotCounts(repository)).toEqual(before);
    });

    it('allows binding a global template (no org, no project) into any accessible project', async () => {
        const { runtime, repository, actor, manager } = setup();
        const { role_agent_instance: agent } = await runtime.createRoleAgentInstance({
            org_id: ORG, project_id: OTHER_PROJECT, role_archetype_id: 'reviewer'
        }, actor);
        const { workflow_template: global } = await runtime.createWorkflowTemplate({ name: 'Global Flow' }, manager);
        const { workflow_binding: binding } = await runtime.createWorkflowBinding({
            org_id: ORG, project_id: OTHER_PROJECT, role_agent_instance_id: agent.id, workflow_template_id: global.id
        }, actor);
        expect(binding).toMatchObject({ project_id: OTHER_PROJECT, workflow_template_id: global.id, judgment_dag_id: null });
        expect(repository.getWorkflowBinding(binding.id)).toMatchObject({ id: binding.id });
    });

    it('rejects an actor without access to the target project before reading references', async () => {
        const { runtime, repository, actor } = setup();
        const { agent, template } = await seedAgentAndTemplate(runtime, actor);
        const getAgent = vi.spyOn(repository, 'getRoleAgentInstance');
        await expectAppError(runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: template.id
        }, { sub: 'outsider', projectIds: [OTHER_PROJECT] }), 'FORBIDDEN', `no access to ${PROJECT}`);
        expect(getAgent).not.toHaveBeenCalled();
        expect(repository.listWorkflowBindings({})).toEqual([]);
    });

    it('rejects a denied org reference before reading references', async () => {
        const { runtime, repository, actor } = setup();
        const getAgent = vi.spyOn(repository, 'getRoleAgentInstance');
        await expectAppError(runtime.createWorkflowBinding({
            org_id: DENIED_ORG, project_id: PROJECT, role_agent_instance_id: 'rai_x', workflow_template_id: 'wft_x'
        }, actor), 'FORBIDDEN', `org ${DENIED_ORG} is not allowed`);
        expect(getAgent).not.toHaveBeenCalled();
    });

    it.each(['human_only', 'draft_only', 'approval_required', 'auto_execute'])('accepts autonomy_level %s', async (level) => {
        const { runtime, actor } = setup();
        const { agent, template } = await seedAgentAndTemplate(runtime, actor);
        const { workflow_binding: binding } = await runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: template.id,
            autonomyLevel: ` ${level} `
        }, actor);
        expect(binding.autonomy_level).toBe(level);
    });

    it('rejects a disallowed autonomy_level without writing a binding or audit entry', async () => {
        const { runtime, repository, actor } = setup();
        const { agent, template } = await seedAgentAndTemplate(runtime, actor);
        const before = snapshotCounts(repository);
        await expectAppError(runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: template.id,
            autonomy_level: 'AUTO_EXECUTE'
        }, actor), 'VALIDATION_ERROR', 'autonomy_level must be one of human_only, draft_only, approval_required, auto_execute');
        expect(snapshotCounts(repository)).toEqual(before);
    });
});

describe('createWorkflowBinding transaction and audit', () => {
    it('writes the binding and a workflow.binding.upserted audit entry inside one transaction', async () => {
        const { runtime, repository } = setup();
        const actor: Actor = { sub: 'user_1', person_id: 'person_1', projectIds: [PROJECT] };
        const { agent, template } = await seedAgentAndTemplate(runtime, actor);
        const transaction = vi.spyOn(repository, 'transaction');
        const { workflow_binding: binding } = await runtime.createWorkflowBinding({
            org_id: ORG, project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: template.id
        }, actor);
        expect(transaction).toHaveBeenCalledTimes(1);
        const audits = repository.listAuditLogs({ targetId: binding.id });
        expect(audits).toHaveLength(1);
        expect(audits[0]).toMatchObject({
            action: 'workflow.binding.upserted',
            target_type: 'workflow_binding',
            target_id: binding.id,
            actor_id: 'person_1',
            org_id: ORG,
            project_id: PROJECT,
            workspace_id: 'default'
        });
        expect(audits[0].after).toEqual(binding);
    });

    it('rolls back the binding when the audit write fails', async () => {
        const { runtime, repository, actor } = setup();
        const { agent, template } = await seedAgentAndTemplate(runtime, actor);
        const original = repository.writeAuditLog.bind(repository);
        repository.writeAuditLog = () => {
            throw new Error('audit unavailable');
        };
        await expect(runtime.createWorkflowBinding({
            id: 'wfb_fixed', org_id: ORG, project_id: PROJECT, role_agent_instance_id: agent.id, workflow_template_id: template.id
        }, actor)).rejects.toThrow('audit unavailable');
        repository.writeAuditLog = original;
        expect(repository.getWorkflowBinding('wfb_fixed')).toBeNull();
    });
});

describe('createWorkflowTrigger boundaries', () => {
    it.each(['human', 'event', 'schedule'])('accepts trigger_type %s and audits it as workflow.trigger.upserted', async (type) => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const { workflow_trigger: trigger } = await runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, triggerType: type
        }, actor);
        expect(trigger.trigger_type).toBe(type);
        expect(repository.listAuditLogs({ targetId: trigger.id })[0]).toMatchObject({
            action: 'workflow.trigger.upserted',
            target_type: 'workflow_trigger',
            project_id: PROJECT
        });
    });

    it('rejects a disallowed trigger_type without writing anything', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const before = snapshotCounts(repository);
        await expectAppError(runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_type: 'Human'
        }, actor), 'VALIDATION_ERROR', 'trigger_type must be one of human, event, schedule');
        expect(snapshotCounts(repository)).toEqual(before);
    });

    it('reports an unknown binding as 404 and a project mismatch as validation, writing nothing', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor, OTHER_PROJECT);
        const before = snapshotCounts(repository);
        await expectAppError(runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: 'wfb_missing'
        }, actor), 'SESSION_NOT_FOUND', "workflow_binding 'wfb_missing' not found");
        await expectAppError(runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id
        }, actor), 'VALIDATION_ERROR', `workflow_binding '${binding.id}' belongs to project '${OTHER_PROJECT}'`);
        expect(snapshotCounts(repository)).toEqual(before);
    });

    it('rejects an actor without target project access before reading the binding', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const getBinding = vi.spyOn(repository, 'getWorkflowBinding');
        await expectAppError(runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id
        }, { sub: 'outsider', projectIds: [] }), 'FORBIDDEN', `no access to ${PROJECT}`);
        expect(getBinding).not.toHaveBeenCalled();
    });

    it('rolls back the trigger when the audit write fails', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const original = repository.writeAuditLog.bind(repository);
        repository.writeAuditLog = () => {
            throw new Error('audit unavailable');
        };
        await expect(runtime.createWorkflowTrigger({
            id: 'wftg_fixed', org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id
        }, actor)).rejects.toThrow('audit unavailable');
        repository.writeAuditLog = original;
        expect(repository.getWorkflowTrigger('wftg_fixed')).toBeNull();
    });
});

describe('createLoopIntent parent integrity', () => {
    async function insertTrigger(repository: InMemoryWorkflowRepository, trigger: Record<string, unknown>) {
        await repository.transaction(() => repository.upsertWorkflowTrigger({
            workspace_id: 'default',
            trigger_type: 'event',
            name: 'synthetic trigger',
            enabled: true,
            ...trigger
        }));
    }

    it('rejects an unknown binding (404) and org / project mismatches of the binding', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const before = snapshotCounts(repository);
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: 'wfb_missing'
        }, actor), 'SESSION_NOT_FOUND', "workflow_binding 'wfb_missing' not found");
        await expectAppError(runtime.createLoopIntent({
            org_id: OTHER_ORG, project_id: PROJECT, workflow_binding_id: binding.id
        }, actor), 'VALIDATION_ERROR', `workflow_binding '${binding.id}' belongs to org '${ORG}'`);
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: OTHER_PROJECT, workflow_binding_id: binding.id
        }, actor), 'VALIDATION_ERROR', `workflow_binding '${binding.id}' belongs to project '${PROJECT}'`);
        expect(snapshotCounts(repository)).toEqual(before);
    });

    it('rejects a trigger owned by another org', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        await insertTrigger(repository, {
            id: 'wftg_foreign_org', org_id: OTHER_ORG, project_id: PROJECT, workflow_binding_id: binding.id
        });
        const before = snapshotCounts(repository);
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_id: 'wftg_foreign_org'
        }, actor), 'VALIDATION_ERROR', `workflow_trigger 'wftg_foreign_org' belongs to org '${OTHER_ORG}'`);
        expect(snapshotCounts(repository)).toEqual(before);
    });

    it('rejects a trigger owned by another project', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        await insertTrigger(repository, {
            id: 'wftg_foreign_project', org_id: ORG, project_id: OTHER_PROJECT, workflow_binding_id: binding.id
        });
        const before = snapshotCounts(repository);
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_id: 'wftg_foreign_project'
        }, actor), 'VALIDATION_ERROR', `workflow_trigger 'wftg_foreign_project' belongs to project '${OTHER_PROJECT}'`);
        expect(snapshotCounts(repository)).toEqual(before);
    });

    it('rejects a stored trigger whose trigger_type is no longer allowed', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        await insertTrigger(repository, {
            id: 'wftg_legacy', org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_type: 'webhook'
        });
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_id: 'wftg_legacy', trigger_type: 'human'
        }, actor), 'VALIDATION_ERROR', 'trigger_type must be one of human, event, schedule');
        expect(repository.listLoopIntents({})).toEqual([]);
    });

    it('rejects an actor without target project access before reading the binding', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const getBinding = vi.spyOn(repository, 'getWorkflowBinding');
        await expectAppError(runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id
        }, { sub: 'outsider', projectIds: [OTHER_PROJECT] }), 'FORBIDDEN', `no access to ${PROJECT}`);
        expect(getBinding).not.toHaveBeenCalled();
    });

    it('links the intent to the binding parents and the referenced trigger', async () => {
        const { runtime, actor } = setup();
        const { agent, template, binding } = await seedBinding(runtime, actor);
        const { workflow_trigger: trigger } = await runtime.createWorkflowTrigger({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_type: 'schedule'
        }, actor);
        const { loop_intent: intent } = await runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, trigger_id: trigger.id
        }, actor);
        expect(intent).toMatchObject({
            role_agent_instance_id: agent.id,
            workflow_template_id: template.id,
            workflow_binding_id: binding.id,
            workflow_trigger_id: trigger.id,
            trigger_id: trigger.id,
            trigger_type: 'schedule'
        });
    });
});

describe('listLoopIntents boundaries', () => {
    it('filters by project access and strips input_payload from every returned intent', async () => {
        const { runtime, actor } = setup();
        const { binding: bindingA } = await seedBinding(runtime, actor, PROJECT);
        const { binding: bindingB } = await seedBinding(runtime, actor, OTHER_PROJECT);
        await runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: bindingA.id, input_payload: { secret: 'a' }
        }, actor);
        await runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: bindingA.id, input_payload: [1, 2]
        }, actor);
        await runtime.createLoopIntent({
            org_id: ORG, project_id: OTHER_PROJECT, workflow_binding_id: bindingB.id, input_payload: { secret: 'b' }
        }, actor);

        const { loop_intents: all } = await runtime.listLoopIntents({}, actor);
        expect(all).toHaveLength(3);
        for (const intent of all) expect(intent).not.toHaveProperty('input_payload');
        expect(JSON.stringify(all)).not.toContain('secret');

        const { loop_intents: limited } = await runtime.listLoopIntents({}, { sub: 'member', projectIds: [PROJECT] });
        expect(limited).toHaveLength(2);
        expect(new Set(limited.map((intent) => intent.project_id))).toEqual(new Set([PROJECT]));
    });

    it('does not mutate the stored intent when stripping input_payload', async () => {
        const { runtime, repository, actor } = setup();
        const { binding } = await seedBinding(runtime, actor);
        const { loop_intent: intent } = await runtime.createLoopIntent({
            org_id: ORG, project_id: PROJECT, workflow_binding_id: binding.id, input_payload: { keep: true }
        }, actor);
        await runtime.listLoopIntents({}, actor);
        expect(repository.getLoopIntent(intent.id)?.input_payload).toEqual({ keep: true });
    });

    it('rejects an explicit projectId the actor cannot access', async () => {
        const { runtime } = setup();
        await expectAppError(
            runtime.listLoopIntents({ projectId: OTHER_PROJECT }, { projectIds: [PROJECT] }),
            'FORBIDDEN',
            `no access to ${OTHER_PROJECT}`
        );
    });
});

describe('transaction guard on every create path', () => {
    function createNonTransactionalRuntime() {
        const policy = createPolicy();
        const records = {
            agent: { id: 'rai_1', org_id: ORG, project_id: PROJECT, name: 'Agent', owner_id: 'o', default_approver_id: 'a' },
            template: { id: 'wft_1', org_id: ORG, project_id: PROJECT, name: 'Template' },
            binding: {
                id: 'wfb_1', org_id: ORG, project_id: PROJECT, role_agent_instance_id: 'rai_1',
                workflow_template_id: 'wft_1', autonomy_level: 'auto_execute', enabled: true
            }
        };
        const repository = {
            sync: vi.fn(async () => undefined),
            getRoleAgentInstance: vi.fn(() => records.agent),
            getWorkflowTemplate: vi.fn(() => records.template),
            getWorkflowBinding: vi.fn(() => records.binding),
            getWorkflowTrigger: vi.fn(() => null),
            upsertWorkflowTemplate: vi.fn((item) => item),
            upsertWorkflowBinding: vi.fn((item) => item),
            upsertWorkflowTrigger: vi.fn((item) => item),
            upsertLoopIntent: vi.fn((item) => item),
            writeAuditLog: vi.fn()
        };
        const runtime = new WorkflowControlRuntime({ repository, projectAccessPolicy: policy as never });
        return { runtime, repository };
    }

    const actor: Actor = { sub: 'user_1', projectIds: [PROJECT] };

    it.each([
        ['createWorkflowTemplate', { org_id: ORG, project_id: PROJECT, name: 'T' }],
        ['createWorkflowBinding', { org_id: ORG, project_id: PROJECT, role_agent_instance_id: 'rai_1', workflow_template_id: 'wft_1' }],
        ['createWorkflowTrigger', { org_id: ORG, project_id: PROJECT, workflow_binding_id: 'wfb_1' }],
        ['createLoopIntent', { org_id: ORG, project_id: PROJECT, workflow_binding_id: 'wfb_1' }]
    ] as const)('%s fails closed without repository.transaction and writes nothing', async (method, input) => {
        const { runtime, repository } = createNonTransactionalRuntime();
        await expect((runtime as unknown as Record<string, (i: unknown, a: Actor) => Promise<unknown>>)[method](input, actor))
            .rejects.toThrow(new Error('Automation control requires a transactional workflow repository'));
        expect(repository.upsertWorkflowTemplate).not.toHaveBeenCalled();
        expect(repository.upsertWorkflowBinding).not.toHaveBeenCalled();
        expect(repository.upsertWorkflowTrigger).not.toHaveBeenCalled();
        expect(repository.upsertLoopIntent).not.toHaveBeenCalled();
        expect(repository.writeAuditLog).not.toHaveBeenCalled();
    });

    it('treats a non-function transaction property as missing', async () => {
        const { runtime, repository } = createNonTransactionalRuntime();
        (repository as Record<string, unknown>).transaction = 'yes';
        await expect(runtime.createLoopIntent({ org_id: ORG, project_id: PROJECT, workflow_binding_id: 'wfb_1' }, actor))
            .rejects.toThrow('transactional workflow repository');
        expect(repository.upsertLoopIntent).not.toHaveBeenCalled();
    });
});
