import { describe, expect, it } from 'vitest';
import {
  adaptNativeMeetingMinutesVersionPort,
  createMeetingMinutesJudgmentLineagePort,
  createNativeMeetingMinutesVersionPort,
  nativeMeetingMinutesVersionReference,
  type NativeMeetingMinutesRequestContext,
  type NativeMeetingMinutesVersionRecord,
} from '../src/meeting-minutes-lineage-adapters.js';
import type {
  CompanyOsLearningAdoptionStore,
  LearningTargetPort,
  LearningTargetReference,
} from '../src/company-os-learning-adoption.js';
import type {
  MinutesLineageAccess,
  MinutesLineageActor,
  MinutesLineageCandidate,
  MinutesVersionReference,
} from '../src/meeting-minutes-lineage.js';

// Boundary cases for minutes versions that carry more than one source of
// reference data (a body digest and an external source_ref, or core
// provenance plus provider provenance), and for missing values in them.
// Everything runs against in-memory stubs: no files, network, or database.

const access: MinutesLineageAccess = { principal: 'person-1', scope: 'company-1' };
const actor: MinutesLineageActor = { type: 'person', id: 'person-1' };

function record(overrides: Partial<NativeMeetingMinutesVersionRecord> = {}): NativeMeetingMinutesVersionRecord {
  return { version_id: 'v1', minutes_id: 'minutes-1', meeting_id: 'meeting-1', ...overrides };
}

describe('nativeMeetingMinutesVersionReference with several reference sources', () => {
  it('uses source_ref instead of body_digest when a record carries both', () => {
    const reference = nativeMeetingMinutesVersionReference(record({
      body_digest: 'sha256:native-body',
      source_ref: { provider: 'example.drive', locator: 'doc-1', revision: 'r7', digest: 'sha256:external' },
    }));

    expect(reference).toEqual({
      meetingId: 'meeting-1',
      minutesId: 'minutes-1',
      versionId: 'v1',
      contentDigest: 'sha256:external',
      locator: 'doc-1',
      provenance: {
        providerKind: 'example.drive',
        providerId: 'doc-1',
        revision: 'r7',
        digest: 'sha256:external',
      },
    });
  });

  it('lets source_ref.provenance override the derived provenance fields because it is spread last', () => {
    const reference = nativeMeetingMinutesVersionReference(record({
      source_ref: {
        provider: 'example.drive',
        locator: 'doc-1',
        revision: 'r7',
        digest: 'sha256:external',
        provenance: { revision: 'provider-r8', exportedBy: 'export-job' },
      },
    }));

    expect(reference.provenance).toEqual({
      providerKind: 'example.drive',
      providerId: 'doc-1',
      revision: 'provider-r8',
      digest: 'sha256:external',
      exportedBy: 'export-job',
    });
    // contentDigest and locator still come from source_ref itself, not from provenance.
    expect(reference.contentDigest).toBe('sha256:external');
    expect(reference.locator).toBe('doc-1');
  });

  it('keeps the derived provenance when source_ref has no provenance', () => {
    const reference = nativeMeetingMinutesVersionReference(record({
      source_ref: { provider: 'example.drive', locator: 'doc-1', revision: 'r7', digest: 'sha256:external' },
    }));

    expect(Object.keys(reference.provenance)).toEqual(['providerKind', 'providerId', 'revision', 'digest']);
  });

  it('records a native version with no body_digest as contentDigest null and omits provenance.digest', () => {
    const reference = nativeMeetingMinutesVersionReference(record());

    expect(reference).toEqual({
      meetingId: 'meeting-1',
      minutesId: 'minutes-1',
      versionId: 'v1',
      contentDigest: null,
      locator: 'meeting-1/minutes-1/v1',
      provenance: {
        providerKind: 'brainbase.native',
        providerId: 'meeting-1/minutes-1',
        revision: 'v1',
      },
    });
    expect('digest' in reference.provenance).toBe(false);
  });

  it('keeps an empty body_digest as contentDigest but leaves provenance.digest out', () => {
    const reference = nativeMeetingMinutesVersionReference(record({ body_digest: '' }));

    expect(reference.contentDigest).toBe('');
    expect('digest' in reference.provenance).toBe(false);
  });

  it('ignores predecessor_version_id when building the exact reference', () => {
    const withPredecessor = nativeMeetingMinutesVersionReference(record({ predecessor_version_id: 'v0', body_digest: 'sha256:b' }));
    const without = nativeMeetingMinutesVersionReference(record({ body_digest: 'sha256:b' }));

    expect(withPredecessor).toEqual(without);
  });
});

