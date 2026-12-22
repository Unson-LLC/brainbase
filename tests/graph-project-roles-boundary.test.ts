import { describe, expect, it } from 'vitest';
import { applyPersonProjectRoles, raciAssignmentFields } from '../src/sources/graph-project-roles.js';
import type { GraphEdgeRecord, GraphEntity } from '../src/sources/graphapi-source.js';

const NOW = Date.parse('2026-12-22T00:00:00.000Z');
const EXPIRED = '2026-12-21T23:59:59.000Z';
const FUTURE = '2026-12-22T00:00:01.000Z';

function person(id: string, extra: Partial<GraphEntity> = {}): GraphEntity {
  return {
    entity_id: id,
    entity_type: 'person',
    lifecycle_status: 'active',
    payload: { name: id },
    ...extra,
  };
}

function project(
  id: string,
  code: string,
  extra: { lifecycle_status?: string; payload?: Record<string, unknown> } = {},
): GraphEntity {
  return {
    entity_id: id,
    entity_type: 'project',
    project_code: code,
    lifecycle_status: extra.lifecycle_status ?? 'active',
    payload: { code, name: `${code} project`, ...extra.payload },
  };
}

function raci(
  id: string,
  options: {
    payload: Record<string, unknown>;
    project_id?: string;
    project_code?: string;
    lifecycle_status?: string;
    updated_at?: string;
  },
): GraphEntity {
  return {
    entity_id: id,
    entity_type: 'raci',
    project_code: options.project_code,
    lifecycle_status: options.lifecycle_status ?? 'active',
    updated_at: options.updated_at,
    payload: options.payload,
    ...(options.project_id !== undefined ? { project_id: options.project_id } : {}),
  } as GraphEntity;
}

function edge(
  id: string,
  fromId: string,
  toId: string,
  extra: Partial<GraphEdgeRecord> = {},
): GraphEdgeRecord {
  return {
    id,
    from_id: fromId,
    to_id: toId,
    rel_type: 'member_of',
    lifecycle_status: 'active',
    ...extra,
  };
}

describe('raciAssignmentFields', () => {
  it('returns null when role_code is missing, blank, or not a string', () => {
    expect(raciAssignmentFields({})).toBeNull();
    expect(raciAssignmentFields({ person_id: 'per_1', authority_scope: 'Scope' })).toBeNull();
    expect(raciAssignmentFields({ role_code: '' })).toBeNull();
    expect(raciAssignmentFields({ role_code: '   ' })).toBeNull();
    expect(raciAssignmentFields({ role_code: 7 })).toBeNull();
    expect(raciAssignmentFields({ role_code: null })).toBeNull();
  });

  it('keeps role_code and omits optional fields when absent or blank', () => {
    expect(raciAssignmentFields({ role_code: 'A' })).toEqual({ role_code: 'A' });

    for (const optional of [
      { person_id: '' },
      { person_id: '   ' },
      { person_id: undefined },
      { authority_scope: '' },
      { authority_scope: '  ' },
      { authority_scope: undefined },
      { person_id: 12, authority_scope: false },
    ]) {
      const fields = raciAssignmentFields({ role_code: 'R', ...optional });
      expect(fields).toEqual({ role_code: 'R' });
      expect(fields).not.toHaveProperty('person_id');
      expect(fields).not.toHaveProperty('authority_scope');
    }
  });

  it('keeps each optional field only when it holds a non-blank string', () => {
    expect(raciAssignmentFields({
      role_code: 'C',
      person_id: 'per_1',
      authority_scope: 'Consulted on rollout',
    })).toEqual({
      role_code: 'C',
      person_id: 'per_1',
      authority_scope: 'Consulted on rollout',
    });

    expect(raciAssignmentFields({
      role_code: 'I',
      person_id: 'per_2',
      authority_scope: '   ',
    })).toEqual({
      role_code: 'I',
      person_id: 'per_2',
    });
  });
});

