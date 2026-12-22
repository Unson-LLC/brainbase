import { describe, expect, it } from 'vitest';

import { createAutomationRuntimeServices } from '../src/automation-run-core/automation-runtime-services.js';
import { AgentControlCatalogService } from '../src/automation-run-core/agent-control-catalog-service.js';
import {
    AutomationRuntimeDefaultsService,
    createBrainbaseAliveWorkflow
} from '../src/automation-run-core/automation-runtime-defaults-service.js';
import { CompanionApprovalInboxService } from '../src/automation-run-core/companion-approval-inbox-service.js';
import { LoopIntentService } from '../src/automation-run-core/loop-intent-service.js';
import { WorkflowControlRuntime } from '../src/automation-run-core/workflow-control-runtime.js';
import { InMemoryWorkflowRepository } from '../src/automation-run-core/workflow-repository.js';

type Actor = { projectId?: string };

function allowProjectPolicy() {
    const calls: string[] = [];
    const policy = {
        calls,
        prepare: async (_actor: Actor) => { calls.push('prepare'); },
        assertProjectAccess(projectId: string, actor: Actor) {
            calls.push(`assert:${projectId}`);
            if (actor.projectId !== projectId) throw new Error('Forbidden');
        },
        assertProjectSelectable: async () => {},
        assertOrgReferenceAllowed() {},
        canAccessProject: (projectId: string, actor: Actor) => actor.projectId === projectId,
        canManageGlobalWorkflowTemplate: () => false,
        canAccessGlobalWorkflowTemplate: () => false
    };
    return policy;
}

function services(options: Record<string, unknown> = {}) {
    const repository = new InMemoryWorkflowRepository();
    const projectAccessPolicy = allowProjectPolicy();
    const built = createAutomationRuntimeServices({ repository, projectAccessPolicy, ...options } as any) as any;
    return { repository, projectAccessPolicy, built };
}

describe('createAutomationRuntimeServices: composition', () => {
    it('returns exactly the four public services with their expected types', () => {
        const { built } = services();
        expect(Object.keys(built).sort()).toEqual([
            'agentControlCatalogService',
            'automationRuntimeDefaultsService',
            'companionApprovalInboxService',
            'loopIntentService'
        ]);
        expect(built.agentControlCatalogService).toBeInstanceOf(AgentControlCatalogService);
        expect(built.loopIntentService).toBeInstanceOf(LoopIntentService);
        expect(built.automationRuntimeDefaultsService).toBeInstanceOf(AutomationRuntimeDefaultsService);
        expect(built.companionApprovalInboxService).toBeInstanceOf(CompanionApprovalInboxService);
    });

    it('shares a single WorkflowControlRuntime between the catalog and loop intent services', () => {
        const { built, repository, projectAccessPolicy } = services();
        const runtime = built.agentControlCatalogService.runtime;
        expect(runtime).toBeInstanceOf(WorkflowControlRuntime);
        expect(built.loopIntentService.runtime).toBe(runtime);
        expect(runtime.repository).toBe(repository);
        expect(runtime.projectAccessPolicy).toBe(projectAccessPolicy);
    });

    it('passes the caller-owned repository and policy to the defaults and inbox services unchanged', () => {
        const { built, repository, projectAccessPolicy } = services();
        expect(built.automationRuntimeDefaultsService.repository).toBe(repository);
        expect(built.companionApprovalInboxService.repository).toBe(repository);
        expect(built.companionApprovalInboxService.projectAccessPolicy).toBe(projectAccessPolicy);
    });

    it('creates a fresh runtime and service set on every call', () => {
        const repository = new InMemoryWorkflowRepository();
        const projectAccessPolicy = allowProjectPolicy();
        const first = createAutomationRuntimeServices({ repository, projectAccessPolicy }) as any;
        const second = createAutomationRuntimeServices({ repository, projectAccessPolicy }) as any;
        expect(second.agentControlCatalogService).not.toBe(first.agentControlCatalogService);
        expect(second.agentControlCatalogService.runtime).not.toBe(first.agentControlCatalogService.runtime);
        expect(second.agentControlCatalogService.runtime.repository).toBe(first.agentControlCatalogService.runtime.repository);
    });
});

describe('createAutomationRuntimeServices: required options', () => {
    it('rejects a missing repository with a TypeError', () => {
        expect(() => createAutomationRuntimeServices({ projectAccessPolicy: allowProjectPolicy() } as any))
            .toThrow(new TypeError('Automation runtime requires repository'));
    });

    it.each([null, undefined, 0, ''])('rejects a falsy repository (%s)', (repository) => {
        expect(() => createAutomationRuntimeServices({ repository, projectAccessPolicy: allowProjectPolicy() } as any))
            .toThrow(TypeError);
    });

    it('checks the repository before the access policy', () => {
        expect(() => createAutomationRuntimeServices({} as any))
            .toThrow('Automation runtime requires repository');
    });

    it('rejects a missing projectAccessPolicy through the runtime guard', () => {
        expect(() => createAutomationRuntimeServices({ repository: new InMemoryWorkflowRepository() } as any))
            .toThrow(new TypeError('Workflow control requires projectAccessPolicy'));
    });

    it('fails when called without any options object', () => {
        expect(() => (createAutomationRuntimeServices as any)()).toThrow(TypeError);
    });
});

