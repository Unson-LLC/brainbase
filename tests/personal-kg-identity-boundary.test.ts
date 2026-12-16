import { describe, expect, it } from 'vitest';
import { createPersonalKgIdentityResolver } from '../src/personal-kg-identity.js';

describe('Personal KG identity boundaries', () => {
  const people = new Map([
    ['alias-a', 'person-a'],
    ['alias-b', 'person-b'],
  ]);
  const resolver = createPersonalKgIdentityResolver(id => people.get(id) ?? null);
  const access = (alias: string) => ({
    displayName: 'Alex Lee',
    ownerPersonId: alias,
    actorPersonId: alias,
    organizationId: 'org-1',
  });

  it('keeps candidates separate for namesakes in the same organization', () => {
    const a = access('alias-a');
    const b = access('alias-b');
    const candidate = { displayName: 'Alex Lee', organization_id: 'org-1', owner_person_id: 'person-a' };
    const other = { ...candidate, owner_person_id: 'person-b' };

    expect(resolver.isCandidateInScope(candidate, a)).toBe(true);
    expect(resolver.isCandidateInScope(candidate, b)).toBe(false);
    expect(resolver.isCandidateInScope(other, a)).toBe(false);
    expect(resolver.isCandidateInScope(other, b)).toBe(true);
  });

  it('returns the same canonical identity and ordered memberships after resolving a namesake', () => {
    const input = { ...access('alias-a'), org_ids: [' org-2 ', '', 'org-1', 'org-2'] };
    const first = resolver.requireIdentity(input);
    expect(first).toStrictEqual({
      displayName: 'Alex Lee',
      sub: 'person-a',
      personId: 'person-a',
      ownerPersonId: 'person-a',
      owner_person_id: 'person-a',
      actorPersonId: 'person-a',
      actor_person_id: 'person-a',
      organizationId: 'org-1',
      organization_id: 'org-1',
      org_ids: ['org-1', 'org-2'],
    });

    expect(resolver.requireIdentity(access('alias-b')).sub).toBe('person-b');
    expect(resolver.requireIdentity(input)).toStrictEqual(first);
    expect(input.org_ids).toEqual([' org-2 ', '', 'org-1', 'org-2']);
  });
});
