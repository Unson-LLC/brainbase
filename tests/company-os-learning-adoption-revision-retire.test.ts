import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CompanyOsEvaluationRecord } from '../src/company-os-evaluation.js';
import {
  COMPANY_OS_LEARNING_ADOPTION_SIDECAR,
  CompanyOsLearningAdoptionError,
  createCompanyOsLearningAdoptionStore,
  createFoundationLearningTargetPort,
  digestEvaluationRecord,
  digestLearningAdoptionSubject,
  isRfc3339WithOffset,
  type LearningAdoptionAuthorizationPort,
  type LearningAuthorizationDecision,
  type LearningAuthorizationRequest,
  type LearningEvaluationPort,
  type LearningTargetPort,
  type LearningTargetReference
} from '../src/company-os-learning-adoption.js';
import { createFoundationRevisionStore } from '../src/foundation-store.js';
import { initializePersonalOs } from '../src/ssot.js';
import type { FoundationAcl, FoundationScope, ModelDefinition, VariableDefinition } from '../src/ontology-foundation.js';
import type { FoundationRef } from '../src/foundation-catalog.js';

// Synthetic fixtures only. No tenant identifiers, definitions, or text.
const dataDirs: string[] = [];
const TEST_TMP_ROOT = process.env.BRAINBASE_TEST_FIXTURE_ROOT ?? tmpdir();

