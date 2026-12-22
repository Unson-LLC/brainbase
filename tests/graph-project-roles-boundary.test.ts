import { describe, it, expect } from 'vitest';
import { applyPersonProjectRoles, raciAssignmentFields } from '../src/sources/graph-project-roles.js';
import type { GraphEntity } from '../src/sources/graphapi-source.js';

const boundary = '2026-01-01T00:00:00.000Z';
const now = Date.parse(boundary);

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

describe('raciAssignmentFields', () => {
  it('rejects missing and blank role codes', () => {
    expect(raciAssignmentFields({ person_id: 'person' })).toBeNull();
    expect(raciAssignmentFields({ role_code: ' \t ' })).toBeNull();
  });

  it('omits absent and blank optional fields', () => {
    expect(raciAssignmentFields({ role_code: 'R' })).toStrictEqual({ role_code: 'R' });
    expect(raciAssignmentFields({ role_code: 'R', person_id: ' ', authority_scope: '\t' }))
      .toStrictEqual({ role_code: 'R' });
  });

  it('preserves recorded assignment fields only', () => {
    const fields = { role_code: 'C', person_id: 'person', authority_scope: 'planning' };
    expect(raciAssignmentFields({ ...fields, source: 'minutes' })).toStrictEqual(fields);
  });
});

describe('applyPersonProjectRoles', () => {
  it('keeps readable RACI roles when membership edges are unavailable', () => {
    const { person, project, assignment } = snapshot();
    applyPersonProjectRoles([person, project, assignment], null, now);
    expect(person.projectRoles).toMatchObject({
      status: 'unavailable',
      memberships: [],
      raci_roles: [{ raci_id: 'assignment', project_id: 'project', project_code: 'P', role_code: 'A' }],
    });
  });

  it('drops both membership and RACI at the project expiry instant', () => {
    const { person, project, assignment, edge } = snapshot();
    project.payload.valid_to = boundary;
    applyPersonProjectRoles([person, project, assignment], [edge], now);
    expect(person.projectRoles).toStrictEqual({ status: 'none', memberships: [], raci_roles: [] });
  });

  it('drops only the membership at the edge expiry instant', () => {
    const { person, project, assignment, edge } = snapshot();
    const expired = { ...edge, payload: { ...edge.payload, valid_to: boundary } };
    applyPersonProjectRoles([person, project, assignment], [expired], now);
    expect(person.projectRoles).toMatchObject({
      status: 'none',
      memberships: [],
      raci_roles: [{ raci_id: 'assignment' }],
    });
  });

  it('resolves membership immediately before expiry and ignores expired RACI rows', () => {
    const { person, project, assignment, edge } = snapshot();
    project.payload.valid_to = boundary;
    const current = { ...edge, payload: { ...edge.payload, valid_to: boundary } };
    const expired = { ...assignment, payload: { ...assignment.payload, valid_to: new Date(now - 2).toISOString() } };
    applyPersonProjectRoles([person, project, expired], [current], now - 1);
    expect(person.projectRoles).toMatchObject({
      status: 'resolved',
      memberships: [{ project_id: 'project', project_code: 'P' }],
      raci_roles: [],
    });
    expect(person.projectRoles?.memberships[0]).not.toHaveProperty('role_code');
  });

  it('skips cycles while looking for recorded source references', () => {
    const { person, project, assignment, edge } = snapshot();
    const cycle: unknown[] = [];
    cycle.push(cycle);
    const role = { ...assignment, payload: { ...assignment.payload, provenance: cycle } };
    const membership = { ...edge, payload: { ...edge.payload, source_refs: [cycle, { record: 37 }] } };
    applyPersonProjectRoles([person, project, role], [membership], now);
    expect(person.projectRoles).toMatchObject({
      memberships: [{ source_status: 'present' }],
      raci_roles: [{ source_status: 'missing' }],
    });
  });
});