describe('createNativeMeetingMinutesVersionPort exact comparison', () => {
  const context: NativeMeetingMinutesRequestContext = { principal_id: 'person-1' };

  function portFor(stored: NativeMeetingMinutesVersionRecord | null, contextValue: NativeMeetingMinutesRequestContext = context) {
    const calls: Array<{ ids: string[]; context: NativeMeetingMinutesRequestContext }> = [];
    const port = createNativeMeetingMinutesVersionPort({
      store: {
        async get_version(meetingId, minutesId, versionId, requestContext) {
          calls.push({ ids: [meetingId, minutesId, versionId], context: requestContext });
          return stored as NativeMeetingMinutesVersionRecord;
        },
      },
      contextFor: () => contextValue,
    });
    return { port, calls };
  }

  it('accepts a requested reference whose keys are in a different order', async () => {
    const stored = record({ body_digest: 'sha256:b' });
    const expected = nativeMeetingMinutesVersionReference(stored);
    const reordered: MinutesVersionReference = {
      provenance: { revision: 'v1', digest: 'sha256:b', providerId: 'meeting-1/minutes-1', providerKind: 'brainbase.native' },
      locator: expected.locator,
      contentDigest: 'sha256:b',
      versionId: 'v1',
      minutesId: 'minutes-1',
      meetingId: 'meeting-1',
    };
    const { port, calls } = portFor(stored);

    await expect(port.readExact(reordered, access)).resolves.toEqual({ reference: expected });
    expect(calls).toEqual([{ ids: ['meeting-1', 'minutes-1', 'v1'], context }]);
  });

  it('returns null when the request names body_digest but the stored version now prefers source_ref', async () => {
    const requested = nativeMeetingMinutesVersionReference(record({ body_digest: 'sha256:b' }));
    const { port } = portFor(record({
      body_digest: 'sha256:b',
      source_ref: { provider: 'example.drive', locator: 'doc-1', revision: 'r7', digest: 'sha256:external' },
    }));

    await expect(port.readExact(requested, access)).resolves.toBeNull();
  });

  it('returns null when the request carries a digest that the stored version does not have', async () => {
    const requested = nativeMeetingMinutesVersionReference(record({ body_digest: 'sha256:b' }));
    const { port } = portFor(record());

    await expect(port.readExact(requested, access)).resolves.toBeNull();
  });

  it('returns null when the store returns no record', async () => {
    const { port } = portFor(null);

    await expect(port.readExact(nativeMeetingMinutesVersionReference(record()), access)).resolves.toBeNull();
  });

  it('rejects a context whose principal_id is blank before reading the store', async () => {
    const { port, calls } = portFor(record(), { principal_id: '   ' });

    await expect(port.readExact(nativeMeetingMinutesVersionReference(record()), access))
      .rejects.toMatchObject({ code: 'authorization_denied' });
    expect(calls).toEqual([]);
  });

  it('maps store errors by code: forbidden to authorization_denied, not_found and unknown to source_unavailable', async () => {
    const failing = (code: string | undefined) => createNativeMeetingMinutesVersionPort({
      store: {
        async get_version() {
          throw Object.assign(new Error('store failed'), code === undefined ? {} : { code });
        },
      },
      contextFor: () => context,
    });
    const reference = nativeMeetingMinutesVersionReference(record());

    await expect(failing('forbidden').readExact(reference, access)).rejects.toMatchObject({ code: 'authorization_denied' });
    await expect(failing('revision_conflict').readExact(reference, access)).rejects.toMatchObject({ code: 'revision_conflict' });
    await expect(failing('not_found').readExact(reference, access)).rejects.toMatchObject({ code: 'source_unavailable' });
    await expect(failing(undefined).readExact(reference, access)).rejects.toMatchObject({ code: 'source_unavailable' });
  });
});

