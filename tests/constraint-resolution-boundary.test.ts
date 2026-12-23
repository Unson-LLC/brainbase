import { describe, it, expect } from 'vitest';
import {
  ConstraintService,
  InMemoryConstraintStore,
  createSingleOwnerConstraintAuthorization,
  numericConstraintRevisionSequence as sequence,
  validateConstraintExceptionRecord,
  type ConstraintExceptionRecord,
  type ConstraintProjection,
} from '../src/constraint-resolution.js';

const context = { actorId: 'owner', ownerId: 'owner' };
const scope = {
  subjectIds: ['project'],
  validFrom: '2026-01-01T00:00:00Z',
  validUntil: '2026-02-01T00:00:00Z',
};
const decision = { type: 'decision', id: 'review', revision: 'r1' } as const;
const constraint: ConstraintProjection = {
  type: 'constraint',
  id: 'review-required',
  revision: 'r10',
  meaning: 'Require review before publication',
  condition: 'The draft is ready for publication',
  appliesTo: ['publish'],
  adoptionState: 'approved',
  adoptionBasis: [decision],
  authorizedUses: ['judgment'],
  acl: { ownerId: context.ownerId, visibility: 'private', readerIds: [], writerIds: [] },
  storage: 'ontology',
  provenance: [{ sourceId: 'policy', sourceKind: 'document', evidenceIds: [] }],
  scope,
  exceptions: [],
};
const exception: ConstraintExceptionRecord = {
  id: 'waiver',
  constraintRef: { id: constraint.id, revision: constraint.revision },
  decisionRef: decision,
  approverId: context.actorId,
  scope,
  expiresAt: '2026-01-15T00:00:00Z',
  rationale: 'The draft was reviewed in advance',
};

describe('numeric constraint revisions', () => {
  it('preserves the prefix and compares numeric revisions across digit boundaries', () => {
    expect(sequence.next('r9')).toBe('r10');
    expect(sequence.next('99')).toBe('100');
    expect(sequence.compare('r10', 'r9')).toBeGreaterThan(0);
    expect(sequence.compare('10', 'r10')).toBe(0);
    expect(sequence.compare('alpha', 'beta')).toBeLessThan(0);
  });

  it.each(['', '0', 'r0', '01', 'r01', '-1', '1.5', 'v1', 'r1 '])('rejects %j', (revision) => {
    expect(() => sequence.next(revision)).toThrow(expect.objectContaining({
      code: 'unsupported_revision_sequence', details: { currentRevision: revision },
    }));
  });
});

describe('validateConstraintExceptionRecord', () => {
  it('accepts a complete exception with an explicit time zone offset', () => {
    validateConstraintExceptionRecord({ ...exception, expiresAt: '2026-01-15T09:00:00+09:00' });
  });

  it.each([
    ['id', { id: ' ' }, 'invalid_constraint'],
    ['constraintRef.revision', { constraintRef: { id: constraint.id, revision: '' } }, 'invalid_revision'],
    ['decisionRef.revision', { decisionRef: { ...decision, revision: ' ' } }, 'invalid_revision'],
    ['approverId', { approverId: '' }, 'invalid_constraint'],
    ['scope.subjectIds', { scope: { ...scope, subjectIds: ['a', 'a'] } }, 'invalid_scope'],
    ['scope', { scope: { ...scope, validUntil: scope.validFrom } }, 'invalid_scope'],
    ['expiresAt', { expiresAt: '2026-02-29T00:00:00Z' }, 'invalid_scope'],
    ['expiresAt', { expiresAt: '2026-01-15T00:00:00' }, 'invalid_scope'],
    ['rationale', { rationale: ' ' }, 'invalid_constraint'],
  ] as const)('rejects invalid %s (%j)', (field, patch, code) => {
    expect(() => validateConstraintExceptionRecord({ ...exception, ...patch })).toThrow(
      expect.objectContaining({ code, details: expect.objectContaining({ field: 'exception.' + field }) }),
    );
  });
});

describe('single-owner authorization', () => {
  const { authorize } = createSingleOwnerConstraintAuthorization();

  it('requires both the actor and the approver to be the owner', () => {
    const request = { action: 'exception', context, input: exception } as const;
    authorize(request);
    const denied = expect.objectContaining({ code: 'authorization_denied', status: 403 });
    expect(() => authorize({ ...request, context: { ...context, actorId: 'guest' },
      input: { ...exception, approverId: 'guest' } })).toThrow(denied);
    expect(() => authorize({ ...request, input: { ...exception, approverId: 'guest' } })).toThrow(denied);
  });

  it('checks the constraint ACL when no explicit target owner is supplied', () => {
    expect(() => authorize({
      action: 'resolve', constraint, context: { actorId: 'other', ownerId: 'other' },
    })).toThrow(expect.objectContaining({ code: 'scope_violation', status: 403 }));
  });
});

describe('in-memory constraint resolution', () => {
  it('requires an exact previous revision and keeps history after rejected writes', async () => {
    const store = new InMemoryConstraintStore();
    const previous = { ...constraint, revision: 'r9' };
    const conflict = { code: 'revision_conflict', status: 409 };
    await expect(store.append({ record: previous })).rejects.toMatchObject(conflict);
    await store.append({ record: previous, expectedPreviousRevision: null });
    await store.append({ record: constraint, expectedPreviousRevision: 'r9' });
    await expect(store.append({
      record: { ...constraint, revision: 'r11' }, expectedPreviousRevision: 'r9',
    })).rejects.toMatchObject(conflict);
    await expect(store.append({ record: previous, expectedPreviousRevision: 'r10' })).rejects.toMatchObject(conflict);
    expect(await store.getLatest(constraint.id)).toEqual(constraint);
    expect(await store.list({ revision: 'r9' })).toEqual([previous]);
    expect(await store.list({ ownerId: 'other' })).toEqual([]);
  });

  it('filters exceptions by both constraint and revision and rejects duplicate IDs', async () => {
    const store = new InMemoryConstraintStore();
    await store.appendException(exception);
    await store.appendException({ ...exception, id: 'old', constraintRef: { id: constraint.id, revision: 'r9' } });
    await store.appendException({ ...exception, id: 'other', constraintRef: { id: 'other', revision: 'r10' } });
    await expect(store.appendException({ ...exception, rationale: 'Changed' })).rejects.toMatchObject({
      code: 'revision_conflict',
    });
    expect(await store.listExceptions({
      constraintId: constraint.id, constraintRevision: constraint.revision,
    })).toEqual([exception]);
  });

  it('applies the base constraint exactly at exception expiry and excludes the scope end', async () => {
    const store = new InMemoryConstraintStore();
    await store.append({ record: constraint, expectedPreviousRevision: null });
    await store.appendException(exception);
    const service = new ConstraintService({
      store,
      authorization: createSingleOwnerConstraintAuthorization(),
      decisionReader: { exists: async () => true },
      evaluator: {
        evaluate: async ({ activeExceptions }) => ({ status: 'resolved', applies: activeExceptions.length === 0 }),
      },
    });
    const resolve = (asOf: string) => service.resolveConstraints({
      ownerId: context.ownerId, subjectId: 'project', targetId: 'publish', asOf,
    }, context);
    const empty = { status: 'resolved', constraints: [], unresolvedReasons: [], executionAuthority: 'not_granted' };
    expect(await resolve('2026-01-14T23:59:59.999Z')).toEqual(empty);
    expect(await resolve(exception.expiresAt)).toEqual({ ...empty, constraints: [constraint] });
    expect(await resolve(scope.validUntil)).toEqual(empty);
  });
});
