import { describe, expect, it } from 'vitest';

import {
    CompanionApprovalInboxService,
    InMemoryWorkflowRepository,
    WorkflowControlRuntime
} from '../src/automation-run-core/index.js';
import type { WorkflowProjectAccessPolicy } from '../src/automation-run-core/project-access-policy.js';

type Actor = { sub?: string; allowedProjects?: unknown; manageGlobal?: boolean };

/**
 * Normalize an allow-list the way a caller-owned policy is expected to: trim each code,
 * drop non-string and blank entries, and remove duplicates.
 */
function normalizeAllowedProjects(value: unknown): Set<string> {
    if (!Array.isArray(value)) return new Set();
    return new Set(
        value
            .filter((code): code is string => typeof code === 'string')
            .map((code) => code.trim())
            .filter((code) => code.length > 0)
    );
}

/** In-memory policy stub that records every call so boundary order can be asserted. */
function createAllowListPolicy() {
    const calls: string[] = [];
    let prepared: Set<string> | null = null;
    const allowed = (actor: Actor) => prepared ?? normalizeAllowedProjects(actor.allowedProjects);
    const policy: WorkflowProjectAccessPolicy<Actor> = {
        async prepare(actor) {
            calls.push('prepare');
            prepared = normalizeAllowedProjects(actor.allowedProjects);
        },
        assertProjectAccess(projectId, actor) {
            calls.push(`assertProjectAccess:${projectId}`);
            if (!policy.canAccessProject(projectId, actor)) {
                throw new Error(`project '${projectId}' is not allowed`);
            }
        },
        async assertProjectSelectable(projectId, actor) {
            calls.push(`assertProjectSelectable:${projectId}`);
            if (!policy.canAccessProject(projectId, actor)) {
                throw new Error(`project '${projectId}' is not selectable`);
            }
        },
        assertOrgReferenceAllowed(orgId) {
            calls.push(`assertOrgReferenceAllowed:${orgId}`);
            if (orgId === 'org-denied') throw new Error(`org '${orgId}' is not allowed`);
        },
        canAccessProject(projectId, actor) {
            calls.push(`canAccessProject:${projectId}`);
            return typeof projectId === 'string' && allowed(actor).has(projectId);
        },
        canManageGlobalWorkflowTemplate(actor) {
            calls.push('canManageGlobalWorkflowTemplate');
            return actor.manageGlobal === true;
        },
        canAccessGlobalWorkflowTemplate(template, actor) {
            calls.push(`canAccessGlobalWorkflowTemplate:${String(template.id)}`);
            return actor.manageGlobal === true;
        }
    };
    return { policy, calls };
}

function setup() {
    const repository = new InMemoryWorkflowRepository();
    const { policy, calls } = createAllowListPolicy();
    const runtime = new WorkflowControlRuntime({ repository, projectAccessPolicy: policy });
    return { repository, runtime, policy, calls };
}

function seedRoleAgents(repository: InstanceType<typeof InMemoryWorkflowRepository>, projectIds: string[]) {
    for (const projectId of projectIds) {
        repository.upsertRoleAgentInstance({
            id: `rai-${projectId}`,
            workspace_id: 'default',
            org_id: 'org-a',
            project_id: projectId,
            role_archetype_id: 'reviewer'
        });
    }
}

/**
 * The runtime is plain JavaScript whose `projectId = null` defaults make TypeScript infer `null`.
 * Pass project filters through this helper so the test stays strict-clean without touching the runtime.
 */
function projectFilter(projectId: string): { projectId: null } {
    return { projectId } as unknown as { projectId: null };
}

describe('allow-list normalization used by the policy stub', () => {
    it('trims codes, drops blanks and non-strings, and removes duplicates', () => {
        const normalized = normalizeAllowedProjects([' alpha ', 'alpha', '', '   ', 42, null, 'beta']);
        expect([...normalized].sort()).toEqual(['alpha', 'beta']);
    });

    it('treats a missing or non-array allow-list as the empty set', () => {
        expect(normalizeAllowedProjects(undefined).size).toBe(0);
        expect(normalizeAllowedProjects('alpha').size).toBe(0);
        expect(normalizeAllowedProjects({ alpha: true }).size).toBe(0);
    });
});

