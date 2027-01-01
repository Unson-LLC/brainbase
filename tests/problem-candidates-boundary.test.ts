import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FoundationScope, ObjectiveDefinition } from '../src/ontology-foundation.js';
import { createFoundationRevisionStore } from '../src/foundation-store.js';
import { initializePersonalOs } from '../src/ssot.js';
import {
  createProblemCandidateStore,
  type ProblemCandidateEvidenceAccessProvider,
  type ProblemCandidateInput,
  type ProblemCandidateStoreContext
} from '../src/problem-candidates.js';

// listCandidates has no ranking: it returns the visible candidates in the order
// they were stored. These tests pin that order when candidates tie on every
// sortable field, and pin the empty results that come back when nothing matches.

const dataDirs: string[] = [];

afterEach(async () => {
  await Promise.all(dataDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const scope: FoundationScope = {
  subjectIds: ['site-1'],
  validFrom: '2026-01-01T00:00:00.000Z',
  validUntil: '2026-12-31T23:59:59.000Z'
};

const objective: ObjectiveDefinition = {
  id: 'objective-boundary-1',
  type: 'objective',
  revision: '1',
  meaning: 'Keep the sample workload within its agreed limit.',
  epistemicState: 'supported',
  adoptionState: 'approved',
  authorizedUses: ['draft', 'judgment', 'evaluation'],
  acl: { ownerId: 'owner-1', visibility: 'organization', readerIds: ['reader-1'], writerIds: ['owner-1'] },
  storage: 'ontology',
  provenance: [{ sourceId: 'decision-boundary-1', sourceKind: 'decision', evidenceIds: ['evidence-boundary-1'] }],
  scope,
  beneficiaryIds: ['owner-1'],
  desiredState: 'The sample workload stays within its agreed limit.',
  criteria: [{
    variableRef: { id: 'sample-load', type: 'variable', revision: '1' },
    operator: 'at_most',
    target: 10
  }],
  evaluationPeriod: { from: '2026-01-01T00:00:00.000Z', until: '2026-12-31T23:59:59.000Z' },
  accountableId: 'reader-1'
};

type ObjectiveRef = { id: string; type: 'objective'; revision: string; digest: string };

const owner: ProblemCandidateStoreContext = { principal: 'owner-1' };
const reader: ProblemCandidateStoreContext = { principal: 'reader-1' };

async function createStore(): Promise<{
  objectiveRef: ObjectiveRef;
  store: ReturnType<typeof createProblemCandidateStore>;
}> {
  const dataDir = await mkdtemp(join(tmpdir(), 'brainbase-problem-candidates-boundary-'));
  dataDirs.push(dataDir);
  await initializePersonalOs(dataDir);
  const foundationStore = createFoundationRevisionStore({ dataDir });
  const objectiveRef = await foundationStore.create(objective, owner);
  const evidenceAccessProvider: ProblemCandidateEvidenceAccessProvider = { authorize: () => true };
  return {
    objectiveRef: { ...objectiveRef, type: 'objective' },
    store: createProblemCandidateStore({ dataDir, foundationStore, evidenceAccessProvider })
  };
}

// Every candidate built here shares kind, statement, times, scope and
// responsible person, so nothing but the id could separate them.
function tiedCandidate(
  objectiveRef: ObjectiveRef,
  id: string,
  overrides: Partial<ProblemCandidateInput> = {}
): ProblemCandidateInput {
  return {
    id,
    kind: 'gap',
    statement: 'The same gap was reported more than once.',
    objectiveRefs: [objectiveRef],
    event: {
      id: `event-${id}`,
      occurredAt: '2026-06-01T00:00:00.000Z',
      recordedAt: '2026-06-01T00:00:00.000Z',
      sourceRefs: [{ id: `observation-${id}`, kind: 'observation' }]
    },
    observedGap: { status: 'known', value: 'The workload is above its limit.' },
    opportunity: { status: 'unknown', reason: 'Not assessed.' },
    threat: { status: 'unknown', reason: 'Not assessed.' },
    uncertainty: { status: 'unknown', reason: 'Not assessed.' },
    deadline: { status: 'unknown', reason: 'Not agreed.' },
    expectedEffect: { status: 'unknown', reason: 'Not assessed.' },
    requiredResources: { status: 'unknown', reason: 'Not estimated.' },
    responsibleId: { status: 'known', value: 'reader-1' },
    ownerScope: scope,
    acl: { ownerId: 'owner-1', visibility: 'organization', readerIds: ['reader-1'], writerIds: ['owner-1'] },
    ...overrides
  };
}

const ids = (records: readonly { readonly id: string }[]): string[] => records.map((record) => record.id);

describe('problem candidates: empty results', () => {
  it('returns a frozen empty list and null from a store that has never saved a candidate', async () => {
    const { store } = await createStore();

    const all = await store.listCandidates(undefined, owner);
    expect(all).toEqual([]);
    expect(Object.isFrozen(all)).toBe(true);

    const filtered = await store.listCandidates({ ownerScope: scope, responsibleId: 'reader-1', status: 'candidate' }, owner);
    expect(filtered).toEqual([]);
    expect(Object.isFrozen(filtered)).toBe(true);

    await expect(store.readCandidate('candidate-missing', owner)).resolves.toBeNull();
  });

  it('returns a frozen empty list when stored candidates match no status or responsible person', async () => {
    const { objectiveRef, store } = await createStore();
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-a'), owner);

    for (const query of [
      { status: 'dismissed' as const },
      { status: 'merged' as const },
      { responsibleId: 'someone-else' }
    ]) {
      const result = await store.listCandidates(query, owner);
      expect(result).toEqual([]);
      expect(Object.isFrozen(result)).toBe(true);
    }
  });

  it('does not match an unknown responsible person against any responsibleId query', async () => {
    const { objectiveRef, store } = await createStore();
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-a', {
      responsibleId: { status: 'unknown', reason: 'Nobody has been named yet.' }
    }), owner);

    await expect(store.listCandidates({ responsibleId: 'reader-1' }, owner)).resolves.toEqual([]);
    await expect(store.listCandidates(undefined, owner).then(ids)).resolves.toEqual(['candidate-a']);
  });

  it('returns an empty list when every stored candidate is hidden from the reader', async () => {
    const { objectiveRef, store } = await createStore();
    const ownerOnly = { ownerId: 'owner-1', visibility: 'private' as const, readerIds: [], writerIds: ['owner-1'] };
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-a', { acl: ownerOnly }), owner);
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-b', { acl: ownerOnly }), owner);

    await expect(store.listCandidates(undefined, reader)).resolves.toEqual([]);
    await expect(store.listCandidates(undefined, owner).then(ids)).resolves.toEqual(['candidate-a', 'candidate-b']);
  });
});