describe('adaptNativeMeetingMinutesVersionPort exact comparison', () => {
  it('returns null when the core port answers with a different reference', async () => {
    const requested = nativeMeetingMinutesVersionReference(record({ body_digest: 'sha256:b' }));
    const port = adaptNativeMeetingMinutesVersionPort({
      async readExact() {
        return { reference: { ...requested, contentDigest: null } };
      },
    });

    await expect(port.readExact(requested, access)).resolves.toBeNull();
  });

  it('returns the core port reference itself when only key order differs', async () => {
    const requested = nativeMeetingMinutesVersionReference(record({ body_digest: 'sha256:b' }));
    const answered = { ...requested, provenance: { ...requested.provenance } };
    const port = adaptNativeMeetingMinutesVersionPort({
      async readExact() {
        return { reference: answered };
      },
    });

    const result = await port.readExact(requested, access);
    expect(result?.reference).toBe(answered);
  });
});

describe('createMeetingMinutesJudgmentLineagePort proposal sources', () => {
  const target: LearningTargetReference = {
    kind: 'judgment_method',
    id: 'method-1',
    revision: '1',
    digest: `sha256:${'1'.repeat(64)}`,
  };
  const scope = { subjectIds: ['company-1'], validFrom: '2026-01-01T00:00:00.000Z' };

  function candidateProposal(label: string, overrides: Record<string, unknown> = {}) {
    return {
      sourceEvaluationRef: { id: `evaluation-${label}`, digest: `sha256:${label}` },
      target,
      proposedChange: { label },
      grounds: [`${label} ground`],
      counterexamples: [],
      uncertainty: [],
      applicability: scope,
      ...overrides,
    };
  }

  function validationProposal(basis: string, overrides: Record<string, unknown> = {}) {
    return {
      findings: [],
      conclusion: 'supported',
      modelDisposition: 'unchanged',
      basis,
      validatedAt: '2026-10-06T01:00:00.000Z',
      ...overrides,
    };
  }

  function judgmentCandidate(proposal: unknown): MinutesLineageCandidate {
    return {
      version: 1,
      id: 'candidate-1',
      idempotencyKey: 'candidate-1-key',
      requestDigest: 'sha256:request',
      actor,
      evidence: nativeMeetingMinutesVersionReference(record()),
      evidenceDigest: 'sha256:evidence',
      kind: 'judgment',
      proposal,
      proposalDigest: 'sha256:proposal',
      epistemicStatus: 'inferred',
      createdAt: '2026-10-06T00:00:00.000Z',
      digest: 'sha256:candidate',
    };
  }

  function harness() {
    const calls: { candidate?: any; validation?: any; adopt?: any; phases: string[] } = { phases: [] };
    const store = {
      async createCandidate(request: any) {
        calls.candidate = request;
        return { id: request.id, digest: 'sha256:stored-candidate', target: request.target };
      },
      async createValidation(request: any) {
        calls.validation = request;
        return { id: request.id, digest: 'sha256:stored-validation' };
      },
      async adopt(request: any) {
        calls.adopt = request;
        return { id: request.id, version: 3, digest: 'sha256:adoption', adoptedTarget: { ...target, revision: '2' } };
      },
    } as unknown as CompanyOsLearningAdoptionStore;
    const learningTarget = { async read() { return null; } } as unknown as LearningTargetPort;
    const port = createMeetingMinutesJudgmentLineagePort({
      store,
      target: learningTarget,
      learningAccessFor: ({ phase }) => {
        calls.phases.push(phase);
        return { principal: 'person-1', scope } as never;
      },
      resolveTarget: () => null,
    });
    return { port, calls };
  }

  it('prefers learningCandidate and learningValidation over the short candidate and validation keys', async () => {
    const { port, calls } = harness();
    const proposal = {
      candidate: candidateProposal('short'),
      learningCandidate: candidateProposal('long'),
      validation: validationProposal('short basis'),
      learningValidation: validationProposal('long basis'),
    };

    await port.adopt({ candidate: judgmentCandidate(proposal), idempotencyKey: 'key-1', actor, access });

    expect(calls.candidate.proposedChange).toEqual({ label: 'long' });
    expect(calls.validation.basis).toBe('long basis');
    expect(calls.phases).toEqual(['candidate', 'validation', 'adoption']);
  });

  it('falls back to the short keys when the long keys are not objects', async () => {
    const { port, calls } = harness();
    const proposal = {
      learningCandidate: null,
      candidate: candidateProposal('short'),
      learningValidation: ['not', 'an', 'object'],
      validation: validationProposal('short basis'),
    };

    await port.adopt({ candidate: judgmentCandidate(proposal), idempotencyKey: 'key-1', actor, access });

    expect(calls.candidate.proposedChange).toEqual({ label: 'short' });
    expect(calls.validation.basis).toBe('short basis');
  });

  it('keeps the order of grounds and findings and trims each entry', async () => {
    const { port, calls } = harness();
    const proposal = {
      learningCandidate: candidateProposal('order', {
        grounds: ['  second meeting  ', 'first meeting'],
        uncertainty: ['ｂ', 'a'],
      }),
      learningValidation: validationProposal('order basis', {
        findings: [
          { kind: 'other', description: 'later note', evidenceRefs: ['ref-2', 'ref-1'] },
          { kind: 'external_change', description: 'earlier note', evidenceRefs: [] },
        ],
      }),
    };

    await port.adopt({ candidate: judgmentCandidate(proposal), idempotencyKey: 'key-1', actor, access });

    expect(calls.candidate.grounds).toEqual(['second meeting', 'first meeting']);
    expect(calls.candidate.uncertainty).toEqual(['b', 'a']);
    expect(calls.validation.findings).toEqual([
      { kind: 'other', description: 'later note', evidenceRefs: ['ref-2', 'ref-1'] },
      { kind: 'external_change', description: 'earlier note', evidenceRefs: [] },
    ]);
  });

  it('fills missing createdAt and validation id from the lineage candidate', async () => {
    const { port, calls } = harness();
    const proposal = { learningCandidate: candidateProposal('defaults'), learningValidation: validationProposal('basis') };

    const result = await port.adopt({ candidate: judgmentCandidate(proposal), idempotencyKey: 'key-1', actor, access });

    expect(calls.candidate.createdAt).toBe('2026-10-06T00:00:00.000Z');
    expect(calls.validation.id).toBe('meeting-minutes-validation:candidate-1');
    expect(calls.adopt).toMatchObject({
      id: 'meeting-minutes-adoption:judgment:candidate-1',
      idempotencyKey: 'key-1',
      candidateRef: { id: 'candidate-1', digest: 'sha256:stored-candidate' },
      validationRef: { id: 'meeting-minutes-validation:candidate-1', digest: 'sha256:stored-validation' },
    });
    expect(result).toEqual({
      target: { kind: 'judgment', id: 'method-1', revision: '2', digest: target.digest },
      adoption: { kind: 'judgment_adoption', id: 'meeting-minutes-adoption:judgment:candidate-1', revision: '3', digest: 'sha256:adoption' },
    });
  });

  it('rejects a proposal that has only one of the two inputs before touching the store', async () => {
    const { port, calls } = harness();

    await expect(port.adopt({
      candidate: judgmentCandidate({ learningCandidate: candidateProposal('only') }),
      idempotencyKey: 'key-1',
      actor,
      access,
    })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(calls.candidate).toBeUndefined();
    expect(calls.phases).toEqual([]);
  });

  it('rejects a grounds entry that is blank instead of dropping it', async () => {
    const { port, calls } = harness();
    const proposal = {
      learningCandidate: candidateProposal('blank', { grounds: ['kept', '  '] }),
      learningValidation: validationProposal('basis'),
    };

    await expect(port.adopt({ candidate: judgmentCandidate(proposal), idempotencyKey: 'key-1', actor, access }))
      .rejects.toMatchObject({ code: 'invalid_input' });
    expect(calls.candidate).toBeUndefined();
  });
});