describe('WorkflowProjectAccessPolicy match boundaries', () => {
    const { policy } = createAllowListPolicy();
    const actor: Actor = { allowedProjects: [' alpha ', 'beta'] };

    it('allows a code that matches a normalized entry exactly', () => {
        expect(policy.canAccessProject('alpha', actor)).toBe(true);
        expect(policy.canAccessProject('beta', actor)).toBe(true);
    });

    it.each([
        ['case differs', 'Alpha'],
        ['prefix only', 'alp'],
        ['longer code', 'alpha-2'],
        ['untrimmed code', ' alpha'],
        ['empty code', ''],
        ['unknown code', 'gamma']
    ])('rejects a near-miss code (%s)', (_label, projectId) => {
        expect(policy.canAccessProject(projectId, actor)).toBe(false);
        expect(() => policy.assertProjectAccess(projectId, actor)).toThrow(/not allowed/);
    });

    it('rejects every code when the allow-list is empty', () => {
        const empty: Actor = { allowedProjects: [] };
        expect(policy.canAccessProject('alpha', empty)).toBe(false);
        expect(() => policy.assertProjectAccess('alpha', empty)).toThrow(/not allowed/);
    });
});

describe('WorkflowControlRuntime with an injected project access policy', () => {
    it('refuses to construct without a policy', () => {
        expect(() => new WorkflowControlRuntime({
            repository: new InMemoryWorkflowRepository(),
            projectAccessPolicy: undefined as unknown as WorkflowProjectAccessPolicy<Actor>
        })).toThrow(TypeError);
    });

    it('lists only items whose project is in the allow-list', async () => {
        const { repository, runtime } = setup();
        seedRoleAgents(repository, ['alpha', 'beta', 'gamma']);

        const result = await runtime.listRoleAgentInstances({}, { allowedProjects: ['alpha', ' gamma '] });

        expect(result.role_agent_instances.map((agent: { project_id: string }) => agent.project_id).sort())
            .toEqual(['alpha', 'gamma']);
    });

    it('lists nothing when the allow-list is empty', async () => {
        const { repository, runtime } = setup();
        seedRoleAgents(repository, ['alpha', 'beta']);

        const result = await runtime.listRoleAgentInstances({}, { allowedProjects: [] });

        expect(result.role_agent_instances).toEqual([]);
    });

    it('prepares the actor before any project check and asserts an explicit project filter', async () => {
        const { repository, runtime, calls } = setup();
        seedRoleAgents(repository, ['alpha']);

        await runtime.listRoleAgentInstances(projectFilter('alpha'), { allowedProjects: ['alpha'] });

        expect(calls[0]).toBe('prepare');
        expect(calls[1]).toBe('assertProjectAccess:alpha');
    });

    it('rejects an explicit filter for a project outside the allow-list', async () => {
        const { repository, runtime } = setup();
        seedRoleAgents(repository, ['alpha', 'beta']);

        await expect(runtime.listRoleAgentInstances(projectFilter('beta'), { allowedProjects: ['alpha'] }))
            .rejects.toThrow(/not allowed/);
    });

    it('treats an empty project filter as no filter and still applies the allow-list', async () => {
        const { repository, runtime, calls } = setup();
        seedRoleAgents(repository, ['alpha', 'beta']);

        const result = await runtime.listRoleAgentInstances(projectFilter(''), { allowedProjects: ['beta'] });

        expect(calls.some((call) => call.startsWith('assertProjectAccess'))).toBe(false);
        expect(result.role_agent_instances.map((agent: { project_id: string }) => agent.project_id)).toEqual(['beta']);
    });

    it('creates an item for an allowed project after trimming the input code', async () => {
        const { repository, runtime, calls } = setup();

        const result = await runtime.createRoleAgentInstance(
            { org_id: 'org-a', project_id: '  alpha  ', role_archetype_id: 'reviewer' },
            { sub: 'tester', allowedProjects: ['alpha'] }
        );

        expect(result.role_agent_instance.project_id).toBe('alpha');
        expect(calls).toContain('assertProjectSelectable:alpha');
        expect(calls).toContain('assertProjectAccess:alpha');
        expect(repository.listRoleAgentInstances(projectFilter('alpha'))).toHaveLength(1);
    });

    it('does not write or audit when the project is outside the allow-list', async () => {
        const { repository, runtime } = setup();

        await expect(runtime.createRoleAgentInstance(
            { org_id: 'org-a', project_id: 'beta', role_archetype_id: 'reviewer' },
            { sub: 'tester', allowedProjects: ['alpha'] }
        )).rejects.toThrow(/not selectable/);

        expect(repository.listRoleAgentInstances({})).toEqual([]);
        expect(repository.listAuditLogs({})).toEqual([]);
    });

    it('does not write when the org reference is refused even for an allowed project', async () => {
        const { repository, runtime } = setup();

        await expect(runtime.createRoleAgentInstance(
            { org_id: 'org-denied', project_id: 'alpha', role_archetype_id: 'reviewer' },
            { sub: 'tester', allowedProjects: ['alpha'] }
        )).rejects.toThrow(/org 'org-denied' is not allowed/);

        expect(repository.listRoleAgentInstances({})).toEqual([]);
    });

    it('rejects a blank project code before consulting the policy', async () => {
        const { repository, runtime, calls } = setup();

        await expect(runtime.createRoleAgentInstance(
            { org_id: 'org-a', project_id: '   ', role_archetype_id: 'reviewer' },
            { sub: 'tester', allowedProjects: ['alpha'] }
        )).rejects.toThrow();

        expect(calls.some((call) => call.startsWith('assertProjectSelectable'))).toBe(false);
        expect(repository.listRoleAgentInstances({})).toEqual([]);
    });
});