afterEach(async () => {
  await Promise.all(dataDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

const scope: FoundationScope = {
  subjectIds: ['subject-alpha'],
  validFrom: '2026-01-01T00:00:00.000Z',
  validUntil: '2026-12-31T23:59:59.000Z'
};

const REVIEW_PROMISE = {
  metric: 'synthetic-metric',
  threshold: 'at most 3 misses per review window',
  reviewDate: '2026-12-14T18:00:00+09:00',
  onBreachAction: 'open a refutation review'
} as const;

function acl(): FoundationAcl {
  return { ownerId: 'owner-1', visibility: 'private', readerIds: ['reader-1'], writerIds: [] };
}

function variableDefinition(id: string): VariableDefinition {
  return {
    id,
    type: 'variable',
    revision: '1',
    meaning: `${id} synthetic variable`,
    adoptionState: 'approved',
    authorizedUses: ['draft', 'judgment', 'evaluation', 'execution'],
    acl: acl(),
    storage: 'ontology',
    provenance: [{ sourceId: 'synthetic-fixture', sourceKind: 'document', evidenceIds: [] }],
    scope,
    subject: 'subject-alpha/unit',
    valueKind: 'number',
    unit: 'count',
    aggregation: 'sum',
    granularity: 'week',
    measurementMethod: 'synthetic aggregation'
  };
}

function modelDefinition(id: string, input: FoundationRef, output: FoundationRef): ModelDefinition {
  return {
    id,
    type: 'model',
    revision: '1',
    meaning: `${id} synthetic model`,
    epistemicState: 'hypothesis',
    adoptionState: 'approved',
    authorizedUses: ['draft', 'judgment', 'evaluation'],
    acl: acl(),
    storage: 'ontology',
    provenance: [{ sourceId: 'synthetic-fixture', sourceKind: 'document', evidenceIds: [] }],
    scope,
    inputVariableRefs: [{ id: input.id, type: 'variable', revision: input.revision }],
    outputVariableRefs: [{ id: output.id, type: 'variable', revision: output.revision }],
    applicability: scope,
    relationship: 'input raises output',
    uncertainty: 'synthetic uncertainty',
    validationState: 'unverified'
  };
}

function digest(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value), 'utf8').digest('hex')}`;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([key, entry]) => [key, canonicalize(entry)]));
  }
  return value;
}

function evaluationRecord(objectiveRef: FoundationRef): CompanyOsEvaluationRecord {
  return {
    version: 1,
    id: 'evaluation-synthetic-1',
    snapshot: { snapshotId: 'snapshot-synthetic-1', problemId: 'problem-synthetic', revision: '1', digest: digest(['snapshot-synthetic-1']) },
    objectiveRef,
    outcomeCaseRef: { id: 'outcome-synthetic-1', revision: '1', digest: digest(['outcome-synthetic-1']) },
    predictions: [],
    actuals: [],
    criteria: [],
    predictionComparisons: [],
    achievement: 'indeterminate',
    judgmentAtTimeValidity: { status: 'valid', basis: 'Pinned synthetic inputs were readable.' },
    evaluatedAt: '2026-04-01T00:00:00.000Z'
  };
}

type Signer = (request: LearningAuthorizationRequest) => Partial<LearningAuthorizationDecision> | Promise<Partial<LearningAuthorizationDecision>>;

/** A synthetic non-owner human approver that signs the exact subject and bundle. */
const signExact: Signer = (request) => ({
  subjectDigest: request.subjectDigest,
  ...(request.bundleDigest ? { bundleDigest: request.bundleDigest } : {})
});

async function makeHarness(options: { signer?: Signer; target?: (port: LearningTargetPort) => LearningTargetPort } = {}) {
  const dataDir = await mkdtemp(join(TEST_TMP_ROOT, 'brainbase-learning-adoption-revision-retire-'));
  dataDirs.push(dataDir);
  await initializePersonalOs(dataDir);
  const foundationStore = createFoundationRevisionStore({ dataDir });
  const owner = { principal: 'owner-1', scope } as const;
  const inputRef = await foundationStore.create(variableDefinition('variable-synthetic-input'), owner);
  const outputRef = await foundationStore.create(variableDefinition('variable-synthetic-output'), owner);
  const appendModel = modelDefinition('model-synthetic-append', inputRef, outputRef);
  const retireModel = modelDefinition('model-synthetic-retire', inputRef, outputRef);
  const appendRef = await foundationStore.create(appendModel, owner);
  const retireRef = await foundationStore.create(retireModel, owner);
  const evaluation = evaluationRecord(appendRef);
  const evaluationPort: LearningEvaluationPort = {
    async read(id, access) {
      if (id !== evaluation.id) return null;
      if (!['owner-1', 'reader-1'].includes(access.principal)) {
        throw new CompanyOsLearningAdoptionError('authorization_denied', 'Evaluation current ACL denied the read');
      }
      return JSON.parse(JSON.stringify(evaluation)) as CompanyOsEvaluationRecord;
    }
  };
  const signer = options.signer ?? signExact;
  const authorizationCalls: LearningAuthorizationRequest[] = [];
  const authorization: LearningAdoptionAuthorizationPort = {
    async authorize(request) {
      authorizationCalls.push(request);
      const signed = await signer(request);
      return {
        status: 'authorized',
        authorizationId: `approval-${request.candidate.id}`,
        authorizedBy: 'approver-1',
        decidedAt: '2026-04-02T02:00:00.000Z',
        ...signed
      };
    }
  };
  const basePort = createFoundationLearningTargetPort({ foundationStore });
  const store = createCompanyOsLearningAdoptionStore({
    dataDir,
    evaluation: evaluationPort,
    target: options.target ? options.target(basePort) : basePort,
    authorization,
    now: () => '2026-04-02T03:00:00.000Z'
  });
  const ref = (model: FoundationRef): LearningTargetReference => ({
    kind: 'world_model', id: model.id, revision: model.revision, digest: model.digest, foundationType: 'model'
  });
  return {
    dataDir, foundationStore, owner, evaluation, store, authorizationCalls,
    appendModel, retireModel, appendRef, retireRef,
    appendTarget: ref(appendRef), retireTarget: ref(retireRef)
  };
}

type Harness = Awaited<ReturnType<typeof makeHarness>>;

function baseCandidate(harness: Harness, id: string, target: LearningTargetReference, proposedChange: unknown) {
  return {
    id,
    sourceEvaluationRef: { id: harness.evaluation.id, digest: digestEvaluationRecord(harness.evaluation) },
    target,
    proposedChange,
    grounds: ['synthetic ground'],
    counterexamples: ['synthetic counterexample'],
    uncertainty: ['synthetic uncertainty'],
    applicability: scope,
    createdAt: '2026-04-02T00:00:00.000Z',
    access: harness.owner
  };
}

function appendChange(harness: Harness) {
  return {
    operation: 'append_revision',
    definition: { ...harness.appendModel, relationship: 'input raises output after a lag' },
    reviewPromiseV1: { ...REVIEW_PROMISE }
  };
}

function supersedeChange(harness: Harness, overrides: { retired?: Record<string, unknown>; successor?: Record<string, unknown> } = {}) {
  return {
    operation: 'retire_and_supersede',
    retiredDefinition: { ...harness.retireModel, revision: '2', adoptionState: 'retired', ...overrides.retired },
    successor: {
      definition: {
        ...harness.retireModel,
        id: 'model-synthetic-successor',
        revision: '1',
        meaning: 'synthetic successor model',
        relationship: 'input raises output only above a threshold',
        ...overrides.successor
      }
    }
  };
}

async function candidateAndValidation(harness: Harness, id: string, target: LearningTargetReference, proposedChange: unknown, extra: Record<string, unknown> = {}) {
  const candidate = await harness.store.createCandidate({ ...baseCandidate(harness, `candidate-${id}`, target, proposedChange), ...extra });
  const validation = await harness.store.createValidation({
    id: `validation-${id}`,
    candidateRef: { id: candidate.id, digest: candidate.digest },
    findings: [{ kind: 'external_change', description: 'synthetic external change', evidenceRefs: ['observation-synthetic'] }],
    conclusion: 'supported',
    modelDisposition: 'revise',
    basis: 'synthetic basis',
    validatedAt: '2026-04-02T01:00:00.000Z',
    access: harness.owner
  });
  return {
    candidate,
    validation,
    item: {
      id: `adoption-${id}`,
      candidateRef: { id: candidate.id, digest: candidate.digest },
      validationRef: { id: validation.id, digest: validation.digest }
    }
  };
}

async function readLedger(harness: Harness) {
  return JSON.parse(await readFile(join(harness.dataDir, COMPANY_OS_LEARNING_ADOPTION_SIDECAR), 'utf8')) as {
    adoptions: Array<Record<string, unknown>>;
    adoptionSets?: Array<Record<string, unknown>>;
  };
}

async function setupBundle(harness: Harness) {
  const append = await candidateAndValidation(harness, 'append', harness.appendTarget, appendChange(harness), {
    addressedRefutationIds: ['refutation-synthetic-1', 'refutation-synthetic-2']
  });
  const retire = await candidateAndValidation(harness, 'retire', harness.retireTarget, supersedeChange(harness));
  return { append, retire };
}

describe('learning adoption: versioned append_revision and retire_and_supersede', () => {
  it('commits an append revision, a retirement, and a versioned successor as one adoption set with exact readback', async () => {
    const harness = await makeHarness();
    const { append, retire } = await setupBundle(harness);
    const set = await harness.store.adoptSet({
      id: 'adoption-set-1',
      idempotencyKey: 'adoption-set-key-1',
      items: [append.item, retire.item],
      access: harness.owner
    });
    expect(set.adoptionRefs.map((ref) => ref.id)).toEqual(['adoption-append', 'adoption-retire']);
    expect(set.executedBy).toBe('owner-1');

    const appended = await harness.store.readAdoption('adoption-append', harness.owner);
    expect(appended).toMatchObject({
      operation: 'append_revision',
      previousTarget: { id: 'model-synthetic-append', revision: '1' },
      adoptedTarget: { id: 'model-synthetic-append', revision: '2' },
      reviewPromiseV1: REVIEW_PROMISE,
      addressedRefutationIds: ['refutation-synthetic-1', 'refutation-synthetic-2'],
      sourceEvaluationRef: append.candidate.sourceEvaluationRef,
      executedBy: 'owner-1',
      authorization: { authorizedBy: 'approver-1' },
      adoptionSetId: 'adoption-set-1',
      bundleDigest: set.bundleDigest,
      targetValidationState: 'unverified'
    });
    // The approved review date is stored verbatim, including its offset.
    expect(appended?.reviewPromiseV1?.reviewDate).toBe('2026-12-14T18:00:00+09:00');
    expect(appended?.successorTarget).toBeUndefined();

    const superseded = await harness.store.readAdoption('adoption-retire', harness.owner);
    expect(superseded).toMatchObject({
      operation: 'retire_and_supersede',
      previousTarget: { id: 'model-synthetic-retire', revision: '1', digest: harness.retireRef.digest },
      adoptedTarget: { id: 'model-synthetic-retire', revision: '2' },
      successorTarget: { kind: 'world_model', foundationType: 'model', id: 'model-synthetic-successor', revision: '1' }
    });
    const subject = {
      operation: 'retire_and_supersede' as const,
      candidateRef: superseded!.candidateRef,
      validationRef: superseded!.validationRef,
      sourceEvaluationRef: superseded!.sourceEvaluationRef!,
      previousTarget: superseded!.previousTarget,
      adoptedTarget: superseded!.adoptedTarget,
      successorTarget: superseded!.successorTarget!
    };
    expect(superseded?.subjectDigest).toBe(digestLearningAdoptionSubject(subject));
    expect(superseded?.authorization.subjectDigest).toBe(superseded?.subjectDigest);

    const retiredLatest = await harness.foundationStore.readLatest('model', 'model-synthetic-retire', harness.owner);
    expect(retiredLatest?.definition).toMatchObject({ revision: '2', adoptionState: 'retired', validationState: 'unverified' });
    expect(retiredLatest?.digest).toBe(superseded?.adoptedTarget.digest);
    // The approved revision 1 is not rewritten.
    expect((await harness.foundationStore.read(harness.retireRef, harness.owner))?.digest).toBe(harness.retireRef.digest);
    const successor = await harness.foundationStore.readLatest('model', 'model-synthetic-successor', harness.owner);
    expect(successor?.definition).toMatchObject({
      revision: '1',
      adoptionState: 'approved',
      validationState: 'unverified',
      acl: harness.retireModel.acl,
      scope: harness.retireModel.scope,
      authorizedUses: harness.retireModel.authorizedUses
    });
    expect(successor?.digest).toBe(superseded?.successorTarget?.digest);

    // Every authorization request received the subject and the same bundle digest.
    expect(harness.authorizationCalls).toHaveLength(2);
    expect(new Set(harness.authorizationCalls.map((call) => call.bundleDigest))).toEqual(new Set([set.bundleDigest]));
    expect(harness.authorizationCalls[1].prepared?.successor?.reference.id).toBe('model-synthetic-successor');

    // A planned next run selects the successor, not the retired revision.
    const runUse = await harness.store.recordRunUse({
      id: 'run-use-successor', runId: 'run-synthetic-1', adoptionId: 'adoption-retire', runPhase: 'planned', access: harness.owner
    });
    expect(runUse.adoptedTarget).toEqual(superseded?.successorTarget);
    expect(await harness.store.readAdoptionSet(set.id, harness.owner)).toEqual(set);
  }, 20000);

  it('returns the original receipt on replay and rejects a changed request or another actor on the same key', async () => {
    const harness = await makeHarness();
    const { append, retire } = await setupBundle(harness);
    const request = { id: 'adoption-set-replay', idempotencyKey: 'adoption-set-replay-key', items: [append.item, retire.item], access: harness.owner };
    const first = await harness.store.adoptSet(request);
    const callsAfterFirst = harness.authorizationCalls.length;
    expect(await harness.store.adoptSet(request)).toEqual(first);
    expect(harness.authorizationCalls).toHaveLength(callsAfterFirst);
    await expect(harness.store.adoptSet({ ...request, items: [append.item] })).rejects.toMatchObject({ code: 'revision_conflict' });
    // Same principal but a different trusted scope is a different request.
    await expect(harness.store.adoptSet({
      ...request,
      access: { principal: 'owner-1', scope: { ...scope, subjectIds: ['subject-alpha', 'subject-beta'] } }
    })).rejects.toMatchObject({ code: 'revision_conflict' });
    // A reader replaying the key is checked against current read access and actor.
    await expect(harness.store.adoptSet({ ...request, access: { principal: 'reader-1', scope } })).rejects.toMatchObject({ code: 'revision_conflict' });
    await expect(harness.store.adoptSet({ ...request, access: { principal: 'stranger-1', scope } })).rejects.toBeInstanceOf(CompanyOsLearningAdoptionError);
    const ledger = await readLedger(harness);
    expect(ledger.adoptionSets).toHaveLength(1);
    expect(ledger.adoptions).toHaveLength(2);
  }, 20000);

  it('applies nothing when a target moves between approval and commit', async () => {
    let moved = false;
    let harnessRef: Harness | undefined;
    const harness = await makeHarness({
      signer: async (request) => {
        // A concurrent writer changes the retirement target after both items were prepared.
        if (!moved && request.candidate.id === 'candidate-retire') {
          moved = true;
          const h = harnessRef!;
          await h.foundationStore.update({
            reference: h.retireRef,
            next: { ...h.retireModel, relationship: 'concurrent edit' }
          }, h.owner);
        }
        return signExact(request);
      }
    });
    harnessRef = harness;
    const { append, retire } = await setupBundle(harness);
    await expect(harness.store.adoptSet({
      id: 'adoption-set-race', idempotencyKey: 'adoption-set-race-key', items: [append.item, retire.item], access: harness.owner
    })).rejects.toMatchObject({ code: 'revision_conflict' });
    const ledger = await readLedger(harness);
    expect(ledger.adoptions).toHaveLength(0);
    expect(ledger.adoptionSets ?? []).toHaveLength(0);
    // The append item, which was valid, was not partially applied.
    expect((await harness.foundationStore.readLatest('model', 'model-synthetic-append', harness.owner))?.definition.revision).toBe('1');
    expect(await harness.foundationStore.readLatest('model', 'model-synthetic-successor', harness.owner)).toBeNull();
  }, 20000);

  it('requires decisions bound to the exact subject and to the exact set', async () => {
    // Explicit operation without a subject-bound decision.
    const unsigned = await makeHarness({ signer: () => ({}) });
    const single = await candidateAndValidation(unsigned, 'unsigned', unsigned.appendTarget, appendChange(unsigned));
    await expect(unsigned.store.adopt({
      ...single.item, idempotencyKey: 'unsigned-key', access: unsigned.owner
    })).rejects.toMatchObject({ code: 'authorization_denied' });

    // A decision for a different subject.
    const wrongSubject = await makeHarness({ signer: () => ({ subjectDigest: `sha256:${'1'.repeat(64)}` }) });
    const other = await candidateAndValidation(wrongSubject, 'wrong', wrongSubject.appendTarget, appendChange(wrongSubject));
    await expect(wrongSubject.store.adopt({
      ...other.item, idempotencyKey: 'wrong-key', access: wrongSubject.owner
    })).rejects.toMatchObject({ code: 'authorization_denied' });

    // Item approvals without the bundle cannot be committed as a set.
    const noBundle = await makeHarness({ signer: (request) => ({ subjectDigest: request.subjectDigest }) });
    const bundleA = await setupBundle(noBundle);
    await expect(noBundle.store.adoptSet({
      id: 'set-no-bundle', idempotencyKey: 'set-no-bundle-key', items: [bundleA.append.item, bundleA.retire.item], access: noBundle.owner
    })).rejects.toMatchObject({ code: 'authorization_denied' });

    // Approvals given for another set cannot be reassembled into this set.
    const foreignBundle = await makeHarness({ signer: (request) => ({ subjectDigest: request.subjectDigest, bundleDigest: `sha256:${'2'.repeat(64)}` }) });
    const bundleB = await setupBundle(foreignBundle);
    await expect(foreignBundle.store.adoptSet({
      id: 'set-foreign', idempotencyKey: 'set-foreign-key', items: [bundleB.append.item, bundleB.retire.item], access: foreignBundle.owner
    })).rejects.toMatchObject({ code: 'authorization_denied' });
    expect((await readLedger(foreignBundle)).adoptions).toHaveLength(0);
  }, 30000);

  it('fails closed when the successor or retirement changes the current boundary', async () => {
    const harness = await makeHarness();
    const cases: Array<[string, ReturnType<typeof supersedeChange>, string]> = [
      ['acl', supersedeChange(harness, { successor: { acl: { ...acl(), readerIds: ['reader-1', 'reader-2'] } } }), 'authorization_denied'],
      ['visibility', supersedeChange(harness, { successor: { acl: { ...acl(), visibility: 'project' } } }), 'authorization_denied'],
      ['scope', supersedeChange(harness, { successor: { scope: { ...scope, subjectIds: ['subject-alpha', 'subject-beta'] } } }), 'authorization_denied'],
      ['uses', supersedeChange(harness, { successor: { authorizedUses: ['draft', 'judgment', 'evaluation', 'execution'] } }), 'authorization_denied'],
      ['validation', supersedeChange(harness, { successor: { validationState: 'verified' } }), 'invalid_validation'],
      ['same-id', supersedeChange(harness, { successor: { id: 'model-synthetic-retire' } }), 'invalid_input'],
      ['revision', supersedeChange(harness, { successor: { revision: '2' } }), 'invalid_input'],
      ['draft-successor', supersedeChange(harness, { successor: { adoptionState: 'draft' } }), 'invalid_input'],
      ['retired-body', supersedeChange(harness, { retired: { relationship: 'edited while retiring' } }), 'revision_conflict'],
      ['retired-state', supersedeChange(harness, { retired: { adoptionState: 'approved' } }), 'revision_conflict']
    ];
    for (const [name, change, code] of cases) {
      const { item } = await candidateAndValidation(harness, `boundary-${name}`, harness.retireTarget, change);
      await expect(harness.store.adopt({ ...item, idempotencyKey: `boundary-${name}-key`, access: harness.owner }), name)
        .rejects.toMatchObject({ code });
    }
    // The explicit append path also keeps the adoption and usage boundary.
    const { item: retireByAppend } = await candidateAndValidation(harness, 'append-retire', harness.appendTarget, {
      operation: 'append_revision',
      definition: { ...harness.appendModel, adoptionState: 'retired' }
    });
    await expect(harness.store.adopt({ ...retireByAppend, idempotencyKey: 'append-retire-key', access: harness.owner }))
      .rejects.toMatchObject({ code: 'invalid_validation' });
    expect((await readLedger(harness)).adoptions).toHaveLength(0);
    expect(await harness.foundationStore.readLatest('model', 'model-synthetic-successor', harness.owner)).toBeNull();
  }, 30000);

  it('rejects a successor id that already exists and a provider without supersession support', async () => {
    const harness = await makeHarness();
    await harness.foundationStore.create({ ...harness.retireModel, id: 'model-synthetic-successor' }, harness.owner);
    const { item } = await candidateAndValidation(harness, 'exists', harness.retireTarget, supersedeChange(harness));
    await expect(harness.store.adopt({ ...item, idempotencyKey: 'exists-key', access: harness.owner }))
      .rejects.toMatchObject({ code: 'revision_conflict' });

    const legacyProvider = await makeHarness({
      target: (port) => ({
        ...port,
        prepareRevision: async (input) => {
          const prepared = await port.prepareRevision(input);
          const { successor: _successor, ...rest } = prepared;
          return rest;
        }
      })
    });
    const legacy = await candidateAndValidation(legacyProvider, 'legacy-provider', legacyProvider.retireTarget, supersedeChange(legacyProvider));
    await expect(legacyProvider.store.adopt({ ...legacy.item, idempotencyKey: 'legacy-provider-key', access: legacyProvider.owner }))
      .rejects.toMatchObject({ code: 'unsupported_target' });
    expect(await legacyProvider.foundationStore.readLatest('model', 'model-synthetic-successor', legacyProvider.owner)).toBeNull();
  }, 20000);

  it('validates proposed operations and review promises at candidate creation', async () => {
    const harness = await makeHarness();
    const create = (id: string, proposedChange: unknown) => harness.store.createCandidate(baseCandidate(harness, id, harness.appendTarget, proposedChange));
    await expect(create('c-unknown-op', { operation: 'rewrite', definition: harness.appendModel })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(create('c-no-def', { operation: 'append_revision' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(create('c-no-successor', { operation: 'retire_and_supersede', retiredDefinition: harness.appendModel })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(create('c-local-date', { ...appendChange(harness), reviewPromiseV1: { ...REVIEW_PROMISE, reviewDate: '2026-12-14T18:00:00' } }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(create('c-extra', { ...appendChange(harness), reviewPromiseV1: { ...REVIEW_PROMISE, owner: 'x' } }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    await expect(create('c-missing', { ...appendChange(harness), reviewPromiseV1: { ...REVIEW_PROMISE, onBreachAction: '' } }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(isRfc3339WithOffset('2026-12-14T18:00:00+09:00')).toBe(true);
    expect(isRfc3339WithOffset('2026-12-14T09:00:00Z')).toBe(true);
    expect(isRfc3339WithOffset('2026-12-14T09:00:00.123Z')).toBe(true);
    expect(isRfc3339WithOffset('2026-02-30T09:00:00Z')).toBe(false);
    expect(isRfc3339WithOffset('2026-12-14T24:00:00Z')).toBe(false);
    expect(isRfc3339WithOffset('2026-12-14T09:00:00+24:00')).toBe(false);
    expect(isRfc3339WithOffset('2026-12-14')).toBe(false);
    // RFC 3339 §5.6 allows lowercase `t`/`z` and any 4-digit year.
    expect(isRfc3339WithOffset('2027-01-15t12:00:00z')).toBe(true);
    expect(isRfc3339WithOffset('2027-01-15t12:00:00+09:00')).toBe(true);
    expect(isRfc3339WithOffset('0099-01-15T12:00:00+09:00')).toBe(true);
    expect(isRfc3339WithOffset('0000-02-29T00:00:00Z')).toBe(true);
    expect(isRfc3339WithOffset('0099-02-29T00:00:00Z')).toBe(false);
    expect(isRfc3339WithOffset('2027-01-15 12:00:00Z')).toBe(false);
    expect(isRfc3339WithOffset('2027-01-15T12:00:00x')).toBe(false);
    // RFC 3339 §5.8 leap second examples; a leap second is 23:59:60 UTC at the end of a month.
    expect(isRfc3339WithOffset('1990-12-31T23:59:60Z')).toBe(true);
    expect(isRfc3339WithOffset('1990-12-31T15:59:60-08:00')).toBe(true);
    expect(isRfc3339WithOffset('2016-12-31t23:59:60.5z')).toBe(true);
    expect(isRfc3339WithOffset('2017-01-01T08:59:60+09:00')).toBe(true);
    expect(isRfc3339WithOffset('1990-12-31T23:58:60Z')).toBe(false);
    expect(isRfc3339WithOffset('1990-12-30T23:59:60Z')).toBe(false);
    expect(isRfc3339WithOffset('1990-12-31T23:59:60+09:00')).toBe(false);
    expect(isRfc3339WithOffset('1990-12-31T23:59:61Z')).toBe(false);
  });

  it('preserves an accepted review promise on a default append adoption and binds it to the subject', async () => {
    const harness = await makeHarness();
    const { operation: _operation, ...change } = appendChange(harness);
    const { candidate, item } = await candidateAndValidation(harness, 'default-append', harness.appendTarget, change);
    expect(candidate.proposedChange).toMatchObject({ reviewPromiseV1: REVIEW_PROMISE });
    const record = await harness.store.adopt({ ...item, idempotencyKey: 'default-append', access: harness.owner });
    expect(record).toMatchObject({ contractVersion: '0.2.0', operation: 'append_revision', reviewPromiseV1: REVIEW_PROMISE });
    expect(record.subjectDigest).toBeDefined();
    expect(record.authorization.subjectDigest).toBe(record.subjectDigest);
    expect(await harness.store.readAdoption(record.id, harness.owner)).toMatchObject({ reviewPromiseV1: REVIEW_PROMISE });
    expect(await harness.store.adopt({ ...item, idempotencyKey: 'default-append', access: harness.owner })).toEqual(record);

    // A review promise is a versioned subject: an unbound decision cannot adopt it.
    const unbound = await makeHarness({ signer: () => ({}) });
    const { operation: _op, ...unboundChange } = appendChange(unbound);
    const pending = await candidateAndValidation(unbound, 'default-append-unbound', unbound.appendTarget, unboundChange);
    await expect(unbound.store.adopt({ ...pending.item, idempotencyKey: 'default-append-unbound', access: unbound.owner }))
      .rejects.toMatchObject({ code: 'authorization_denied' });
  }, 20000);

  it.each([
    { metadata: { operation: 'append_revision' }, storedVersion: undefined, alreadyAdopted: true },
    { metadata: { operation: 'custom-legacy-operation' }, storedVersion: '0.1.0', alreadyAdopted: true },
    { metadata: { reviewPromiseV1: { note: 'old free-form metadata' } }, storedVersion: '0.1.0', alreadyAdopted: false }
  ])('preserves 0.1.0 adoption semantics for $metadata', async ({ metadata, storedVersion, alreadyAdopted }) => {
    const harness = await makeHarness({ signer: () => ({}) });
    const change = { definition: harness.appendModel };
    const original = await candidateAndValidation(harness, 'legacy-upgrade', harness.appendTarget, change);
    const request = { ...original.item, idempotencyKey: 'legacy-upgrade', access: harness.owner };
    const receipt = alreadyAdopted ? await harness.store.adopt(request) : undefined;
    const seal = <T extends { digest: string }>(record: T): T =>
      ({ ...record, digest: digest(canonicalize({ ...record, digest: '' })) });

    // The 0.1.0 store persisted this metadata unchanged. It affected the
    // record digests and references, without affecting the adopted revision.
    const candidate = seal({
      ...original.candidate,
      proposedChange: { ...change, ...metadata },
      ...(storedVersion ? { contractVersion: storedVersion } : {})
    });
    const candidateRef = { id: candidate.id, digest: candidate.digest };
    const validation = seal({ ...original.validation, candidateRef });
    const validationRef = { id: validation.id, digest: validation.digest };
    const upgradedRequest = { ...request, candidateRef, validationRef };
    const legacyReceipt = receipt && seal({
      ...receipt,
      ...(storedVersion ? { contractVersion: storedVersion } : {}),
      candidateRef,
      validationRef,
      requestDigest: digest(canonicalize({
        id: request.id, idempotencyKey: request.idempotencyKey, candidateRef, validationRef, principal: harness.owner.principal
      }))
    });
    const ledger = await readLedger(harness);
    await writeFile(join(harness.dataDir, COMPANY_OS_LEARNING_ADOPTION_SIDECAR), JSON.stringify({
      ...ledger, candidates: [candidate], validations: [validation], adoptions: legacyReceipt ? [legacyReceipt] : []
    }));

    const authorizationCount = harness.authorizationCalls.length;
    if (legacyReceipt) {
      expect(await harness.store.readAdoption(request.id, harness.owner)).toEqual(legacyReceipt);
    }
    const adopted = await harness.store.adopt(upgradedRequest);
    expect(adopted).toEqual(legacyReceipt ?? expect.objectContaining({ adoptedTarget: expect.objectContaining({ revision: '2' }) }));
    expect(adopted.operation).toBeUndefined();
    expect(adopted.reviewPromiseV1).toBeUndefined();
    expect(adopted.subjectDigest).toBeUndefined();
    expect(await harness.store.readAdoption(adopted.id, harness.owner)).toEqual(adopted);
    expect(await harness.store.adopt(upgradedRequest)).toEqual(adopted);
    expect(harness.authorizationCalls).toHaveLength(authorizationCount + (alreadyAdopted ? 0 : 1));
    expect((await readLedger(harness)).adoptions).toHaveLength(1);
  });

  it('reads and replays a pre-0.2.0 receipt whose candidate carries a reviewPromiseV1 key without an operation', async () => {
    // Before 0.2.0, proposedChange was free-form: a candidate could carry a
    // `reviewPromiseV1` key without an operation, and its receipt had no
    // versioned fields. Rebuild exactly those records in the ledger.
    const harness = await makeHarness();
    const path = join(harness.dataDir, COMPANY_OS_LEARNING_ADOPTION_SIDECAR);
    const rewrite = async (edit: (ledger: Record<string, any>) => void) => {
      const ledger = JSON.parse(await readFile(path, 'utf8')) as Record<string, any>;
      edit(ledger);
      await writeFile(path, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    };
    const seal = (record: Record<string, any>) => ({ ...record, digest: digest(canonicalize({ ...record, digest: '' })) });
    const { operation: _operation, ...change } = appendChange(harness);
    const created = await harness.store.createCandidate(baseCandidate(harness, 'candidate-upgrade', harness.appendTarget, change));
    expect(created.contractVersion).toBe('0.2.0');
    let candidateRef = { id: created.id, digest: '' };
    await rewrite((ledger) => {
      const { contractVersion: _cv, ...legacy } = ledger.candidates[0];
      ledger.candidates[0] = seal(legacy);
      candidateRef = { id: created.id, digest: ledger.candidates[0].digest };
    });
    const validation = await harness.store.createValidation({
      id: 'validation-upgrade', candidateRef,
      findings: [{ kind: 'external_change', description: 'synthetic external change', evidenceRefs: ['observation-synthetic'] }],
      conclusion: 'supported', modelDisposition: 'revise', basis: 'synthetic basis',
      validatedAt: '2026-04-02T01:00:00.000Z', access: harness.owner
    });
    const item = { id: 'adoption-upgrade', candidateRef, validationRef: { id: validation.id, digest: validation.digest } };
    const request = { ...item, idempotencyKey: 'upgrade', access: harness.owner };
    const written = await harness.store.adopt(request);
    // Reshape the receipt to what the pre-0.2.0 store wrote for the same request.
    await rewrite((ledger) => {
      const {
        operation: _op, subjectDigest: _sd, sourceEvaluationRef: _se, executedBy: _ex,
        reviewPromiseV1: _rp, addressedRefutationIds: _ar, ...legacy
      } = ledger.adoptions[0];
      const { subjectDigest: _asd, ...authorization } = legacy.authorization;
      ledger.adoptions[0] = seal({
        ...legacy,
        authorization,
        requestDigest: digest(canonicalize({ ...item, idempotencyKey: 'upgrade', principal: harness.owner.principal }))
      });
    });
    const legacyReceipt = await harness.store.readAdoption(written.id, harness.owner);
    expect(legacyReceipt?.operation).toBeUndefined();
    expect(legacyReceipt?.reviewPromiseV1).toBeUndefined();
    expect(await harness.store.adopt(request)).toEqual(legacyReceipt);

    // A 0.2.0 candidate keeps its marker under the candidate digest, so the
    // same stripping of a receipt written by this version is rejected.
    const current = await makeHarness();
    const pending = await candidateAndValidation(current, 'upgrade-current', current.appendTarget, change);
    expect(pending.candidate.contractVersion).toBe('0.2.0');
    const record = await current.store.adopt({ ...pending.item, idempotencyKey: 'upgrade-current', access: current.owner });
    const currentPath = join(current.dataDir, COMPANY_OS_LEARNING_ADOPTION_SIDECAR);
    const ledger = JSON.parse(await readFile(currentPath, 'utf8')) as Record<string, any>;
    const { contractVersion: _version, ...earlyReceipt } = record;
    ledger.adoptions[0] = seal(earlyReceipt);
    await writeFile(currentPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    expect(await current.store.readAdoption(record.id, current.owner)).toEqual(ledger.adoptions[0]);
    expect(await current.store.adopt({ ...pending.item, idempotencyKey: 'upgrade-current', access: current.owner }))
      .toEqual(ledger.adoptions[0]);

    const { operation: _op, subjectDigest: _sd, sourceEvaluationRef: _se, executedBy: _ex, reviewPromiseV1: _rp, ...stripped } = ledger.adoptions[0];
    ledger.adoptions[0] = seal(stripped);
    await writeFile(currentPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    await expect(current.store.readAdoption(record.id, current.owner)).rejects.toMatchObject({ code: 'integrity_mismatch' });
  }, 20000);

  it('keeps legacy adoption unchanged and detects a rewritten receipt even with a recomputed digest', async () => {
    const harness = await makeHarness({ signer: () => ({}) });
    // A legacy candidate without an operation still adopts with an unbound decision.
    const legacy = await candidateAndValidation(harness, 'legacy', harness.appendTarget, {
      definition: { ...harness.appendModel, relationship: 'legacy revision' }
    });
    const legacyRecord = await harness.store.adopt({ ...legacy.item, idempotencyKey: 'legacy-key', access: harness.owner });
    expect(legacyRecord.operation).toBeUndefined();
    expect(legacyRecord.subjectDigest).toBeUndefined();
    expect(legacyRecord.adoptedTarget.revision).toBe('2');

    const signed = await makeHarness();
    const { append } = await setupBundle(signed);
    const record = await signed.store.adopt({ ...append.item, idempotencyKey: 'signed-key', access: signed.owner });
    expect(record.reviewPromiseV1).toEqual(REVIEW_PROMISE);
    // Replay returns the original receipt; another trusted scope or actor is a different request.
    expect(await signed.store.adopt({ ...append.item, idempotencyKey: 'signed-key', access: signed.owner })).toEqual(record);
    await expect(signed.store.adopt({
      ...append.item, idempotencyKey: 'signed-key', access: { principal: 'owner-1', scope: { ...scope, subjectIds: ['subject-alpha', 'subject-beta'] } }
    })).rejects.toMatchObject({ code: 'revision_conflict' });
    await expect(signed.store.adopt({ ...append.item, idempotencyKey: 'signed-key', access: { principal: 'reader-1', scope } }))
      .rejects.toMatchObject({ code: 'revision_conflict' });
    // A legacy receipt still replays with its principal-only request digest.
    expect(await harness.store.adopt({ ...legacy.item, idempotencyKey: 'legacy-key', access: harness.owner })).toEqual(legacyRecord);
    const path = join(signed.dataDir, COMPANY_OS_LEARNING_ADOPTION_SIDECAR);
    const ledger = JSON.parse(await readFile(path, 'utf8')) as { adoptions: Array<Record<string, any>> };
    const stored = ledger.adoptions[0];
    stored.reviewPromiseV1 = { ...REVIEW_PROMISE, reviewDate: '2026-12-21T18:00:00+09:00' };
    stored.digest = digest(canonicalize({ ...stored, digest: '' }));
    await writeFile(path, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    await expect(signed.store.readAdoption(record.id, signed.owner)).rejects.toMatchObject({ code: 'integrity_mismatch' });

    // Dropping the versioned fields from a v2 receipt is also rejected.
    const { operation: _op, subjectDigest: _sd, reviewPromiseV1: _rp, sourceEvaluationRef: _se, executedBy: _ex, addressedRefutationIds: _ar, ...stripped } = stored;
    ledger.adoptions[0] = { ...stripped, digest: '' };
    ledger.adoptions[0].digest = digest(canonicalize({ ...ledger.adoptions[0], digest: '' }));
    await writeFile(path, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    await expect(signed.store.readAdoption(record.id, signed.owner)).rejects.toMatchObject({ code: 'integrity_mismatch' });
  }, 20000);
});
