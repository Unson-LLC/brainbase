import { describe, expect, it } from 'vitest';
import {
  assertPersonalKgCandidateScope,
  candidateOrganizationId,
  isPersonalKgCandidateInScope,
  requirePersonalKgIdentity,
} from '../src/personal-kg-identity.js';

const access = {
  ownerPersonId: 'owner-alias',
  actorPersonId: 'actor-alias',
  organizationId: 'org-a',
};
const resolvePerson = (id: string) =>
  id === 'owner-alias' || id === 'actor-alias' ? 'person-1' : null;

describe('requirePersonalKgIdentity', () => {
  it('normalizes both aliases and accepts a single fallback organization', () => {
    expect(requirePersonalKgIdentity({
      ...access,
      organizationId: undefined,
      org_ids: [' org-a '],
    }, resolvePerson)).toMatchObject({
      owner_person_id: 'person-1',
      actor_person_id: 'person-1',
      organization_id: 'org-a',
      org_ids: ['org-a'],
    });
  });

  it.each([
    [{ ownerPersonId: undefined }, 'personal_kg_owner_person_id_required'],
    [{ actorPersonId: undefined }, 'personal_kg_actor_person_id_required'],
    [{ organizationId: undefined }, 'personal_kg_organization_id_required'],
    [{ organizationId: ' ', org_ids: ['org-a', 'org-b'] }, 'personal_kg_organization_id_required'],
    [{ ownerPersonId: 'unknown' }, 'personal_kg_owner_person_id_required'],
    [{ actorPersonId: 'unknown' }, 'personal_kg_actor_person_id_required'],
  ] as const)('rejects invalid access %j', (override, error) => {
    expect(() => requirePersonalKgIdentity({ ...access, ...override }, resolvePerson)).toThrow(error);
  });
});

describe('candidateOrganizationId', () => {
  it.each([
    [{ organization_id: ' org-a ', organizationId: 'org-b' }, 'org-a'],
    [{ organization_id: ' ', organizationId: ' org-b ', org_ids: ['org-a'] }, 'org-b'],
    [{ org_ids: [' ', ' org-a ', null] }, 'org-a'],
    [{ org_ids: ['org-a', 'org-b'] }, null],
    [{ org_ids: [] }, null],
    [{}, null],
    [null, null],
  ] as const)('extracts an unambiguous organization from %j', (candidate, expected) => {
    expect(candidateOrganizationId(candidate)).toBe(expected);
  });
});

describe('personal KG candidate scope', () => {
  const identity = { ...access, org_ids: ['org-a', 'org-b'] };
  const owner = { owner_person_id: 'person-1' };

  it('returns the original candidate when the active organization matches', () => {
    const candidate = { ...owner, org_ids: ['org-a'] };
    expect(assertPersonalKgCandidateScope(candidate, identity, resolvePerson)).toBe(candidate);
    expect(isPersonalKgCandidateInScope(candidate, identity, resolvePerson)).toBe(true);
  });

  it.each([
    [{ organization_id: 'org-b' }, 'personal_kg_candidate_organization_mismatch'],
    [{}, 'personal_kg_candidate_organization_missing'],
    [{ organizationId: ' ' }, 'personal_kg_candidate_organization_missing'],
    [{ org_ids: ['org-a', 'org-b'] }, 'personal_kg_candidate_organization_missing'],
  ] as const)('rejects candidate organization %j', (fields, error) => {
    const candidate = { ...owner, ...fields };
    expect(() => assertPersonalKgCandidateScope(candidate, identity, resolvePerson)).toThrow(error);
    expect(isPersonalKgCandidateInScope(candidate, identity, resolvePerson)).toBe(false);
  });
});