describe('global workflow templates without a project', () => {
    it('refuses creation when the actor cannot manage global templates', async () => {
        const { repository, runtime } = setup();

        await expect(runtime.createWorkflowTemplate(
            { name: 'Global review' },
            { sub: 'tester', allowedProjects: ['alpha'], manageGlobal: false }
        )).rejects.toThrow(/project_id is required/);

        expect(repository.listWorkflowTemplates({})).toEqual([]);
    });

    it('allows creation when the actor can manage global templates', async () => {
        const { runtime } = setup();

        const result = await runtime.createWorkflowTemplate(
            { name: 'Global review' },
            { sub: 'tester', allowedProjects: [], manageGlobal: true }
        );

        expect(result.workflow_template.project_id).toBeNull();
    });

    it('filters project templates by allow-list and global templates by the global check', async () => {
        const { repository, runtime } = setup();
        repository.upsertWorkflowTemplate({ id: 'wft-alpha', workspace_id: 'default', project_id: 'alpha', name: 'A' });
        repository.upsertWorkflowTemplate({ id: 'wft-beta', workspace_id: 'default', project_id: 'beta', name: 'B' });
        repository.upsertWorkflowTemplate({ id: 'wft-global', workspace_id: 'default', project_id: null, name: 'G' });

        const restricted = await runtime.listWorkflowTemplates({}, { allowedProjects: ['alpha'], manageGlobal: false });
        const manager = await runtime.listWorkflowTemplates({}, { allowedProjects: [], manageGlobal: true });

        expect(restricted.workflow_templates.map((template: { id: string }) => template.id)).toEqual(['wft-alpha']);
        expect(manager.workflow_templates.map((template: { id: string }) => template.id)).toEqual(['wft-global']);
    });
});

describe('CompanionApprovalInboxService with an injected project access policy', () => {
    it('rejects a project filter outside the allow-list', async () => {
        const repository = new InMemoryWorkflowRepository();
        const { policy } = createAllowListPolicy();
        const inbox = new CompanionApprovalInboxService({ repository, projectAccessPolicy: policy });

        await expect(inbox.list(projectFilter('beta'), { allowedProjects: ['alpha'] }))
            .rejects.toThrow(/not allowed/);
    });

    it('returns no items for an empty allow-list', async () => {
        const repository = new InMemoryWorkflowRepository();
        const { policy, calls } = createAllowListPolicy();
        const inbox = new CompanionApprovalInboxService({ repository, projectAccessPolicy: policy });

        const result = await inbox.list({}, { allowedProjects: [] });

        expect(calls[0]).toBe('prepare');
        expect(result.items).toEqual([]);
        expect(result.count).toBe(0);
    });
});
