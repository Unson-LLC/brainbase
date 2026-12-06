/** Canonicalize a person ID using the host's trusted identity projection. */
export type PersonalKgPersonIdResolver = (personId: string) => string | null;

export interface PersonalKgIdentity {
  [key: string]: unknown;
  sub: string;
  personId: string;
  ownerPersonId: string;
  owner_person_id: string;
  actorPersonId: string;
  actor_person_id: string;
  organizationId: string;
  organization_id: string;
  org_ids: string[];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function firstText(...values: unknown[]): string | null {
  for (const value of values) {
    const normalized = text(value);
    if (normalized) return normalized;
  }
  return null;
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
}

/** Normalize a verified access context supplied by the host. */
export function requirePersonalKgIdentity(
  input: unknown,
  canonicalizePersonId: PersonalKgPersonIdResolver,
): PersonalKgIdentity {
  const access = record(input);
  if (!access) throw new Error('personal_kg_access_context_required');
  const ownerRaw = firstText(access.ownerPersonId, access.owner_person_id, access.personId, access.person_id);
  const actorRaw = firstText(access.actorPersonId, access.actor_person_id, access.actorId, access.actor_id);
  const organizationId = firstText(
    access.organizationId,
    access.organization_id,
    access.tenantId,
    access.tenant_id,
    Array.isArray(access.org_ids) && access.org_ids.length === 1 ? access.org_ids[0] : null,
  );
  if (!ownerRaw) throw new Error('personal_kg_owner_person_id_required');
  if (!actorRaw) throw new Error('personal_kg_actor_person_id_required');
  if (!organizationId) throw new Error('personal_kg_organization_id_required');

  const ownerPersonId = text(canonicalizePersonId(ownerRaw));
  const actorPersonId = text(canonicalizePersonId(actorRaw));
  if (!ownerPersonId) throw new Error('personal_kg_owner_person_id_required');
  if (!actorPersonId) throw new Error('personal_kg_actor_person_id_required');
  if (ownerPersonId !== actorPersonId) {
    // A receipt identifier cannot verify delegation.
    throw new Error('personal_kg_verified_delegation_required');
  }

  const orgIds = Array.isArray(access.org_ids) ? access.org_ids.map(text).filter(Boolean) : [];
  return {
    ...access,
    sub: ownerPersonId,
    personId: ownerPersonId,
    ownerPersonId,
    owner_person_id: ownerPersonId,
    actorPersonId,
    actor_person_id: actorPersonId,
    organizationId,
    organization_id: organizationId,
    org_ids: [...new Set([organizationId, ...orgIds])],
  };
}

export function candidateOrganizationId(candidate: unknown): string | null {
  const fields = record(candidate);
  const organizationId = firstText(fields?.organization_id, fields?.organizationId);
  if (organizationId) return organizationId;
  const orgIds = Array.isArray(fields?.org_ids) ? fields.org_ids.map(text).filter(Boolean) : [];
  return orgIds.length === 1 ? orgIds[0] : null;
}

export function assertPersonalKgCandidateScope<T>(
  candidate: T,
  identity: unknown,
  canonicalizePersonId: PersonalKgPersonIdResolver,
  { requireActorMatch = false }: { requireActorMatch?: boolean } = {},
): T {
  const access = requirePersonalKgIdentity(identity, canonicalizePersonId);
  const fields = record(candidate);
  if (fields?.owner_person_id !== access.owner_person_id) {
    throw new Error('personal_kg_candidate_owner_mismatch');
  }
  if (requireActorMatch && fields.actor_person_id !== access.actor_person_id) {
    throw new Error('personal_kg_candidate_actor_mismatch');
  }
  const organizationId = candidateOrganizationId(fields);
  if (!organizationId) throw new Error('personal_kg_candidate_organization_missing');
  if (organizationId !== access.organization_id) {
    throw new Error('personal_kg_candidate_organization_mismatch');
  }
  return candidate;
}

export function isPersonalKgCandidateInScope(
  candidate: unknown,
  identity: unknown,
  canonicalizePersonId: PersonalKgPersonIdResolver,
): boolean {
  try {
    assertPersonalKgCandidateScope(candidate, identity, canonicalizePersonId);
    return true;
  } catch {
    return false;
  }
}

/** Bind the host's canonical person resolver once for all candidate checks. */
export function createPersonalKgIdentityResolver(canonicalizePersonId: PersonalKgPersonIdResolver) {
  return {
    requireIdentity: (input: unknown) => requirePersonalKgIdentity(input, canonicalizePersonId),
    assertCandidateScope: <T>(
      candidate: T,
      identity: unknown,
      options?: { requireActorMatch?: boolean },
    ): T => assertPersonalKgCandidateScope(candidate, identity, canonicalizePersonId, options),
    isCandidateInScope: (candidate: unknown, identity: unknown) =>
      isPersonalKgCandidateInScope(candidate, identity, canonicalizePersonId),
  };
}