describe('createAutomationRuntimeServices: default workflow factory', () => {
    it('uses createBrainbaseAliveWorkflow when no factory is given', () => {
        const { built } = services();
        expect(built.automationRuntimeDefaultsService.createDefaultWorkflow).toBe(createBrainbaseAliveWorkflow);
    });

    it('falls back to the default factory when createDefaultWorkflow is explicitly undefined', () => {
        const { built } = services({ createDefaultWorkflow: undefined });
        expect(built.automationRuntimeDefaultsService.createDefaultWorkflow).toBe(createBrainbaseAliveWorkflow);
    });

    it('seeds the default alive workflow into the repository on ensure()', async () => {
        const { built, repository } = services();
        expect(repository.getWorkflow('brainbase-alive')).toBeNull();
        await built.automationRuntimeDefaultsService.ensure();
        const workflow = repository.getWorkflow('brainbase-alive');
        expect(workflow).toMatchObject({
            id: 'brainbase-alive',
            workspace_id: 'default',
            project_id: 'general',
            owner_id: 'local-user',
            enabled: true,
            implementation_key: 'brainbase-alive'
        });
    });
});

describe('createAutomationRuntimeServices: injected closures', () => {
    it('uses a caller-supplied createDefaultWorkflow closure', async () => {
        let calls = 0;
        const createDefaultWorkflow = () => {
            calls += 1;
            return { ...createBrainbaseAliveWorkflow({ projectId: 'sample-project', ownerId: 'owner-a' }) };
        };
        const { built, repository } = services({ createDefaultWorkflow });
        expect(built.automationRuntimeDefaultsService.createDefaultWorkflow).toBe(createDefaultWorkflow);
        expect(calls).toBe(0);
        await built.automationRuntimeDefaultsService.ensure();
        expect(calls).toBe(1);
        expect(repository.getWorkflow('brainbase-alive')).toMatchObject({
            project_id: 'sample-project',
            owner_id: 'owner-a'
        });
    });

    it('does not call the factory again once the default workflow exists', async () => {
        let calls = 0;
        const { built } = services({
            createDefaultWorkflow: () => {
                calls += 1;
                return createBrainbaseAliveWorkflow();
            }
        });
        await built.automationRuntimeDefaultsService.ensure();
        await built.automationRuntimeDefaultsService.ensure();
        expect(calls).toBe(1);
    });

    it('works with a custom repository object and routes ensure() through its transaction', async () => {
        const events: string[] = [];
        const stored = new Map<string, unknown>();
        const repository = {
            transaction: async (fn: () => unknown) => {
                events.push('transaction');
                return fn();
            },
            getWorkflow: (id: string) => {
                events.push(`get:${id}`);
                return stored.get(id) ?? null;
            },
            upsertWorkflow: (workflow: { id: string }) => {
                events.push(`upsert:${workflow.id}`);
                stored.set(workflow.id, workflow);
            }
        };
        const built = createAutomationRuntimeServices({
            repository,
            projectAccessPolicy: allowProjectPolicy()
        } as any) as any;
        await built.automationRuntimeDefaultsService.ensure();
        expect(events).toEqual(['transaction', 'get:brainbase-alive', 'upsert:brainbase-alive']);
        await built.automationRuntimeDefaultsService.ensure();
        expect(events.slice(3)).toEqual(['transaction', 'get:brainbase-alive']);
    });
});

describe('createAutomationRuntimeServices: cross-service boundaries', () => {
    it('applies the injected policy to loop intent listing', async () => {
        const { built, projectAccessPolicy } = services();
        await expect(built.loopIntentService.list({ projectId: 'p1' }, { projectId: 'p1' }))
            .resolves.toEqual({ loop_intents: [] });
        expect(projectAccessPolicy.calls).toEqual(['prepare', 'assert:p1']);
        await expect(built.loopIntentService.list({ projectId: 'p1' }, { projectId: 'p2' }))
            .rejects.toThrow('Forbidden');
    });

    it('applies the injected policy to the catalog service via the shared runtime', async () => {
        const { built } = services();
        await expect(built.agentControlCatalogService.listRoleAgentInstances({ projectId: 'p1' }, { projectId: 'p1' }))
            .resolves.toEqual({ role_agent_instances: [] });
        await expect(built.agentControlCatalogService.listRoleAgentInstances({ projectId: 'p1' }, { projectId: 'p2' }))
            .rejects.toThrow('Forbidden');
    });

    it('applies the injected policy to the companion approval inbox', async () => {
        const { built, projectAccessPolicy } = services();
        await expect(built.companionApprovalInboxService.list({ projectId: 'p1' }, { projectId: 'p2' }))
            .rejects.toThrow('Forbidden');
        expect(projectAccessPolicy.calls).toEqual(['prepare', 'assert:p1']);
    });

    it('lets the defaults service write a workflow that the shared repository exposes to other callers', async () => {
        const { built, repository } = services();
        await built.automationRuntimeDefaultsService.ensure();
        expect(repository.listWorkflows().map((workflow: { id: string }) => workflow.id)).toContain('brainbase-alive');
        expect(built.agentControlCatalogService.runtime.repository.getWorkflow('brainbase-alive')).not.toBeNull();
    });
});