describe('applyPersonProjectRoles boundaries', () => {
  it('returns unavailable with empty memberships but still returns readable RACI roles when edges is null', () => {
    const entities: GraphEntity[] = [
      person('per_1'),
      project('prj_alpha', 'alpha'),
      raci('rac_alpha_a', {
        project_id: 'prj_alpha',
        project_code: 'alpha',
        payload: {
          person_id: 'per_1',
          role_code: 'A',
          authority_scope: 'Approval',
          source: 'raci-ledger',
          updated_at: '2026-12-01T00:00:00.000Z',
        },
        updated_at: '2026-12-01T00:00:00.000Z',
      }),
    ];

    const result = applyPersonProjectRoles(entities, null, NOW);
    const target = result.find(item => item.entity_id === 'per_1')!;

    expect(target.projectRoles?.status).toBe('unavailable');
    expect(target.projectRoles?.memberships).toEqual([]);
    expect(target.projectRoles?.raci_roles).toHaveLength(1);
    expect(target.projectRoles?.raci_roles[0]).toMatchObject({
      raci_id: 'rac_alpha_a',
      project_id: 'prj_alpha',
      project_code: 'alpha',
      role_code: 'A',
      authority_scope: 'Approval',
      source: 'raci-ledger',
      source_status: 'present',
      evidence_status: 'missing',
    });
  });

  it('returns none when the edge read succeeds without memberships while keeping RACI roles', () => {
    const entities: GraphEntity[] = [
      person('per_1'),
      project('prj_alpha', 'alpha'),
      raci('rac_alpha_r', {
        project_id: 'prj_alpha',
        payload: { person_id: 'per_1', role_code: 'R' },
      }),
    ];

    const result = applyPersonProjectRoles(entities, [], NOW);
    const target = result.find(item => item.entity_id === 'per_1')!;

    expect(target.projectRoles?.status).toBe('none');
    expect(target.projectRoles?.memberships).toEqual([]);
    expect(target.projectRoles?.raci_roles.map(role => role.role_code)).toEqual(['R']);
  });

  it('excludes expired and not-yet-valid RACI roles and their projects', () => {
    const entities: GraphEntity[] = [
      person('per_1'),
      project('prj_current', 'current'),
      project('prj_expired', 'expired', { payload: { valid_to: EXPIRED } }),
      project('prj_expired_now', 'expired-now', { payload: { valid_until: new Date(NOW).toISOString() } }),
      project('prj_future', 'future', { payload: { valid_from: FUTURE } }),
      project('prj_inactive', 'inactive', { lifecycle_status: 'retired' }),
      raci('rac_current', {
        project_id: 'prj_current',
        project_code: 'current',
        payload: { person_id: 'per_1', role_code: 'A' },
      }),
      raci('rac_expired_project', {
        project_id: 'prj_expired',
        payload: { person_id: 'per_1', role_code: 'R' },
      }),
      raci('rac_expired_now_project', {
        project_id: 'prj_expired_now',
        payload: { person_id: 'per_1', role_code: 'R' },
      }),
      raci('rac_future_project', {
        project_id: 'prj_future',
        payload: { person_id: 'per_1', role_code: 'R' },
      }),
      raci('rac_inactive_project', {
        project_id: 'prj_inactive',
        payload: { person_id: 'per_1', role_code: 'C' },
      }),
      raci('rac_expired_row', {
        project_id: 'prj_current',
        payload: { person_id: 'per_1', role_code: 'I', valid_to: EXPIRED },
      }),
      raci('rac_future_row', {
        project_id: 'prj_current',
        payload: { person_id: 'per_1', role_code: 'I', valid_from: FUTURE },
      }),
    ];

    const result = applyPersonProjectRoles(entities, null, NOW);
    const target = result.find(item => item.entity_id === 'per_1')!;

    expect(target.projectRoles?.raci_roles.map(role => role.raci_id)).toEqual(['rac_current']);
  });

  it('drops RACI rows that name no project or a project outside the snapshot', () => {
    const entities: GraphEntity[] = [
      person('per_1'),
      project('prj_current', 'current'),
      raci('rac_no_project', {
        payload: { person_id: 'per_1', role_code: 'A' },
      }),
      raci('rac_unknown_project', {
        project_id: 'prj_missing',
        payload: { person_id: 'per_1', role_code: 'R' },
      }),
      raci('rac_non_project_target', {
        project_id: 'per_1',
        payload: { person_id: 'per_1', role_code: 'C' },
      }),
      raci('rac_current', {
        project_id: 'prj_current',
        payload: { person_id: 'per_1', role_code: 'A' },
      }),
    ];

    const result = applyPersonProjectRoles(entities, null, NOW);
    const target = result.find(item => item.entity_id === 'per_1')!;

    expect(target.projectRoles?.raci_roles.map(role => role.raci_id)).toEqual(['rac_current']);
  });

  it('excludes expired and not-yet-valid member_of edges while keeping current ones', () => {
    const entities: GraphEntity[] = [
      person('per_1'),
      project('prj_current', 'current'),
      project('prj_other', 'other'),
      project('prj_expired', 'expired', { payload: { valid_to: EXPIRED } }),
      project('prj_future', 'future', { payload: { valid_from: FUTURE } }),
    ];
    const edges: GraphEdgeRecord[] = [
      edge('edg_current', 'per_1', 'prj_current', { payload: { source: 'graph' } }),
      edge('edg_expired', 'per_1', 'prj_current', { payload: { valid_to: EXPIRED } }),
      edge('edg_expired_now', 'per_1', 'prj_other', {
        payload: { expires_at: new Date(NOW).toISOString() },
      }),
      edge('edg_future', 'per_1', 'prj_other', { payload: { valid_from: FUTURE } }),
      edge('edg_to_expired_project', 'per_1', 'prj_expired'),
      edge('edg_to_future_project', 'per_1', 'prj_future'),
      edge('edg_inactive', 'per_1', 'prj_other', { lifecycle_status: 'inactive' }),
    ];

    const result = applyPersonProjectRoles(entities, edges, NOW);
    const target = result.find(item => item.entity_id === 'per_1')!;

    expect(target.projectRoles?.status).toBe('resolved');
    expect(target.projectRoles?.memberships.map(item => item.edge_id)).toEqual(['edg_current']);
  });

  it('handles circular source references without recursing forever or failing', () => {
    const selfObject: Record<string, unknown> = {};
    selfObject.self = selfObject;
    const selfArray: unknown[] = [];
    selfArray.push(selfArray);
    const left: Record<string, unknown> = {};
    const right: Record<string, unknown> = { left };
    left.right = right;
    const objectWithValue: Record<string, unknown> = { record: 37 };
    objectWithValue.self = objectWithValue;

    const entities: GraphEntity[] = [
      person('per_1'),
      project('prj_alpha', 'alpha'),
      raci('rac_self_object', {
        project_id: 'prj_alpha',
        payload: { person_id: 'per_1', role_code: 'A', source_pointer: selfObject },
      }),
      raci('rac_self_array', {
        project_id: 'prj_alpha',
        payload: { person_id: 'per_1', role_code: 'R', provenance: selfArray },
      }),
      raci('rac_mutual', {
        project_id: 'prj_alpha',
        payload: { person_id: 'per_1', role_code: 'C', source_refs: left },
      }),
      raci('rac_cyclic_with_value', {
        project_id: 'prj_alpha',
        payload: { person_id: 'per_1', role_code: 'I', source_pointer: objectWithValue },
      }),
    ];

    const result = applyPersonProjectRoles(entities, null, NOW);
    const target = result.find(item => item.entity_id === 'per_1')!;
    const statusById = Object.fromEntries(
      (target.projectRoles?.raci_roles ?? []).map(role => [role.raci_id, role.source_status]),
    );

    expect(statusById).toEqual({
      rac_self_object: 'missing',
      rac_self_array: 'missing',
      rac_mutual: 'missing',
      rac_cyclic_with_value: 'present',
    });
  });
});
