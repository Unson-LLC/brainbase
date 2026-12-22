import { describe, expect, it } from 'vitest';
import { applyPersonProjectRoles } from '../../src/sources/graph-project-roles.js';
import type { GraphEdgeRecord, GraphEntity } from '../../src/sources/graphapi-source.js';

describe('applyPersonProjectRoles', () => {
  it('excludes legacy member_of.payload.role_code from project_memberships while preserving canonical raci_roles', () => {
    const entities: GraphEntity[] = [
      {
        entity_id: 'per_member',
        entity_type: 'person',
        lifecycle_status: 'active',
        payload: { name: 'Synthetic Member' },
      },
      {
        entity_id: 'prj_alpha',
        entity_type: 'project',
        project_code: 'alpha',
        lifecycle_status: 'active',
        payload: { code: 'alpha', name: 'Alpha Project' },
      },
      {
        entity_id: 'prj_rollout',
        entity_type: 'project',
        project_code: 'rollout',
        lifecycle_status: 'active',
        payload: { code: 'rollout', name: 'Rollout Project' },
      },
      {
        entity_id: 'prj_sandbox',
        entity_type: 'project',
        project_code: 'sandbox',
        lifecycle_status: 'active',
        payload: { code: 'sandbox', name: 'Sandbox Project' },
      },
      {
        entity_id: 'rac_alpha_a',
        entity_type: 'raci',
        project_code: 'alpha',
        lifecycle_status: 'active',
        payload: { person_id: 'per_member', role_code: 'A', authority_scope: 'Policy approval' },
        project_id: 'prj_alpha',
      } as GraphEntity,
      {
        entity_id: 'rac_sandbox_a',
        entity_type: 'raci',
        project_code: 'sandbox',
        lifecycle_status: 'active',
        payload: { person_id: 'per_member', role_code: 'A', authority_scope: 'Final review' },
        project_id: 'prj_sandbox',
      } as GraphEntity,
      {
        entity_id: 'rac_sandbox_r',
        entity_type: 'raci',
        project_code: 'sandbox',
        lifecycle_status: 'active',
        payload: { person_id: 'per_member', role_code: 'R', authority_scope: 'Execution' },
        project_id: 'prj_sandbox',
      } as GraphEntity,
    ];

    const edges: GraphEdgeRecord[] = [
      {
        id: 'edg_alpha',
        from_id: 'per_member',
        to_id: 'prj_alpha',
        rel_type: 'member_of',
        lifecycle_status: 'active',
        payload: { role_code: 'I', source: 'legacy-import' },
      },
      {
        id: 'edg_rollout',
        from_id: 'per_member',
        to_id: 'prj_rollout',
        rel_type: 'member_of',
        lifecycle_status: 'active',
        payload: { role_code: 'I' },
      },
      {
        id: 'edg_sandbox',
        from_id: 'per_member',
        to_id: 'prj_sandbox',
        rel_type: 'member_of',
        lifecycle_status: 'active',
        payload: { role_code: 'R' },
      },
    ];

    const result = applyPersonProjectRoles(entities, edges, Date.parse('2026-12-22T00:00:00Z'));
    const person = result.find(entity => entity.entity_id === 'per_member')!;

    expect(person.projectRoles?.status).toBe('resolved');
    expect(person.projectRoles?.memberships).toHaveLength(3);
    expect(person.projectRoles?.memberships.map(m => m.project_code)).toEqual(['alpha', 'rollout', 'sandbox']);
    for (const membership of person.projectRoles?.memberships ?? []) {
      expect(membership).not.toHaveProperty('role_code');
    }

    expect(person.projectRoles?.raci_roles.map(r => [r.project_code, r.role_code])).toEqual([
      ['alpha', 'A'],
      ['sandbox', 'A'],
      ['sandbox', 'R'],
    ]);
  });
});
