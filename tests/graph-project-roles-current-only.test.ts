import { describe, it, expect } from 'vitest';
import { applyPersonProjectRoles } from '../src/sources/graph-project-roles.js';
import type { GraphEntity } from '../src/sources/graphapi-source.js';

const boundary = '2026-01-01T00:00:00.000Z';
const now = Date.parse(boundary);
const future = new Date(now + 1).toISOString();

function snapshot() {
  const person: GraphEntity = { entity_id: 'person', entity_type: 'person', payload: {} };
  const project: GraphEntity = { entity_id: 'project', entity_type: 'project', payload: { code: 'P' } };
  const assignment = {
    entity_id: 'assignment',
    entity_type: 'raci',
    project_id: project.entity_id,
    payload: { person_id: person.entity_id, role_code: 'A' },
  };
  const edge = {
    from_id: person.entity_id,
    to_id: project.entity_id,
    rel_type: 'member_of',
    payload: { role_code: 'lead' },
  };
  return { person, project, assignment, edge };
}

describe('applyPersonProjectRoles keeps only current project roles', () => {
  it('drops RACI rows that name no project or point at a non-project entity', () => {
    const { person, project, assignment } = snapshot();
    const unassigned = { entity_id: 'unassigned', entity_type: 'raci', payload: assignment.payload };
    const misdirected = { ...assignment, entity_id: 'misdirected', project_id: person.entity_id };
    applyPersonProjectRoles([person, project, unassigned, misdirected, assignment], null, now);
    expect(person.projectRoles?.raci_roles.map(role => role.raci_id)).toStrictEqual(['assignment']);
  });

  it('drops RACI rows that are not yet valid or belong to an inactive project', () => {
    const { person, project, assignment } = snapshot();
    const inactive = { ...project, entity_id: 'inactive', lifecycle_status: 'retired' };
    const upcoming = { ...assignment, entity_id: 'upcoming', payload: { ...assignment.payload, valid_from: future } };
    const retired = { ...assignment, entity_id: 'retired', project_id: inactive.entity_id };
    applyPersonProjectRoles([person, project, inactive, upcoming, retired, assignment], null, now);
    expect(person.projectRoles?.raci_roles.map(role => role.raci_id)).toStrictEqual(['assignment']);
  });

  it('drops memberships that are inactive, not yet valid, or on a project that has not started', () => {
    const { person, project, edge } = snapshot();
    const planned = { ...project, entity_id: 'planned', payload: { code: 'N', valid_from: future } };
    applyPersonProjectRoles([person, project, planned], [
      { ...edge, id: 'inactive', lifecycle_status: 'inactive' },
      { ...edge, id: 'upcoming', payload: { valid_from: future } },
      { ...edge, id: 'planned', to_id: planned.entity_id },
      { ...edge, id: 'current' },
    ], now);
    expect(person.projectRoles?.memberships.map(item => item.edge_id)).toStrictEqual(['current']);
  });

  it('reports none and keeps RACI roles when the edge read succeeds without rows', () => {
    const { person, project, assignment } = snapshot();
    applyPersonProjectRoles([person, project, assignment], [], now);
    expect(person.projectRoles).toMatchObject({
      status: 'none',
      memberships: [],
      raci_roles: [{ raci_id: 'assignment' }],
    });
  });

  it('counts a recorded source_pointer as a present source', () => {
    const { person, project, assignment } = snapshot();
    const sourced = { ...assignment, payload: { ...assignment.payload, source_pointer: { record: 37 } } };
    applyPersonProjectRoles([person, project, sourced], null, now);
    expect(person.projectRoles?.raci_roles[0]?.source_status).toBe('present');
  });
});