describe('problem candidates: order of tied candidates', () => {
  it('keeps save order instead of sorting by id when every other field ties', async () => {
    const { objectiveRef, store } = await createStore();
    const saveOrder = ['candidate-c', 'candidate-a', 'candidate-b'];
    for (const id of saveOrder) await store.saveCandidate(tiedCandidate(objectiveRef, id), owner);

    const listed = await store.listCandidates(undefined, owner);
    expect(ids(listed)).toEqual(saveOrder);
    expect(new Set(listed.map((record) => record.createdAt))).toEqual(new Set(['2026-06-01T00:00:00.000Z']));
    await expect(store.listCandidates({ ownerScope: scope, responsibleId: 'reader-1', status: 'candidate' }, reader).then(ids))
      .resolves.toEqual(saveOrder);
  });

  it('keeps save order even when a later-saved candidate has an earlier createdAt', async () => {
    const { objectiveRef, store } = await createStore();
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-late', { createdAt: '2026-06-03T00:00:00.000Z' }), owner);
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-early', { createdAt: '2026-06-02T00:00:00.000Z' }), owner);

    await expect(store.listCandidates(undefined, owner).then(ids)).resolves.toEqual(['candidate-late', 'candidate-early']);
  });

  it('does not move a candidate to the end when the same event is saved again', async () => {
    const { objectiveRef, store } = await createStore();
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-b'), owner);
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-a'), owner);
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-b'), owner);

    await expect(store.listCandidates(undefined, owner).then(ids)).resolves.toEqual(['candidate-b', 'candidate-a']);
  });

  it('skips a hidden candidate without reordering the ones around it', async () => {
    const { objectiveRef, store } = await createStore();
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-c'), owner);
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-b', {
      acl: { ownerId: 'owner-1', visibility: 'private', readerIds: [], writerIds: ['owner-1'] }
    }), owner);
    await store.saveCandidate(tiedCandidate(objectiveRef, 'candidate-a'), owner);

    await expect(store.listCandidates(undefined, reader).then(ids)).resolves.toEqual(['candidate-c', 'candidate-a']);
    await expect(store.listCandidates(undefined, owner).then(ids)).resolves.toEqual(['candidate-c', 'candidate-b', 'candidate-a']);
  });

  it('leaves merged sources in place and appends the merged candidate last', async () => {
    const { objectiveRef, store } = await createStore();
    for (const id of ['candidate-c', 'candidate-a', 'candidate-b']) {
      await store.saveCandidate(tiedCandidate(objectiveRef, id), owner);
    }

    await store.mergeCandidates({
      ...tiedCandidate(objectiveRef, 'candidate-0-merged'),
      sourceCandidateIds: ['candidate-b', 'candidate-c']
    }, owner);

    await expect(store.listCandidates(undefined, owner).then(ids))
      .resolves.toEqual(['candidate-c', 'candidate-a', 'candidate-b', 'candidate-0-merged']);
    await expect(store.listCandidates({ status: 'merged' }, owner).then(ids))
      .resolves.toEqual(['candidate-c', 'candidate-b']);
    await expect(store.listCandidates({ status: 'candidate' }, owner).then(ids))
      .resolves.toEqual(['candidate-a', 'candidate-0-merged']);
  });
});
