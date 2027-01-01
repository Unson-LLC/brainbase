import { bodyEvidenceFields, extractEvidence } from '../retrieval/evidence.js';
import { isActiveLifecycle } from '../entity-indexer.js';
import type { PersonProjectMembership, PersonRaciRole } from '../entity-indexer.js';
import { isActiveGraphEdge, isWithinRecordedValidity } from './graphapi-source.js';
import type { GraphEdgeRecord, GraphEntity } from './graphapi-source.js';

/**
 * Person -> project roles read from the same snapshot, kept apart from the org
 * affiliation (`membership`). Only rows the Graph API already returned for the
 * caller are used, so nothing outside the caller's view can appear.
 */
export interface GraphPersonProjectRoles {
  /** `unavailable` when the project edge read was refused (403/404) or could not be complete. */
  status: 'resolved' | 'none' | 'unavailable';
  memberships: PersonProjectMembership[];
  raci_roles: PersonRaciRole[];
  /** Exact lookup reads only: `none` when a complete read found no current role. */
  raci_status?: 'resolved' | 'none' | 'unavailable';
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

const REFERENCE_KEYS = ['source_pointer', 'provenance', 'source_refs'] as const;

/**
 * A recorded reference value: a non-blank string, a finite number, a boolean,
 * or an array/object holding at least one of them. `37` and `{ record: 37 }`
 * count; `null`, `''`, `[]` and `{}` do not. Same rule as the organization
 * contract (#1859), which keeps these references as JSON values.
 */
function isRecordedReference(value: unknown, seen = new Set<object>()): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean') return true;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some(item => isRecordedReference(item, seen));
}

/** `present` when the record names a source string or carries a recorded JSON reference. */
function sourceStatusOf(payload: Record<string, unknown>): 'present' | 'missing' {
  return text(payload.source) || REFERENCE_KEYS.some(key => isRecordedReference(payload[key]))
    ? 'present'
    : 'missing';
}

function isCurrent(entity: GraphEntity | undefined, now: number): boolean {
  return entity !== undefined && isActiveLifecycle(entity) && isWithinRecordedValidity(entity.payload, now);
}

function projectCodeOf(entity: GraphEntity | undefined): string | undefined {
  return text(entity?.project_code) ?? text(entity?.payload.code);
}

function statusOf(evidence: ReturnType<typeof extractEvidence>): 'present' | 'missing' {
  return bodyEvidenceFields(evidence).length > 0 ? 'present' : 'missing';
}

/** The R/A/C/I fields a `raci_assignment` row records, or null for older RACI documents. */
export function raciAssignmentFields(payload: Record<string, unknown>): {
  role_code: string;
  person_id?: string;
  authority_scope?: string;
} | null {
  const roleCode = text(payload.role_code);
  if (!roleCode) return null;
  const personId = text(payload.person_id);
  const authorityScope = text(payload.authority_scope);
  return {
    role_code: roleCode,
    ...(personId ? { person_id: personId } : {}),
    ...(authorityScope ? { authority_scope: authorityScope } : {}),
  };
}

/**
 * Attach each current person's project memberships and RACI roles.
 * - Memberships: current `member_of` edges from the person to a current project
 *   in this snapshot. `member_of` represents participation and visibility only;
 *   `payload.role_code` is never read or projected here (canonical roles live on
 *   `raci_assignment`).
 * - RACI roles: current RACI rows in this snapshot whose `payload.person_id` is
 *   the person and that record a `role_code`, on a project this snapshot holds
 *   and reads as current. A row naming no project, or a project the snapshot
 *   does not hold, is not a current role.
 * `edges === null` means the edge read was refused, so memberships are
 * `unavailable` and empty; RACI rows the caller can read are still listed.
 */
