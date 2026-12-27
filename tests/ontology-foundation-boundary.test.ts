import { expect, it } from 'vitest';
import { validateFoundationDefinition } from '../src/ontology-foundation.js';

it('distinguishes a registered draft type from a missing or unregistered type', () => {
  const draft = {
    id: 'elapsed-time',
    revision: '1',
    meaning: 'Elapsed time in minutes.',
    adoptionState: 'draft',
    storage: 'candidate',
    authorizedUses: ['draft'],
    acl: { ownerId: 'owner', visibility: 'private', readerIds: [], writerIds: ['owner'] },
    scope: { subjectIds: ['sample'], validFrom: '2026-01-01T00:00:00.000Z' },
    provenance: [{ sourceId: 'sample', sourceKind: 'candidate', evidenceIds: [] }]
  };
  const options = { use: 'draft' } as const;

  expect(validateFoundationDefinition({ ...draft, type: 'variable' }, options)).toEqual({
    valid: true,
    status: 'valid',
    issues: []
  });
  expect(validateFoundationDefinition(draft, options)).toMatchObject({
    valid: false,
    status: 'invalid',
    issues: [{ path: 'type', code: 'MISSING_FIELD' }]
  });
  expect(validateFoundationDefinition({ ...draft, type: 'variable_extra' }, options)).toMatchObject({
    valid: false,
    status: 'invalid',
    issues: [{ path: 'type', code: 'INVALID_FIELD' }]
  });
});