export function applyPersonProjectRoles(
  entities: GraphEntity[],
  edges: GraphEdgeRecord[] | null,
  now = Date.now(),
): GraphEntity[] {
  const byId = new Map(entities.map(entity => [entity.entity_id, entity]));
  const raciByPerson = new Map<string, PersonRaciRole[]>();
  for (const entity of entities) {
    if (entity.entity_type !== 'raci' || !isCurrent(entity, now)) continue;
    const fields = raciAssignmentFields(entity.payload);
    if (!fields?.person_id) continue;
    const raw = entity as unknown as Record<string, unknown>;
    const evidence = extractEvidence(entity.payload);
    const source = text(entity.payload.source);
    const projectId = text(raw.project_id);
    const project = projectId ? byId.get(projectId) : undefined;
    // A current role needs a project this snapshot read as current. An ended
    // or not-yet-started project drops the role (same rule as the project edge
    // read and `project_memberships`). So does a project the snapshot does not
    // hold: the caller cannot read it, or it lies past a full 500-row project
    // page, so its validity is unknown and is never assumed. The RACI row
    // itself is still returned by a direct read.
    if (project?.entity_type !== 'project' || !isCurrent(project, now)) continue;
    const projectCode = text(entity.project_code) ?? projectCodeOf(project);
    const role: PersonRaciRole = {
      raci_id: entity.entity_id,
      ...(projectId ? { project_id: projectId } : {}),
      ...(projectCode ? { project_code: projectCode } : {}),
      role_code: fields.role_code,
      ...(fields.authority_scope ? { authority_scope: fields.authority_scope } : {}),
      ...(source ? { source } : {}),
      source_status: sourceStatusOf(entity.payload),
      ...(text(entity.updated_at) ? { updated_at: entity.updated_at } : {}),
      evidence,
      evidence_status: statusOf(evidence),
    };
    const list = raciByPerson.get(fields.person_id) ?? [];
    list.push(role);
    raciByPerson.set(fields.person_id, list);
  }

  for (const person of entities) {
    if (person.entity_type !== 'person') continue;
    if (!isCurrent(person, now)) {
      person.projectRoles = { status: edges === null ? 'unavailable' : 'none', memberships: [], raci_roles: [] };
      continue;
    }
    const memberships: PersonProjectMembership[] = (edges ?? [])
      .filter(edge => edge.rel_type === 'member_of'
        && edge.from_id === person.entity_id
        && isActiveGraphEdge(edge, now)
        && byId.get(edge.to_id)?.entity_type === 'project'
        && isCurrent(byId.get(edge.to_id), now))
      .map(edge => {
        const project = byId.get(edge.to_id)!;
        const payload = edge.payload ?? {};
        const evidence = extractEvidence(payload);
        const projectCode = projectCodeOf(project) ?? text(edge.project_code);
        const projectName = text(project.payload.name);
        const source = text(payload.source);
        return {
          project_id: edge.to_id,
          ...(projectCode ? { project_code: projectCode } : {}),
          ...(projectName ? { project_name: projectName } : {}),
          ...(edge.id ? { edge_id: edge.id } : {}),
          ...(edge.updated_at ? { updated_at: edge.updated_at } : {}),
          ...(source ? { source } : {}),
          source_status: sourceStatusOf(payload),
          evidence,
          evidence_status: statusOf(evidence),
        };
      })
      .sort((left, right) => (left.project_code ?? left.project_id).localeCompare(right.project_code ?? right.project_id, 'en')
        || (left.edge_id ?? '').localeCompare(right.edge_id ?? '', 'en'));
    const raciRoles = (raciByPerson.get(person.entity_id) ?? [])
      .sort((left, right) => (left.project_code ?? '').localeCompare(right.project_code ?? '', 'en')
        || left.role_code.localeCompare(right.role_code, 'en')
        || left.raci_id.localeCompare(right.raci_id, 'en'));
    person.projectRoles = {
      status: edges === null ? 'unavailable' : memberships.length > 0 ? 'resolved' : 'none',
      memberships,
      raci_roles: raciRoles,
    };
  }
  return entities;
}
